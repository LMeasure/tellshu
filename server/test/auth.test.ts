// =============================================================================
// 邮箱验证码单测
//   1. codeStore：生成/校验成功一次性、错误累计上限、过期、冷却、大小写归一
//   2. 路由（app.listen(0) + fetch）：未配置 provider 503 / 400 参数 /
//      stub provider 发码→从 stub 取明文→校验成功→重放拒绝 / 429 冷却
// 运行：cd server && npm test
// =============================================================================

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type express from 'express';
import type { AppConfig } from '../src/config';
import type { DictionaryRepository } from '../src/db/repository';
import type { ConvertStore } from '../src/db/convertStore';
import type { OcrPipeline } from '../src/ocr/pipeline';
import type { AsrService } from '../src/asr/service';
import { createApp } from '../src/app';
import {
  VerificationCodeStore,
  generateCode,
} from '../src/mail/codeStore';
import type { MailProvider, SendMailInput } from '../src/mail/provider';

class StubMailProvider implements MailProvider {
  readonly name = 'stub-mail';
  sent: SendMailInput[] = [];
  fail = false;
  async send(input: SendMailInput): Promise<void> {
    if (this.fail) throw new Error('stub failure');
    this.sent.push(input);
  }
  /** 从 stub 记录的邮件正文提取 6 位验证码（仅测试用，生产无此通道） */
  lastCode(): string {
    const last = this.sent[this.sent.length - 1];
    assert.ok(last, '应有已发送邮件');
    const match = last.text.match(/\b(\d{6})\b/);
    assert.ok(match, '邮件正文应含 6 位验证码');
    return match[1] as string;
  }
}

function configWithMail(mailOverrides: Partial<AppConfig['mail']> = {}): AppConfig {
  return {
    port: 0,
    databaseUrl: '',
    paddle: { baseUrl: '', accessToken: '', timeoutMs: 120_000, model: '' },
    adminApiKey: 'test-admin-key',
    corsOrigins: [],
    ocrPublicEnabled: false,
    translate: {
      provider: null,
      libre: { url: null, apiKey: null },
      baidu: { appId: null, secret: null },
    },
    asr: {
      provider: null,
      pythonPath: null,
      modelDir: null,
      sidecarPort: 8177,
      sidecarTimeoutMs: 10_000,
      sidecarLoadMs: 60_000,
      dataDir: '',
      debugSaveRaw: false,
    },
    storageDir: '',
    convert: { engineEnabled: false, storageDir: '' },
    ai: {
      baseUrl: null,
      apiKey: null,
      model: null,
      firstTokenMs: 30_000,
      streamMs: 120_000,
      maxSegments: 1_200,
    },
    mail: {
      accessKeyId: 'id',
      accessKeySecret: 'secret',
      region: 'cn-hangzhou',
      fromAddress: 'noreply@example.com',
      fromName: '述树',
      codeTtlMs: 300_000,
      resendCooldownMs: 60_000,
      maxVerifyAttempts: 5,
      ...mailOverrides,
    },
  } as AppConfig;
}

function buildApp(provider: MailProvider | null, codes: VerificationCodeStore): express.Express {
  return createApp({
    config: configWithMail(),
    repository: {} as DictionaryRepository,
    convertStore: {} as ConvertStore,
    pipeline: {} as OcrPipeline,
    asr: {} as AsrService,
    mailProvider: provider,
    verificationCodes: codes,
  });
}

async function withServer(app: express.Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

async function post(base: string, path: string, body: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, json };
}

test('generateCode 生成 6 位数字', () => {
  for (let i = 0; i < 50; i += 1) {
    assert.match(generateCode(), /^\d{6}$/);
  }
});

test('codeStore：正确码一次性消费，重放 not_found', () => {
  let now = 1_000_000;
  const store = new VerificationCodeStore({
    ttlMs: 300_000,
    resendCooldownMs: 60_000,
    maxVerifyAttempts: 5,
    now: () => now,
  });
  const issued = store.issue('Alice@Example.com', 'register');
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  assert.deepEqual(store.verify('alice@example.com', 'register', issued.code), { ok: true });
  assert.deepEqual(store.verify('alice@example.com', 'register', issued.code), {
    ok: false,
    reason: 'not_found',
  });
});

test('codeStore：错误累计上限后作废', () => {
  let now = 1_000_000;
  const store = new VerificationCodeStore({
    ttlMs: 300_000,
    resendCooldownMs: 0,
    maxVerifyAttempts: 3,
    now: () => now,
  });
  const issued = store.issue('a@b.com', 'reset');
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  for (let i = 0; i < 3; i += 1) {
    assert.equal(store.verify('a@b.com', 'reset', '000000').ok, false);
  }
  assert.deepEqual(store.verify('a@b.com', 'reset', issued.code), {
    ok: false,
    reason: 'not_found',
  });
});

