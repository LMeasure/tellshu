/**
 * 邮箱验证码前端链路回归（authFlow 编排 + authClient 契约 + resetPassword）
 * ------------------------------------------------------------------
 * 真库：fake-indexeddb + 真实 Dexie 驱动；HTTP 用 setAuthFetchImpl 打桩。
 * 覆盖：
 *   1. 发码预检：注册用途已注册 / 重置用途未注册 → 本地拦下，不发请求
 *   2. 发码成功返回 expires_in_sec；503 未接入 / 429 冷却 映射人话 + 秒数
 *   3. 网络失败（fetch reject）→ 人话「无法连接后端服务」
 *   4. 注册：发码→验码成功→建档+登录；验码失败（400）→ 不建档
 *   5. 验证码格式：非 6 位数字本地拦下
 *   6. 重置密码：验码成功 → 换盐换摘要，旧密码失效（PASSWORD_MISMATCH）、
 *      新密码可登录，user_id / owner 不变（数据归属不变）
 *   7. 重置：邮箱未注册 → 本地拦下；验码失败 → 密码不变
 *   8. 服务端错误码透传：验证码错误/过期/次数过多文案来自服务端
 *
 * 运行：npx tsx scripts/test_auth_flow.ts
 */

import 'fake-indexeddb/auto'
import { authFlow, VerificationError, RESEND_COOLDOWN_SEC } from '../src/domain/authFlow'
import { setAuthFetchImpl } from '../src/data/authClient'
import { authService, AuthError } from '../src/services/auth'
import { storage } from '../src/services/storage'
import { getCurrentOwner, stableUserId } from '../src/domain/owner'

let checks = 0
function eq(actual: unknown, expected: unknown, msg: string) {
  checks += 1
  if (actual !== expected) {
    throw new Error(`${msg}（期望 ${String(expected)}，实际 ${String(actual)}）`)
  }
}
function ok(cond: boolean, msg: string) {
  checks += 1
  if (!cond) throw new Error(msg)
}

async function captures(
  fn: () => Promise<unknown>,
): Promise<{ kind: 'AuthError' | 'VerificationError' | 'Error'; code?: string; message: string; retryAfterSec?: number }> {
  try {
    await fn()
  } catch (e) {
    if (e instanceof AuthError) return { kind: 'AuthError', code: e.code, message: e.message }
    if (e instanceof VerificationError)
      return {
        kind: 'VerificationError',
        code: e.code,
        message: e.message,
        retryAfterSec: e.retryAfterSec,
      }
    if (e instanceof Error) return { kind: 'Error', message: e.message }
    throw new Error(`期望 Error，实际 ${String(e)}`)
  }
  throw new Error('期望抛错，但调用成功')
}

// ---------- fetch 打桩 ----------
type StubRoute = (path: string, body: Record<string, unknown>) => { status: number; json: unknown }

