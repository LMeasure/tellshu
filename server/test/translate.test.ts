// =============================================================================
// 在线翻译：提供方选择、百度签名与请求形态、LibreTranslate 原路径、
// 未配置 / 上游失败时如实报错（不编造译文）。不使用真实密钥，不访问外网。
// 本文件依赖 server 的 express，由 `cd server && npm test` 运行。
// 官方 `npm test` 不安装 server 依赖，同一批行为在 scripts/test_online_translate.ts。
// =============================================================================

import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { errorHandler } from '../src/http/errors';
import { createTranslateRouter } from '../src/routes/translate';
import {
  BAIDU_TRANSLATE_ENDPOINT,
  baiduSign,
  buildBaiduFormBody,
  toBaiduLanguage,
} from '../src/translate/baidu';
import { TranslateFailure } from '../src/translate/failure';
import { runTranslate } from '../src/translate/run';
import {
  selectTranslateProvider,
  translateSettingsFromEnv,
  type TranslateSettings,
} from '../src/translate/settings';

const APP_ID = '2015063000000001';
const SECRET = 'super-secret-key';
const LIBRE_URL = 'https://libre.example/translate';

function settings(patch: {
  provider?: string | null;
  url?: string | null;
  apiKey?: string | null;
  appId?: string | null;
  secret?: string | null;
} = {}): TranslateSettings {
  return {
    provider: patch.provider === undefined ? null : patch.provider,
    libre: {
      url: patch.url === undefined ? null : patch.url,
      apiKey: patch.apiKey === undefined ? null : patch.apiKey,
    },
    baidu: {
      appId: patch.appId === undefined ? null : patch.appId,
      secret: patch.secret === undefined ? null : patch.secret,
    },
  };
}

interface CapturedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

function headerValue(value: string | readonly string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  return value.join(', ');
}

