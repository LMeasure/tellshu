// =============================================================================
// POST /api/auth/send-code     发送邮箱验证码
// POST /api/auth/verify-code   校验邮箱验证码
// -----------------------------------------------------------------------------
// · 未配置邮件 provider → 503「邮件服务未接入」，绝不生成/返回假验证码。
// · 验证码只在服务端内存 + 摘要存储；响应永不携带验证码明文。
// · 429 = 发码过于频繁（带 retry_after_sec）；400 = 参数/验证码错误。
// =============================================================================

import { Router } from 'express';
import { ApiError, asyncHandler } from '../http/errors';
import type { MailProvider } from '../mail/provider';
import { buildVerificationMail } from '../mail/provider';
import {
  VerificationCodeStore,
  type VerificationPurpose,
} from '../mail/codeStore';

export interface AuthRouteDeps {
  provider: MailProvider | null;
  codes: VerificationCodeStore;
}

function parseEmail(raw: unknown): string {
  if (typeof raw !== 'string') throw ApiError.badRequest('邮箱格式不正确');
  const email = raw.trim().toLowerCase();
  // 基本格式：一个 @、前后非空、@ 后含点；不做过度严格 RFC 校验
  const at = email.indexOf('@');
  if (at <= 0 || at >= email.length - 1 || !email.includes('.', at + 1) || email.endsWith('.')) {
    throw ApiError.badRequest('邮箱格式不正确');
  }
  return email;
}

function parsePurpose(raw: unknown): VerificationPurpose {
  if (raw === 'register' || raw === 'reset') return raw;
  throw ApiError.badRequest('验证用途不合法');
}

function parseCode(raw: unknown): string {
  if (typeof raw !== 'string' || !/^\d{6}$/.test(raw.trim())) {
    throw ApiError.badRequest('验证码为 6 位数字');
  }
  return raw.trim();
}

export function createAuthRouter(deps: AuthRouteDeps): Router {
  const router = Router();

  router.post(
    '/auth/send-code',
    asyncHandler(async (req, res) => {
      if (!deps.provider) {
        throw ApiError.serviceUnavailable('邮件服务未接入，请联系管理员配置');
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const email = parseEmail(body.email);
      const purpose = parsePurpose(body.purpose);

      const issued = deps.codes.issue(email, purpose);
      if (!issued.ok) {
        res.status(429).json({
          error: {
            code: 'rate_limited',
            message: '发送过于频繁，请稍后再试',
            details: { retry_after_sec: issued.retryAfterSec },
          },
        });
        return;
      }

      const mail = buildVerificationMail(purpose, issued.code, issued.expiresInSec);
      try {
        await deps.provider.send({ ...mail, to: email });
      } catch (err) {
        // 发信失败：作废刚生成的码，避免留下「从未送达却可验」的验证码；
        // 归一为 502 upstream_error（不泄露上游内部细节），客户端可稍后重试
        deps.codes.invalidate(email, purpose);
        process.stderr.write(
          `[auth] 邮件发送失败: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        throw ApiError.upstream('邮件发送失败，请稍后重试');
      }
      // 响应不含验证码明文（明文只在内存发信正文里，发出后不落盘、不写日志）
      res.json({ ok: true, expires_in_sec: issued.expiresInSec });
    }),
  );

  router.post(
    '/auth/verify-code',
    asyncHandler(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const email = parseEmail(body.email);
      const purpose = parsePurpose(body.purpose);
      const code = parseCode(body.code);

      const result = deps.codes.verify(email, purpose, code);
      if (!result.ok) {
        const messages: Record<string, string> = {
          not_found: '验证码不存在或已使用，请重新发送',
          expired: '验证码已过期，请重新发送',
          mismatch: '验证码错误，请重新输入',
          too_many_attempts: '尝试次数过多，请重新发送验证码',
        };
        throw ApiError.badRequest(messages[result.reason] ?? '验证码校验失败');
      }
      res.json({ ok: true, verified: true });
    }),
  );

  return router;
}
