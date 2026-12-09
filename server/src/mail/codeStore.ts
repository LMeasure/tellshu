// =============================================================================
// 邮箱验证码存储与校验（纯逻辑 + 进程内可注入 store）
// -----------------------------------------------------------------------------
// 设计要点：
//   · 验证码只存**摘要**（SHA-256），不存明文；邮件正文里的明文码发完即弃。
//   · 一次性：校验成功即删除，重放返回 expired/used。
//   · 过期：超过 ttlMs 自动视为失效（读取时惰性清理）。
//   · 防刷：同邮箱两次发码最小间隔 resendCooldownMs。
//   · 尝试上限：连续错误达到 maxVerifyAttempts 即作废（防暴力枚举 6 位码）。
//   · 进程内存储：重启即失效（用户重新发码即可）；多实例部署需换共享 store
//     （接口已抽象，替换实现不动业务），本限制如实记录、不虚报。
// =============================================================================

import { createHash, randomInt, randomUUID } from 'node:crypto';

export type VerificationPurpose = 'register' | 'reset';

export interface CodeStoreOptions {
  ttlMs: number;
  resendCooldownMs: number;
  maxVerifyAttempts: number;
  /** 注入时钟便于单测；默认 Date.now */
  now?: () => number;
}

interface CodeEntry {
  email: string;
  purpose: VerificationPurpose;
  /** SHA-256(code)，不存明文 */
  codeHash: string;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
}

export type SendResult =
  | { ok: true; code: string; expiresInSec: number }
  | { ok: false; reason: 'cooldown'; retryAfterSec: number };

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'expired' | 'mismatch' | 'too_many_attempts' };

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function digestCode(code: string): string {
  return createHash('sha256').update(code).digest('hex');
}

/** 生成 6 位数字验证码（crypto.randomInt，非 Math.random） */
export function generateCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export class VerificationCodeStore {
  private readonly entries = new Map<string, CodeEntry>();
  /** 冷却计时与码条目分离：码被一次性消费后冷却仍生效（防「验完即刷」） */
  private readonly lastSentAt = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly options: CodeStoreOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  private key(email: string, purpose: VerificationPurpose): string {
    return `${purpose}:${normalizeEmail(email)}`;
  }

  /** 惰性清理已过期的某个 key */
  private purgeExpired(key: string): void {
    const entry = this.entries.get(key);
    if (entry && this.now() >= entry.expiresAt) this.entries.delete(key);
  }

  /**
   * 发码：返回明文 code 供邮件正文使用（调用方发完即弃，绝不写日志）。
   * 冷却期内返回 cooldown，不生成新码、不覆盖旧码。
   */
  issue(email: string, purpose: VerificationPurpose): SendResult {
    const key = this.key(email, purpose);
    this.purgeExpired(key);
    const now = this.now();
    const sentAt = this.lastSentAt.get(key);
    if (sentAt !== undefined && now - sentAt < this.options.resendCooldownMs) {
      return {
        ok: false,
        reason: 'cooldown',
        retryAfterSec: Math.ceil((this.options.resendCooldownMs - (now - sentAt)) / 1000),
      };
    }
    if (sentAt !== undefined) this.lastSentAt.delete(key); // 过期冷却记录随手清掉
    const code = generateCode();
    this.entries.set(key, {
      email: normalizeEmail(email),
      purpose,
      codeHash: digestCode(code),
      expiresAt: now + this.options.ttlMs,
      lastSentAt: now,
      attempts: 0,
    });
    this.lastSentAt.set(key, now);
    return { ok: true, code, expiresInSec: Math.ceil(this.options.ttlMs / 1000) };
  }

  /** 验码：成功即删除（一次性）；失败累计次数，超限作废 */
  verify(email: string, purpose: VerificationPurpose, code: string): VerifyResult {
    const key = this.key(email, purpose);
    this.purgeExpired(key);
    const entry = this.entries.get(key);
    if (!entry) return { ok: false, reason: 'not_found' };
    if (entry.attempts >= this.options.maxVerifyAttempts) {
      this.entries.delete(key);
      return { ok: false, reason: 'too_many_attempts' };
    }
    if (digestCode(code) !== entry.codeHash) {
      entry.attempts += 1;
      if (entry.attempts >= this.options.maxVerifyAttempts) this.entries.delete(key);
      return { ok: false, reason: 'mismatch' };
    }
    // 成功：一次性消费
    this.entries.delete(key);
    return { ok: true };
  }

  /**
   * 作废某个邮箱的码（发信失败时调用，避免留下从未送达却可验的码）。
   * 同时清掉冷却计时——信没发出去，用户应能立即重试。
   */
  invalidate(email: string, purpose: VerificationPurpose): void {
    const key = this.key(email, purpose);
    this.entries.delete(key);
    this.lastSentAt.delete(key);
  }

  /** 仅供测试/运维诊断：当前在效码数量（不含明文码） */
  size(): number {
    return this.entries.size;
  }
}

/** 生成发码幂等键（日志里只出现这个，不出现邮箱明文以外的敏感信息） */
export function issueId(): string {
  return randomUUID();
}
