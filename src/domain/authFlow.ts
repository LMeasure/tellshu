/**
 * 邮箱验证码业务编排（发码 → 验码 → 注册 / 重置密码）。
 * ------------------------------------------------------------------
 * 职责边界：authClient 只做 HTTP，本文件负责：
 *   1. 业务编排：**先验码再写本地凭证**（验证码一次性，验过即作废）；
 *   2. 发码预检：注册用途要求邮箱未被占用、重置用途要求邮箱已注册，
 *      不满足时不发码（也不消耗验证码）；
 *   3. 错误映射：服务端错误码 → 可读文案 + 冷却秒数（429 的
 *      retry_after_sec 透传给 UI 做倒计时）。
 *
 * 与本地桩的关系：账号凭证仍在 Dexie sync_meta（见 services/auth/web.ts），
 * 邮箱真实性由服务端邮件通道验证（未接入时如实 503，绝不发假码）。
 * 云端接入（Supabase）后凭证迁往服务端，本编排顺序不变。
 */

import { ApiRequestError } from '@/data/asrClient'
import { authClient, type VerificationPurpose } from '@/data/authClient'
import {
  authService,
  AuthError,
  isEmailLike,
  normalizeEmail,
} from '@/services/auth'
import type { AuthSession } from '@/services/auth/types'

/** 前端重发倒计时基准（秒）；服务端默认冷却 60s，实际以 429 的 retry_after_sec 为准 */
export const RESEND_COOLDOWN_SEC = 60

/** 验证码链路错误（发码/验码）；message 可直接展示，retryAfterSec 供 UI 倒计时 */
export class VerificationError extends Error {
  constructor(
    readonly code:
      | 'rate_limited'
      | 'service_unavailable'
      | 'upstream_error'
      | 'bad_request'
      | 'network',
    message: string,
    readonly retryAfterSec?: number,
  ) {
    super(message)
    this.name = 'VerificationError'
  }
}

/** 服务端错误 → 可读 VerificationError；无法识别时给出兜底文案（不泄露内部细节） */
function mapVerificationError(e: unknown): VerificationError {
  if (e instanceof ApiRequestError) {
    if (e.status === 429) {
      const raw = e.details?.retry_after_sec
      const sec = typeof raw === 'number' && raw > 0 ? Math.ceil(raw) : RESEND_COOLDOWN_SEC
      return new VerificationError('rate_limited', `发送过于频繁，请 ${sec} 秒后再试`, sec)
    }
    if (e.status === 503) {
      return new VerificationError(
        'service_unavailable',
        '邮件服务未接入，暂时无法发送验证码，请稍后再试或联系管理员',
      )
    }
    if (e.status === 502) {
      return new VerificationError('upstream_error', '邮件发送失败，请稍后重试')
    }
    if (e.status === 400) {
      // 服务端 400 文案已是人话（验证码错误/已过期/次数过多等），直接透传
      return new VerificationError('bad_request', e.message)
    }
    return new VerificationError('bad_request', e.message || '请求失败，请重试')
  }
  // authClient 的网络/超时错误已是人话（无法连接后端服务 / 请求超时）
  return new VerificationError('network', e instanceof Error ? e.message : '网络异常，请重试')
}

function assertEmail(raw: string): string {
  const email = normalizeEmail(raw)
  if (!email) throw new AuthError('EMAIL_REQUIRED', '请输入邮箱')
  if (!isEmailLike(email)) throw new AuthError('EMAIL_INVALID', '邮箱格式不正确，请检查')
  return email
}

function assertCode(raw: string): string {
  const code = raw.trim()
  if (!/^\d{6}$/.test(code)) throw new VerificationError('bad_request', '请输入 6 位数字验证码')
  return code
}

async function verifyCodeOrThrow(
  email: string,
  purpose: VerificationPurpose,
  code: string,
): Promise<void> {
  try {
    await authClient.verifyCode(email, purpose, code)
  } catch (e) {
    throw mapVerificationError(e)
  }
}

export const authFlow = {
  /**
   * 发送验证码（注册 / 重置共用）。
   * 预检先行：注册要求邮箱未占用、重置要求邮箱已注册 —— 不满足时不发请求。
   */
  async sendVerificationCode(
    rawEmail: string,
    purpose: VerificationPurpose,
  ): Promise<{ expires_in_sec: number }> {
    const email = assertEmail(rawEmail)
    const exists = await authService.hasAccount(email)
    if (purpose === 'register' && exists) {
      throw new AuthError('EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录')
    }
    if (purpose === 'reset' && !exists) {
      throw new AuthError('EMAIL_NOT_REGISTERED', '该邮箱尚未注册，请先注册')
    }
    try {
      const r = await authClient.sendCode(email, purpose)
      return { expires_in_sec: r.expires_in_sec }
    } catch (e) {
      throw mapVerificationError(e)
    }
  },

  /**
   * 注册（邮箱验证码版）：预检 → 验码（一次性）→ 本地建档并登录。
   * 验码成功后建档失败的窗口极小（如 Web Crypto 不可用），失败需重新发码。
   */
  async registerWithCode(input: {
    email: string
    password: string
    code: string
  }): Promise<AuthSession> {
    const email = assertEmail(input.email)
    if (!input.password) throw new AuthError('PASSWORD_REQUIRED', '请输入密码')
    const code = assertCode(input.code)
    if (await authService.hasAccount(email)) {
      throw new AuthError('EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录')
    }
    await verifyCodeOrThrow(email, 'register', code)
    return authService.register({ email, password: input.password })
  },

  /**
   * 重置密码（忘记密码，邮箱验证码版）：预检 → 验码 → 换盐换摘要并自动登录。
   * user_id 不变（stableUserId(email) 确定性），历史数据归属不变。
   */
  async resetPasswordWithCode(input: {
    email: string
    password: string
    code: string
  }): Promise<AuthSession> {
    const email = assertEmail(input.email)
    if (!input.password) throw new AuthError('PASSWORD_REQUIRED', '请输入新密码')
    const code = assertCode(input.code)
    if (!(await authService.hasAccount(email))) {
      throw new AuthError('EMAIL_NOT_REGISTERED', '该邮箱尚未注册，请先注册')
    }
    await verifyCodeOrThrow(email, 'reset', code)
    return authService.resetPassword({ email, password: input.password })
  },
}