function captureFetch(
  handler: (call: CapturedCall) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    const raw = init?.headers;
    if (raw instanceof Headers) {
      raw.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
    } else if (Array.isArray(raw)) {
      for (const pair of raw) {
        const key = pair[0];
        if (key === undefined) continue;
        headers[key.toLowerCase()] = headerValue(pair[1]);
      }
    } else if (raw !== undefined) {
      for (const [key, value] of Object.entries(raw)) {
        headers[key.toLowerCase()] = headerValue(value);
      }
    }
    const call: CapturedCall = {
      url,
      method: init?.method ?? 'GET',
      headers,
      body: typeof init?.body === 'string' ? init.body : '',
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function withApi(
  config: TranslateSettings,
  fetchImpl: typeof fetch | undefined,
  fn: (base: string) => Promise<void>,
  salt?: () => string,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createTranslateRouter({
      translate: config,
      timeoutMs: 5_000,
      fetchImpl,
      salt,
    }),
  );
  app.use(errorHandler);
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function postTranslate(base: string, body: unknown): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${base}/api/translate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json: unknown = await response.json();
  return { status: response.status, json };
}

function assertNoTranslation(json: unknown): void {
  assert.equal(typeof json, 'object');
  assert.ok(json !== null);
  const record = json as Record<string, unknown>;
  assert.equal(Object.hasOwn(record, 'translatedText'), false);
}

test('百度签名与官方示例一致，且签名使用未编码的原文', () => {
  assert.equal(
    baiduSign('2015063000000001', 'apple', '65478', '1234567890'),
    'a1a7461d92e5194c5cae3182b5b24de1',
  );
  assert.equal(
    baiduSign('2015063000000001', 'apple', '1435660288', '12345678'),
    'f89f9594663708c1605f3d736d01d2d4',
  );

  const q = '你好 world';
  const body = buildBaiduFormBody({
    q,
    from: 'zh',
    to: 'en',
    appId: APP_ID,
    secret: SECRET,
    salt: '65478',
  });
  const params = new URLSearchParams(body);
  assert.equal(params.get('q'), q);
  assert.equal(params.get('from'), 'zh');
  assert.equal(params.get('to'), 'en');
  assert.equal(params.get('appid'), APP_ID);
  assert.equal(params.get('salt'), '65478');
  assert.equal(params.get('sign'), baiduSign(APP_ID, q, '65478', SECRET));
  assert.equal(params.get('secret'), null);
  assert.equal(body.includes(SECRET), false);
  const encodedQ = body.split('&').find((part) => part.startsWith('q='))?.slice(2);
  assert.ok(encodedQ !== undefined);
  assert.notEqual(encodedQ, q);
  assert.equal(decodeURIComponent(encodedQ.replace(/\+/g, ' ')), q);
  assert.equal(toBaiduLanguage('zh-CN'), 'zh');
  assert.equal(toBaiduLanguage('ja'), 'jp');
  assert.equal(toBaiduLanguage('fr'), 'fra');
  assert.equal(toBaiduLanguage('klingon'), 'klingon');
});

test('提供方选择：只配一种就用那一种；两种都配默认 LibreTranslate；显式开关优先', () => {
  assert.deepEqual(selectTranslateProvider(settings()), {
    ready: false,
    message:
      '未配置翻译服务（需要 TRANSLATE_API_URL，或同时配置 BAIDU_TRANSLATE_APP_ID 与 BAIDU_TRANSLATE_SECRET），翻译服务不可用',
  });
  assert.deepEqual(selectTranslateProvider(settings({ url: LIBRE_URL })), {
    ready: true,
    provider: 'libretranslate',
  });
  assert.deepEqual(selectTranslateProvider(settings({ appId: APP_ID, secret: SECRET })), {
    ready: true,
    provider: 'baidu',
  });
  assert.deepEqual(selectTranslateProvider(settings({ appId: APP_ID })), {
    ready: false,
    message:
      '未配置翻译服务（需要 TRANSLATE_API_URL，或同时配置 BAIDU_TRANSLATE_APP_ID 与 BAIDU_TRANSLATE_SECRET），翻译服务不可用',
  });
  assert.deepEqual(
    selectTranslateProvider(settings({ url: LIBRE_URL, appId: APP_ID, secret: SECRET })),
    { ready: true, provider: 'libretranslate' },
  );
  assert.deepEqual(
    selectTranslateProvider(
      settings({ provider: 'baidu', url: LIBRE_URL, appId: APP_ID, secret: SECRET }),
    ),
    { ready: true, provider: 'baidu' },
  );
  assert.equal(
    selectTranslateProvider(settings({ provider: 'baidu', url: LIBRE_URL })).ready,
    false,
  );
  assert.match(
    (selectTranslateProvider(settings({ provider: 'baidu', url: LIBRE_URL })) as { message: string })
      .message,
    /BAIDU_TRANSLATE_APP_ID/,
  );
  assert.match(
    (
      selectTranslateProvider(settings({ provider: 'libretranslate', appId: APP_ID, secret: SECRET })) as {
        message: string;
      }
    ).message,
    /TRANSLATE_API_URL/,
  );
  assert.match(
    (selectTranslateProvider(settings({ provider: 'google', url: LIBRE_URL })) as { message: string })
      .message,
    /无法识别/,
  );

  const fromEnv = translateSettingsFromEnv({
    TRANSLATE_PROVIDER: ' Libre ',
    TRANSLATE_API_URL: ' https://libre.example/translate ',
    TRANSLATE_API_KEY: '   ',
    BAIDU_TRANSLATE_APP_ID: ' app ',
    BAIDU_TRANSLATE_SECRET: '',
  });
  assert.equal(fromEnv.provider, 'libretranslate');
  assert.equal(fromEnv.libre.url, 'https://libre.example/translate');
  assert.equal(fromEnv.libre.apiKey, null);
  assert.equal(fromEnv.baidu.appId, 'app');
  assert.equal(fromEnv.baidu.secret, null);
});

test('未配置时不发请求，LibreTranslate 路径仍按原契约转发', async () => {
  const idle = captureFetch(() => jsonResponse({ translatedText: '不应被调用' }));
  await assert.rejects(
    () =>
      runTranslate(settings(), { q: 'apple', source: 'en', target: 'zh' }, {
        fetchImpl: idle.fetchImpl,
        timeoutMs: 1_000,
      }),
    (error: unknown) => {
      assert.ok(error instanceof TranslateFailure);
      assert.equal(error.status, 503);
      assert.equal(error.code, 'service_unavailable');
      assert.equal(idle.calls.length, 0);
      assert.equal(error.message.includes(SECRET), false);
      return true;
    },
  );

  const libre = captureFetch(() =>
    jsonResponse({
      translatedText: '苹果',
      detectedLanguage: { language: 'en' },
    }),
  );
  const ok = await runTranslate(
    settings({ url: LIBRE_URL, apiKey: 'libre-key', appId: APP_ID, secret: SECRET }),
    { q: 'apple', source: 'en', target: 'zh' },
    { fetchImpl: libre.fetchImpl, timeoutMs: 1_000 },
  );
  assert.equal(ok.translatedText, '苹果');
  assert.equal(ok.provider, 'libretranslate');
  assert.equal(ok.detectedSource, 'en');
  assert.equal(libre.calls.length, 1);
  const call = libre.calls[0];
  assert.ok(call !== undefined);
  assert.equal(call.url, LIBRE_URL);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(call.body), {
    q: 'apple',
    source: 'en',
    target: 'zh',
    format: 'text',
    api_key: 'libre-key',
  });

  const noKey = captureFetch(() => jsonResponse({ translatedText: '苹果', detectedLanguage: 'en' }));
  const plain = await runTranslate(
    settings({ url: LIBRE_URL }),
    { q: 'apple', source: 'auto', target: 'zh' },
    { fetchImpl: noKey.fetchImpl, timeoutMs: 1_000 },
  );
  assert.equal(plain.detectedSource, 'en');
  const sent = noKey.calls[0];
  assert.ok(sent !== undefined);
  const payload = JSON.parse(sent.body) as Record<string, unknown>;
  assert.equal('api_key' in payload, false);

  const missing = captureFetch(() => jsonResponse({ translation: '苹果' }));
  await assert.rejects(
    () =>
      runTranslate(settings({ url: LIBRE_URL }), { q: 'apple', source: 'en', target: 'zh' }, {
        fetchImpl: missing.fetchImpl,
        timeoutMs: 1_000,
      }),
    (error: unknown) => {
      assert.ok(error instanceof TranslateFailure);
      assert.equal(error.status, 502);
      assert.match(error.message, /translatedText/);
      return true;
    },
  );

  const blank = captureFetch(() => jsonResponse({ translatedText: '   ' }));
  await assert.rejects(
    () =>
      runTranslate(settings({ url: LIBRE_URL }), { q: 'apple', source: 'en', target: 'zh' }, {
        fetchImpl: blank.fetchImpl,
        timeoutMs: 1_000,
      }),
    (error: unknown) => error instanceof TranslateFailure && error.status === 502,
  );
});