function useStubFetch(route: StubRoute): { calls: Array<{ path: string; body: Record<string, unknown> }> } {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = []
  setAuthFetchImpl((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const path = url.replace(/^.*\/api\//, '/api/')
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    calls.push({ path, body })
    const r = route(path, body)
    return new Response(JSON.stringify(r.json), {
      status: r.status,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch)
  return calls
}

function okJson(): { status: number; json: unknown } {
  return { status: 200, json: { ok: true } }
}

function errJson(status: number, code: string, message: string, details?: Record<string, unknown>) {
  return { status, json: { error: { code, message, ...(details ? { details } : {}) } } }
}

async function reset() {
  setAuthFetchImpl(null)
  await storage.clearAll()
}

async function run() {
  await reset()

  // ---------- 1. 发码预检：本地拦下、不发请求 ----------
  let calls = useStubFetch(() => okJson())
  // 注册用途 + 不存在的邮箱 → 可发（预检通过）
  await authFlow.sendVerificationCode('new@example.com', 'register')
  eq(calls.length, 1, '预检通过后才发请求')
  eq(calls[0].path, '/api/auth/send-code', '发码端点路径')
  eq(calls[0].body.purpose, 'register', 'purpose=register')

  // 重置用途 + 不存在的邮箱 → 本地拦下
  calls.length = 0
  let r = await captures(() => authFlow.sendVerificationCode('ghost@example.com', 'reset'))
  eq(r.kind, 'AuthError', '重置未注册邮箱抛 AuthError')
  eq(r.code, 'EMAIL_NOT_REGISTERED', '错误码 EMAIL_NOT_REGISTERED')
  eq(calls.length, 0, '预检拦下时不发请求')

  // 建号后再测注册用途预检
  await authService.register({ email: 'taken@example.com', password: 'pw123456' })
  calls.length = 0
  r = await captures(() => authFlow.sendVerificationCode('Taken@Example.com', 'register'))
  eq(r.code, 'EMAIL_ALREADY_REGISTERED', '注册已占用邮箱错误码')
  eq(calls.length, 0, '已注册邮箱不发码')

  // 邮箱格式本地校验
  r = await captures(() => authFlow.sendVerificationCode('bad-email', 'register'))
  eq(r.code, 'EMAIL_INVALID', '邮箱格式本地校验')

  // ---------- 2. 发码错误映射 ----------
  calls = useStubFetch(() => errJson(503, 'service_unavailable', '邮件服务未接入，请联系管理员配置'))
  r = await captures(() => authFlow.sendVerificationCode('a@b.com', 'register'))
  eq(r.kind, 'VerificationError', '503 → VerificationError')
  eq(r.code, 'service_unavailable', '503 错误码')
  ok(r.message.includes('邮件服务未接入'), '503 文案人话')

  calls = useStubFetch(() =>
    errJson(429, 'rate_limited', '发送过于频繁，请稍后再试', { retry_after_sec: 45 }),
  )
  r = await captures(() => authFlow.sendVerificationCode('a@b.com', 'register'))
  eq(r.code, 'rate_limited', '429 错误码')
  eq(r.retryAfterSec, 45, '429 retry_after_sec 透传')
  ok(r.message.includes('45'), '429 文案带秒数')

  // 429 无 details 时兜底为 RESEND_COOLDOWN_SEC
  calls = useStubFetch(() => errJson(429, 'rate_limited', '发送过于频繁，请稍后再试'))
  r = await captures(() => authFlow.sendVerificationCode('a@b.com', 'register'))
  eq(r.retryAfterSec, RESEND_COOLDOWN_SEC, '429 缺 details 兜底秒数')

  // 网络失败
  setAuthFetchImpl((async () => {
    throw new TypeError('fetch failed')
  }) as typeof fetch)
  r = await captures(() => authFlow.sendVerificationCode('a@b.com', 'register'))
  eq(r.kind, 'VerificationError', 'fetch 失败 → VerificationError')
  eq(r.code, 'network', '网络错误码')
  ok(r.message.includes('无法连接后端服务'), '网络错误文案人话')

  await reset()

  // ---------- 3. 注册：发码 → 验码 → 建档 ----------
  calls = useStubFetch((path, body) => {
    if (path.endsWith('/auth/send-code')) return { status: 200, json: { ok: true, expires_in_sec: 300 } }
    if (path.endsWith('/auth/verify-code')) {
      return body.code === '123456'
        ? { status: 200, json: { ok: true, verified: true } }
        : errJson(400, 'bad_request', '验证码错误，请重新输入')
    }
    return errJson(404, 'not_found', 'nope')
  })

  const sent = await authFlow.sendVerificationCode('alice@example.com', 'register')
  eq(sent.expires_in_sec, 300, '发码返回有效期')

  // 验码失败 → 不建档
  r = await captures(() =>
    authFlow.registerWithCode({ email: 'alice@example.com', password: 'pw123456', code: '000000' }),
  )
  eq(r.kind, 'VerificationError', '验码失败类型')
  ok(r.message.includes('验证码错误'), '验码失败文案来自服务端')
  eq(await authService.hasAccount('alice@example.com'), false, '验码失败不建档')

  // 验证码格式本地校验（不发请求）
  calls.length = 0
  r = await captures(() =>
    authFlow.registerWithCode({ email: 'alice@example.com', password: 'pw123456', code: '12ab56' }),
  )
  eq(r.code, 'bad_request', '验证码格式错误码')
  ok(r.message.includes('6 位数字'), '验证码格式文案')
  eq(calls.length, 0, '格式错误不发请求')

  // 验码成功 → 建档 + 登录
  const s = await authFlow.registerWithCode({
    email: 'Alice@Example.com',
    password: 'pw123456',
    code: '123456',
  })
  eq(s.email, 'alice@example.com', '注册邮箱归一化')
  eq(s.is_guest, false, '注册会话非游客')
  eq(await authService.isLoggedIn(), true, '注册后已登录')
  eq(await getCurrentOwner(), stableUserId('alice@example.com'), 'owner 正确')
  ok(
    calls.some((c) => c.path.endsWith('/auth/verify-code') && c.body.purpose === 'register'),
    '注册走 register 用途验码',
  )

  // 重复注册（已建档）本地拦下
  calls.length = 0
  r = await captures(() =>
    authFlow.registerWithCode({ email: 'alice@example.com', password: 'x', code: '123456' }),
  )
  eq(r.code, 'EMAIL_ALREADY_REGISTERED', '重复注册错误码')
  eq(calls.length, 0, '重复注册不发请求')

  await authService.logout()
  await reset()

  // ---------- 4. 重置密码 ----------
  await authService.register({ email: 'bob@example.com', password: 'oldPass1' })
  const ownerBefore = await getCurrentOwner()
  await authService.logout()

  calls = useStubFetch((path, body) => {
    if (path.endsWith('/auth/send-code')) return { status: 200, json: { ok: true, expires_in_sec: 300 } }
    if (path.endsWith('/auth/verify-code')) {
      return body.code === '654321' && body.purpose === 'reset'
        ? { status: 200, json: { ok: true, verified: true } }
        : errJson(400, 'bad_request', '验证码错误，请重新输入')
    }
    return errJson(404, 'not_found', 'nope')
  })

  // 重置用途发码（邮箱已注册 → 预检通过）
  await authFlow.sendVerificationCode('bob@example.com', 'reset')
  ok(
    calls.some((c) => c.body.purpose === 'reset'),
    '重置走 reset 用途',
  )

  // 验码失败 → 密码不变（旧密码仍可登录，直接断言成功）
  r = await captures(() =>
    authFlow.resetPasswordWithCode({ email: 'bob@example.com', password: 'newPass2', code: '111111' }),
  )
  ok(r.message.includes('验证码错误'), '重置验码失败文案')
  eq(
    (await authService.login({ email: 'bob@example.com', password: 'oldPass1' })).email,
    'bob@example.com',
    '验码失败后旧密码仍可登录（密码未变）',
  )

  // 验码成功 → 重置并自动登录
  await authService.logout()
  const s2 = await authFlow.resetPasswordWithCode({
    email: 'BOB@example.com',
    password: 'newPass2',
    code: '654321',
  })
  eq(s2.is_guest, false, '重置后自动登录')
  eq(await getCurrentOwner(), ownerBefore, '重置后 owner 不变（数据归属不变）')

  r = await captures(() => authService.login({ email: 'bob@example.com', password: 'oldPass1' }))
  eq(r.code, 'PASSWORD_MISMATCH', '旧密码失效')
  eq(
    (await authService.login({ email: 'bob@example.com', password: 'newPass2' })).email,
    'bob@example.com',
    '新密码可登录',
  )

  // 重置：未注册邮箱本地拦下
  calls.length = 0
  r = await captures(() =>
    authFlow.resetPasswordWithCode({ email: 'ghost@example.com', password: 'p', code: '123456' }),
  )
  eq(r.code, 'EMAIL_NOT_REGISTERED', '重置未注册邮箱错误码')
  eq(calls.length, 0, '未注册邮箱不发请求')

  // ---------- 5. 服务端错误码透传（过期 / 次数过多） ----------
  calls = useStubFetch(() => errJson(400, 'bad_request', '验证码已过期，请重新发送'))
  r = await captures(() =>
    authFlow.registerWithCode({ email: 'new2@example.com', password: 'pw123456', code: '123456' }),
  )
  ok(r.message.includes('已过期'), '过期文案来自服务端')

  calls = useStubFetch(() => errJson(400, 'bad_request', '尝试次数过多，请重新发送验证码'))
  r = await captures(() =>
    authFlow.registerWithCode({ email: 'new2@example.com', password: 'pw123456', code: '123456' }),
  )
  ok(r.message.includes('次数过多'), '次数过多文案来自服务端')

  setAuthFetchImpl(null)
  console.log(`test_auth_flow: OK（${checks} 断言）`)
}

run().catch((e) => {
  console.error('test_auth_flow FAILED:', e)
  process.exit(1)
})
