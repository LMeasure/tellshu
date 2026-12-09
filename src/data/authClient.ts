/**
 * 邮箱验证码后端 API 客户端（唯一发验证码请求的地方）。
 * ------------------------------------------------------------------
 * 只做 HTTP：POST /api/auth/send-code、POST /api/auth/verify-code。
 * 不含业务规则（编排在 src/domain/authFlow），不碰平台 API。
 *
 * 与 asrClient 同构：VITE_API_BASE_URL 基址（默认 /api）、globalThis.setTimeout
 * 超时、ApiRequestError 带 status+code、非 JSON 显式报错（SPA 回退防护）。
 * 错误码由服务端给出，UI 映射为可读文案（见 authFlow）。
 *
 * 服务端契约（server/src/routes/auth.ts）：
 *   200 → { ok:true, expires_in_sec } / { ok:true, verified:true }
 *   400 → { error:{ code:'bad_request', message } }（参数/验证码错误）
 *   429 → { error:{ code:'rate_limited', details:{ retry_after_sec } } }
 *   503 → { error:{ code:'service_unavailable' } }（邮件服务未接入）
 *   502 → { error:{ code:'upstream_error' } }（邮件投递失败）
 */

import { ApiRequestError } from './asrClient'

/** 与词典/ASR/检索同源同口径；可选链是 tsx 单测必需（import.meta.env 可能 undefined） */
export const AUTH_API_BASE: string = import.meta.env?.VITE_API_BASE_URL ?? '/api'

const DEFAULT_TIMEOUT_MS = 20_000

export type VerificationPurpose = 'register' | 'reset'

export interface SendCodeResponse {
  ok: true
  expires_in_sec: number
}

export interface VerifyCodeResponse {
  ok: true
  verified: true
}

/** 仅测试注入的打桩 fetch（默认未定义走真实 fetch） */
let fetchImpl: typeof fetch | null = null
export function setAuthFetchImpl(fn: typeof fetch | null): void {
  fetchImpl = fn
}

function endpoint(path: string): string {
  return `${AUTH_API_BASE.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}

async function requestJson<T>(
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const controller = new AbortController()
  const timer = globalThis.setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
  try {
    const doFetch = fetchImpl ?? globalThis.fetch
    const response = await doFetch(endpoint(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await response.text()
    let payload: unknown = null
    if (text !== '') {
      try {
        payload = JSON.parse(text) as unknown
      } catch {
        payload = null
      }
    }
    if (!response.ok) {
      const bodyErr =
        payload !== null && typeof payload === 'object' && 'error' in payload
          ? (
              payload as {
                error?: {
                  message?: string
                  code?: string
                  details?: Record<string, unknown>
                }
              }
            ).error
          : undefined
      throw new ApiRequestError(
        response.status,
        bodyErr?.message ?? `请求失败（HTTP ${response.status}）`,
        bodyErr?.code,
        bodyErr?.details,
      )
    }
    if (payload === null) throw new Error('服务端返回了非 JSON 响应')
    return payload as T
  } catch (e) {
    if (e instanceof ApiRequestError) throw e
    if (e instanceof Error && e.name === 'AbortError') throw new Error('请求超时，请重试')
    // fetch 失败（后端未启动 / 断网）→ 离线提示，不假报成功
    throw new Error('无法连接后端服务，请确认服务已启动')
  } finally {
    globalThis.clearTimeout(timer)
  }
}

export const authClient = {
  sendCode(email: string, purpose: VerificationPurpose): Promise<SendCodeResponse> {
    return requestJson<SendCodeResponse>('auth/send-code', { email, purpose })
  },
  verifyCode(email: string, purpose: VerificationPurpose, code: string): Promise<VerifyCodeResponse> {
    return requestJson<VerifyCodeResponse>('auth/verify-code', { email, purpose, code })
  },
}