test('百度请求打到官方地址，签名用原文，失败时不返回译文', async () => {
  const baidu = captureFetch(() =>
    jsonResponse({
      from: 'en',
      to: 'zh',
      trans_result: [{ src: 'apple', dst: '苹果' }],
    }),
  );
  const ok = await runTranslate(
    settings({ provider: 'baidu', url: LIBRE_URL, appId: APP_ID, secret: SECRET }),
    { q: 'apple', source: 'auto', target: 'zh' },
    { fetchImpl: baidu.fetchImpl, timeoutMs: 1_000, salt: () => '65478' },
  );
  assert.equal(ok.translatedText, '苹果');
  assert.equal(ok.provider, 'baidu');
  assert.equal(ok.detectedSource, 'en');
  assert.equal(baidu.calls.length, 1);
  const call = baidu.calls[0];
  assert.ok(call !== undefined);
  assert.equal(call.url, BAIDU_TRANSLATE_ENDPOINT);
  assert.equal(call.url.includes('?'), false);
  assert.equal(call.url.includes(SECRET), false);
  assert.equal(call.method, 'POST');
  assert.equal(call.headers['content-type'], 'application/x-www-form-urlencoded');
  const params = new URLSearchParams(call.body);
  assert.equal(params.get('q'), 'apple');
  assert.equal(params.get('from'), 'auto');
  assert.equal(params.get('to'), 'zh');
  assert.equal(params.get('appid'), APP_ID);
  assert.equal(params.get('salt'), '65478');
  assert.equal(params.get('sign'), baiduSign(APP_ID, 'apple', '65478', SECRET));
  assert.equal(call.body.includes(SECRET), false);

  const mapped = captureFetch(() =>
    jsonResponse({
      from: 'zh',
      to: 'en',
      error_code: 52000,
      trans_result: [
        { src: '苹果', dst: 'apple' },
        { src: '香蕉', dst: 'banana' },
      ],
    }),
  );
  const lines = await runTranslate(
    settings({ appId: APP_ID, secret: SECRET }),
    { q: '苹果\n香蕉', source: 'zh-CN', target: 'en' },
    { fetchImpl: mapped.fetchImpl, timeoutMs: 1_000, salt: () => '1' },
  );
  assert.equal(lines.translatedText, 'apple\nbanana');
  assert.equal(lines.detectedSource, null);
  const mappedCall = mapped.calls[0];
  assert.ok(mappedCall !== undefined);
  const mappedParams = new URLSearchParams(mappedCall.body);
  assert.equal(mappedParams.get('from'), 'zh');
  assert.equal(mappedParams.get('to'), 'en');
  assert.equal(new URLSearchParams(mappedCall.body).get('sign'), baiduSign(APP_ID, '苹果\n香蕉', '1', SECRET));

  const signedWrong = captureFetch(() =>
    jsonResponse({
      error_code: '54001',
      error_msg: 'Invalid Sign',
      trans_result: [{ src: 'apple', dst: '不要采用这段假译文' }],
    }),
  );
  await assert.rejects(
    () =>
      runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'zh' }, {
        fetchImpl: signedWrong.fetchImpl,
        timeoutMs: 1_000,
        salt: () => '9',
      }),
    (error: unknown) => {
      assert.ok(error instanceof TranslateFailure);
      assert.equal(error.status, 502);
      assert.match(error.message, /54001/);
      assert.match(error.message, /Invalid Sign/);
      assert.equal(error.message.includes('不要采用'), false);
      assert.equal(error.message.includes(SECRET), false);
      return true;
    },
  );

  const emptyDst = captureFetch(() => jsonResponse({ trans_result: [{ src: 'apple', dst: '  ' }] }));
  await assert.rejects(
    () =>
      runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'zh' }, {
        fetchImpl: emptyDst.fetchImpl,
        timeoutMs: 1_000,
      }),
    (error: unknown) => error instanceof TranslateFailure && /未返回译文/.test(error.message),
  );

  const httpFail = captureFetch(() => jsonResponse({ error_code: 52003, error_msg: 'Unauthorized' }, 500));
  await assert.rejects(
    () =>
      runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'zh' }, {
        fetchImpl: httpFail.fetchImpl,
        timeoutMs: 1_000,
      }),
    (error: unknown) => {
      assert.ok(error instanceof TranslateFailure);
      assert.equal(error.status, 502);
      assert.match(error.message, /HTTP 500/);
      assert.match(error.message, /52003/);
      return true;
    },
  );

  const down = captureFetch(() => {
    throw new Error('socket hang up');
  });
  await assert.rejects(
    () =>
      runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'zh' }, {
        fetchImpl: down.fetchImpl,
        timeoutMs: 1_000,
      }),
    (error: unknown) => {
      assert.ok(error instanceof TranslateFailure);
      assert.match(error.message, /socket hang up/);
      assert.equal(error.message.includes(SECRET), false);
      return true;
    },
  );

  const autoTarget = captureFetch(() => jsonResponse({ translatedText: '不应被调用' }));
  await assert.rejects(
    () =>
      runTranslate(settings({ appId: APP_ID, secret: SECRET }), { q: 'apple', source: 'en', target: 'auto' }, {
        fetchImpl: autoTarget.fetchImpl,
        timeoutMs: 1_000,
      }),
    (error: unknown) => {
      assert.ok(error instanceof TranslateFailure);
      assert.equal(error.status, 400);
      assert.match(error.message, /auto/);
      assert.equal(autoTarget.calls.length, 0);
      return true;
    },
  );
});

