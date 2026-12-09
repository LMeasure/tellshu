/**
 * 本地账号凭证回归：邮箱唯一 + 密码一致 + 明确错误提示
 * ------------------------------------------------------------------
 * 真库：fake-indexeddb + 真实 Dexie 驱动。覆盖：
 *   1. 注册成功 → 会话/owner/账号凭证落库
 *   2. 邮箱唯一：同邮箱（含大小写/空格差异）重复注册被拒，文案明确
 *   3. 不同邮箱可各自注册，owner 不同
 *   4. 登录密码一致成功；不一致 → PASSWORD_MISMATCH 且文案明确
 *   5. 未注册邮箱登录 → EMAIL_NOT_REGISTERED 且文案明确
 *   6. 邮箱格式/空值校验
 *   7. 密码不明文落库（摘要 + 盐），退出后凭证仍在可重登
 *   8. 游客登录不受账号凭证影响
 *   9. 零 schema：账号写在 sync_meta，v14 stores 未变
 *
 * 运行：npx tsx scripts/test_auth_credentials.ts
 */

import 'fake-indexeddb/auto'
import { authService, AuthError } from '../src/services/auth'
import type { AuthErrorCode } from '../src/services/auth'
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

async function capturesCode(fn: () => Promise<unknown>): Promise<{ code: AuthErrorCode; message: string }> {
  try {
    await fn()
  } catch (e) {
    if (e instanceof AuthError) return { code: e.code, message: e.message }
    throw new Error(`期望 AuthError，实际 ${String(e)}`)
  }
  throw new Error('期望抛错，但调用成功')
}

async function reset() {
  await storage.clearAll()
}

async function run() {
  await reset()

  // ---------- 1. 注册成功 ----------
  const s = await authService.register({ email: 'Alice@Example.com', password: 'secret123' })
  eq(s.email, 'alice@example.com', '邮箱归一化小写')
  eq(s.is_guest, false, '注册会话 is_guest=false')
  eq(await authService.isLoggedIn(), true, '注册后 isLoggedIn=true')
  eq(await getCurrentOwner(), stableUserId('alice@example.com'), 'owner = 稳定 user_id')

  const acctRow = await storage.table('sync_meta').get('account:alice@example.com')
  ok(!!acctRow, '账号凭证写在 sync_meta（零 schema 变更）')
  const acct = acctRow!.value as {
    user_id: string
    email: string
    password_hash: string
    password_salt: string
  }
  eq(acct.user_id, stableUserId('alice@example.com'), '凭证 user_id 一致')
  eq(acct.email, 'alice@example.com', '凭证邮箱归一化')
  ok(acct.password_hash.length === 64, '密码摘要为 64 位 hex（SHA-256）')
  ok(acct.password_salt.length === 32, '随机盐为 32 位 hex（16 字节）')
  ok(!JSON.stringify(acct).includes('secret123'), '密码明文未落库')
  ok(acct.password_hash !== 'secret123', '摘要不等于明文')

  // ---------- 2. 邮箱唯一 ----------
  let r = await capturesCode(() =>
    authService.register({ email: 'alice@example.com', password: 'other' }),
  )
  eq(r.code, 'EMAIL_ALREADY_REGISTERED', '重复注册错误码')
  eq(r.message, '该邮箱已注册，请直接登录', '重复注册提示文案')
  r = await capturesCode(() =>
    authService.register({ email: '  ALICE@example.com  ', password: 'other' }),
  )
  eq(r.code, 'EMAIL_ALREADY_REGISTERED', '大小写/空格差异仍视为同邮箱')
  const acctCount = (await storage.table('sync_meta').toArray()).filter((x) =>
    x.key.startsWith('account:'),
  ).length
  eq(acctCount, 1, '重复注册未产生第二条凭证')

  // ---------- 3. 不同邮箱各自注册 ----------
  const bob = await authService.register({ email: 'bob@example.com', password: 'pw' })
  ok(bob.user_id !== s.user_id, '不同邮箱 owner 不同')
  eq(await getCurrentOwner(), stableUserId('bob@example.com'), '当前 owner 切到 bob')

  // ---------- 4. 密码一致 / 不一致 ----------
  await authService.logout()
  r = await capturesCode(() =>
    authService.login({ email: 'alice@example.com', password: 'wrong' }),
  )
  eq(r.code, 'PASSWORD_MISMATCH', '密码不一致错误码')
  eq(r.message, '密码错误，请重新输入', '密码不一致提示文案')
  eq(await authService.getCurrentSession(), null, '失败登录不写会话')

  const again = await authService.login({ email: 'ALICE@example.com', password: 'secret123' })
  eq(again.user_id, s.user_id, '正确密码登录成功且 user_id 不变')
  eq(await authService.isLoggedIn(), true, '正确密码登录后 isLoggedIn=true')
  eq(await getCurrentOwner(), stableUserId('alice@example.com'), '重登 owner 不变')

  // ---------- 5. 未注册邮箱 ----------
  r = await capturesCode(() =>
    authService.login({ email: 'nobody@example.com', password: 'x' }),
  )
  eq(r.code, 'EMAIL_NOT_REGISTERED', '未注册邮箱错误码')
  eq(r.message, '该邮箱尚未注册，请先注册', '未注册邮箱提示文案')

  // ---------- 6. 格式 / 空值 ----------
  r = await capturesCode(() => authService.login({ email: '', password: 'x' }))
  eq(r.code, 'EMAIL_REQUIRED', '空邮箱错误码')
  eq(r.message, '请输入邮箱', '空邮箱提示')
  r = await capturesCode(() => authService.login({ email: 'not-an-email', password: 'x' }))
  eq(r.code, 'EMAIL_INVALID', '邮箱格式错误码')
  eq(r.message, '邮箱格式不正确，请检查', '邮箱格式提示')
  r = await capturesCode(() => authService.login({ email: 'a@b.com', password: '' }))
  eq(r.code, 'PASSWORD_REQUIRED', '空密码错误码')
  eq(r.message, '请输入密码', '空密码提示')

  // ---------- 7. 退出后凭证仍在 ----------
  await authService.logout()
  eq(await authService.getCurrentSession(), null, '退出后会话清空')
  ok(!!(await storage.table('sync_meta').get('account:alice@example.com')), '退出后账号凭证保留')
  const relog = await authService.login({ email: 'alice@example.com', password: 'secret123' })
  eq(relog.email, 'alice@example.com', '退出后可用原密码重登')

  // ---------- 8. 游客不受影响 ----------
  await authService.loginGuest()
  eq(await getCurrentOwner(), 'guest', '游客登录 owner=guest')
  eq(await authService.isLoggedIn(), false, '游客不算已登录账号')
  ok(!!(await storage.table('sync_meta').get('account:alice@example.com')), '游客登录不清账号凭证')
  r = await capturesCode(() =>
    authService.login({ email: 'alice@example.com', password: 'bad' }),
  )
  eq(r.code, 'PASSWORD_MISMATCH', '游客态下账号密码校验仍生效')

  // ---------- 9. 零 schema：sync_meta 其它键未受影响 ----------
  await storage.table('sync_meta').put({ key: 'last_sync_at', value: 123 })
  eq((await storage.table('sync_meta').get('last_sync_at'))?.value, 123, 'sync_meta 其它键可共存')

  await reset()
  console.log(`\n🎉 账号凭证（唯一校验 / 密码一致 / 错误提示）测试全部通过：${checks} 项断言`)
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