test('codeStore：过期与冷却', () => {
  let now = 1_000_000;
  const store = new VerificationCodeStore({
    ttlMs: 1_000,
    resendCooldownMs: 5_000,
    maxVerifyAttempts: 5,
    now: () => now,
  });
  const issued = store.issue('a@b.com', 'register');
  assert.equal(issued.ok, true);
  assert.equal(store.issue('a@b.com', 'register').ok, false); // 冷却
  now += 1_001;
  assert.deepEqual(store.verify('a@b.com', 'register', issued.ok ? issued.code : ''), {
    ok: false,
    reason: 'not_found',
  }); // 过期
  // 冷却计时独立于码状态：码虽过期，冷却未满仍不可重发（防止绕过冷却刷邮件）
  assert.equal(store.issue('a@b.com', 'register').ok, false);
  now += 5_000;
  assert.equal(store.issue('a@b.com', 'register').ok, true); // 冷却过后可重发
});

test('codeStore：用途隔离（register 码不能验 reset）', () => {
  const store = new VerificationCodeStore({
    ttlMs: 300_000,
    resendCooldownMs: 0,
    maxVerifyAttempts: 5,
  });
  const issued = store.issue('a@b.com', 'register');
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  assert.equal(store.verify('a@b.com', 'reset', issued.code).ok, false);
  assert.equal(store.verify('a@b.com', 'register', issued.code).ok, true);
});

test('路由：未配置邮件服务 → 503，不发假码', async () => {
  const codes = new VerificationCodeStore({
    ttlMs: 300_000,
    resendCooldownMs: 60_000,
    maxVerifyAttempts: 5,
  });
  const app = buildApp(null, codes);
  await withServer(app, async (base) => {
    const r = await post(base, '/api/auth/send-code', {
      email: 'a@b.com',
      purpose: 'register',
    });
    assert.equal(r.status, 503);
    assert.equal(r.json.error.code, 'service_unavailable');
    assert.match(r.json.error.message, /邮件服务未接入/);
    assert.equal(codes.size(), 0, '未接入时不应生成验证码');
  });
});

test('路由：参数校验 400', async () => {
  const mail = new StubMailProvider();
  const codes = new VerificationCodeStore({
    ttlMs: 300_000,
    resendCooldownMs: 60_000,
    maxVerifyAttempts: 5,
  });
  const app = buildApp(mail, codes);
  await withServer(app, async (base) => {
    assert.equal((await post(base, '/api/auth/send-code', { email: 'bad', purpose: 'register' })).status, 400);
    assert.equal((await post(base, '/api/auth/send-code', { email: 'a@b.com', purpose: 'x' })).status, 400);
    assert.equal((await post(base, '/api/auth/verify-code', { email: 'a@b.com', purpose: 'register', code: '12' })).status, 400);
  });
});

test('路由：发码→校验成功→重放拒绝；冷却 429', async () => {
  const mail = new StubMailProvider();
  const codes = new VerificationCodeStore({
    ttlMs: 300_000,
    resendCooldownMs: 60_000,
    maxVerifyAttempts: 5,
  });
  const app = buildApp(mail, codes);
  await withServer(app, async (base) => {
    const sent = await post(base, '/api/auth/send-code', {
      email: 'User@Example.com',
      purpose: 'register',
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.json.ok, true);
    assert.equal(typeof sent.json.expires_in_sec, 'number');
    assert.ok(!JSON.stringify(sent.json).includes(mail.lastCode()), '响应不得携带验证码明文');
    assert.equal(mail.sent[0]?.to, 'user@example.com');

    const code = mail.lastCode();
    const verified = await post(base, '/api/auth/verify-code', {
      email: 'user@example.com',
      purpose: 'register',
      code,
    });
    assert.equal(verified.status, 200);
    assert.equal(verified.json.verified, true);

    const replay = await post(base, '/api/auth/verify-code', {
      email: 'user@example.com',
      purpose: 'register',
      code,
    });
    assert.equal(replay.status, 400);
    assert.match(replay.json.error.message, /重新发送/);

    const cooldown = await post(base, '/api/auth/send-code', {
      email: 'user@example.com',
      purpose: 'register',
    });
    assert.equal(cooldown.status, 429);
    assert.equal(cooldown.json.error.code, 'rate_limited');
    assert.equal(typeof cooldown.json.error.details.retry_after_sec, 'number');
  });
});

test('路由：邮件发送失败 → 502，验证码作废（不留下可验的码）', async () => {
  const mail = new StubMailProvider();
  mail.fail = true;
  const codes = new VerificationCodeStore({
    ttlMs: 300_000,
    resendCooldownMs: 0,
    maxVerifyAttempts: 5,
  });
  const app = buildApp(mail, codes);
  await withServer(app, async (base) => {
    const r = await post(base, '/api/auth/send-code', {
      email: 'a@b.com',
      purpose: 'reset',
    });
    assert.equal(r.status, 502);
    assert.equal(r.json.error.code, 'upstream_error');
    assert.equal(codes.size(), 0, '发信失败时验证码应作废');
  });
});