test('POST /api/translate 保持 q/source/target，并附加 provider；错误响应没有译文', async () => {
  const idle = captureFetch(() => jsonResponse({ translatedText: 'nope' }));
  await withApi(settings(), idle.fetchImpl, async (base) => {
    const { status, json } = await postTranslate(base, { q: 'apple', source: 'en', target: 'zh' });
    assert.equal(status, 503);
    assertNoTranslation(json);
    const body = json as { error: { code: string; message: string } };
    assert.equal(body.error.code, 'service_unavailable');
    assert.match(body.error.message, /未配置/);
    assert.equal(idle.calls.length, 0);
  });

  const baidu = captureFetch(() =>
    jsonResponse({ from: 'en', to: 'zh', trans_result: [{ src: 'apple', dst: '苹果' }] }),
  );
  await withApi(
    settings({ appId: APP_ID, secret: SECRET }),
    baidu.fetchImpl,
    async (base) => {
      const { status, json } = await postTranslate(base, { q: 'apple', source: 'en', target: 'zh' });
      assert.equal(status, 200);
      assert.deepEqual(json, {
        translatedText: '苹果',
        source: 'en',
        target: 'zh',
        detectedSource: null,
        provider: 'baidu',
      });
      assert.equal(JSON.stringify(json).includes(SECRET), false);
    },
    () => '65478',
  );

  const libre = captureFetch(() => jsonResponse({ translatedText: '苹果' }));
  await withApi(settings({ url: LIBRE_URL }), libre.fetchImpl, async (base) => {
    const bad = await postTranslate(base, { source: 'en' });
    assert.equal(bad.status, 400);
    assertNoTranslation(bad.json);
    assert.equal(libre.calls.length, 0);

    const { status, json } = await postTranslate(base, { q: 'apple' });
    assert.equal(status, 200);
    assert.deepEqual(json, {
      translatedText: '苹果',
      source: 'auto',
      target: 'zh',
      detectedSource: null,
      provider: 'libretranslate',
    });
  });

  const upstream = captureFetch(() =>
    jsonResponse({ error_code: '54003', error_msg: '访问频率受限' }),
  );
  await withApi(settings({ appId: APP_ID, secret: SECRET }), upstream.fetchImpl, async (base) => {
    const { status, json } = await postTranslate(base, { q: 'apple', source: 'en', target: 'zh' });
    assert.equal(status, 502);
    assertNoTranslation(json);
    const body = json as { error: { code: string; message: string } };
    assert.equal(body.error.code, 'upstream_error');
    assert.match(body.error.message, /54003/);
    assert.equal(body.error.message.includes(SECRET), false);
    assert.equal(body.error.message.includes(APP_ID), false);
  });
});
