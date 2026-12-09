import { storage } from '../storage'
import { uuid } from '@/lib/uuid'
import { GUEST_OWNER, stableUserId } from '@/domain/owner'
import {
  AuthError,
  type AccountRecord,
  type AuthSession,
  type Credentials,
} from './types'

/**
 * 本地桩账号服务（Phase D + 游客登录 + 邮箱唯一 / 密码一致校验）。
 * ------------------------------------------------------------------
 * - 会话只写 Dexie `session` 表，令牌不进 localStorage（合规红线）。
 * - 账号凭证写 `sync_meta` 表（key=`account:<小写邮箱>`，value=AccountRecord），
 *   **零 schema 变更**（Dexie 仍 v14、stores() 未动）。
 * - 密码只存「salt + 密码」的 SHA-256 摘要，绝不存明文、绝不写日志。
 * - 唯一校验：注册时邮箱已存在 → EMAIL_ALREADY_REGISTERED。
 * - 密码一致：登录时摘要不符 → PASSWORD_MISMATCH；邮箱不存在 → EMAIL_NOT_REGISTERED。
 * - 本阶段是本地桩，摘要运算在前端完成，**不等同服务端密码安全**；
 *   云端接入（Supabase）后由服务端做注册 / 校验 / 重置，前端不再持有凭证。
 */

const ACCOUNT_KEY_PREFIX = 'account:'

function accountKey(email: string): string {
  return `${ACCOUNT_KEY_PREFIX}${email.trim().toLowerCase()}`
}

/** 归一化邮箱（小写去首尾空格）；同时供 authFlow 预检复用 */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

/** 仅做基本格式校验（本地桩不接服务端邮箱验证） */
export function isEmailLike(v: string): boolean {
  // 一个 @、@ 前后非空、含点且点不在首尾；不做过度严格的 RFC 校验
  const at = v.indexOf('@')
  return at > 0 && at < v.length - 1 && v.includes('.', at + 1) && !v.endsWith('.')
}

/** 生成随机盐（hex），优先 crypto.getRandomValues，降级到 Math.random（本地桩） */
function randomSalt(): string {
  const c = globalThis.crypto
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint8Array(16)
    c.getRandomValues(buf)
    return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('')
  }
  return Array.from(
    { length: 16 },
    () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0'),
  ).join('')
}

/** SHA-256(salt + password) → hex；Web Crypto 在现代浏览器与 Node 19+ 可用 */
async function digest(salt: string, password: string): Promise<string> {
  const c = globalThis.crypto
  if (!c || typeof c.subtle?.digest !== 'function') {
    throw new Error('当前环境不支持密码摘要运算（需要 Web Crypto）')
  }
  const data = new TextEncoder().encode(`${salt}:${password}`)
  const buf = await c.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

/** 读取账号凭证；不存在返回 null */
async function readAccount(email: string): Promise<AccountRecord | null> {
  const row = await storage.table('sync_meta').get(accountKey(email))
  return row ? (row.value as AccountRecord) : null
}

async function writeAccount(record: AccountRecord): Promise<void> {
  await storage.table('sync_meta').put({ key: accountKey(record.email), value: record })
}

/** 单一会话写入：先清旧会话，再落新会话 */
async function putOnlySession(session: AuthSession): Promise<AuthSession> {
  await storage.table('session').clear()
  await storage.table('session').put(session)
  return session
}

function makeSession(user_id: string, email: string, is_guest: boolean): AuthSession {
  const now = Date.now()
  return {
    user_id,
    email,
    is_guest,
    access_token: uuid(),
    refresh_token: uuid(),
    expires_at: now + 60 * 60_000,
    updated_at: now,
  }
}

function validateCredentials(creds: Credentials): string {
  const email = normalizeEmail(creds.email ?? '')
  if (!email) throw new AuthError('EMAIL_REQUIRED', '请输入邮箱')
  if (!isEmailLike(email)) throw new AuthError('EMAIL_INVALID', '邮箱格式不正确，请检查')
  if (!creds.password) throw new AuthError('PASSWORD_REQUIRED', '请输入密码')
  return email
}

export const authService = {
  /** 注册：邮箱唯一；同邮箱重复注册给出明确提示 */
  async register(creds: Credentials): Promise<AuthSession> {
    const email = validateCredentials(creds)
    const existing = await readAccount(email)
    if (existing) {
      throw new AuthError('EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录')
    }
    const salt = randomSalt()
    const now = Date.now()
    const record: AccountRecord = {
      user_id: stableUserId(email),
      email,
      password_salt: salt,
      password_hash: await digest(salt, creds.password),
      created_at: now,
      updated_at: now,
    }
    await writeAccount(record)
    return putOnlySession(makeSession(record.user_id, email, false))
  },

  /** 登录：邮箱必须已注册，且密码与首次注册一致 */
  async login(creds: Credentials): Promise<AuthSession> {
    const email = validateCredentials(creds)
    const record = await readAccount(email)
    if (!record) {
      throw new AuthError('EMAIL_NOT_REGISTERED', '该邮箱尚未注册，请先注册')
    }
    const hash = await digest(record.password_salt, creds.password)
    if (hash !== record.password_hash) {
      throw new AuthError('PASSWORD_MISMATCH', '密码错误，请重新输入')
    }
    return putOnlySession(makeSession(record.user_id, email, false))
  },

  /** 邮箱是否已注册（发码前预检，避免浪费验证码；不写库） */
  async hasAccount(email: string): Promise<boolean> {
    return (await readAccount(normalizeEmail(email))) !== null
  },

  /**
   * 重置密码（邮箱验证码通过后由 authFlow 调用）：换盐换摘要，
   * user_id 不变（stableUserId(email) 确定性），数据归属不变，并自动登录。
   */
  async resetPassword(creds: Credentials): Promise<AuthSession> {
    const email = validateCredentials(creds)
    const record = await readAccount(email)
    if (!record) {
      throw new AuthError('EMAIL_NOT_REGISTERED', '该邮箱尚未注册，请先注册')
    }
    const salt = randomSalt()
    const updated: AccountRecord = {
      ...record,
      password_salt: salt,
      password_hash: await digest(salt, creds.password),
      updated_at: Date.now(),
    }
    await writeAccount(updated)
    return putOnlySession(makeSession(updated.user_id, email, false))
  },

  /** 游客登录：写一条 is_guest 会话，owner 解析仍为 'guest'，与账号数据隔离 */
  loginGuest(): Promise<AuthSession> {
    return putOnlySession(makeSession(GUEST_OWNER, '', true))
  },

  async logout(): Promise<void> {
    // 只清会话，不清账号凭证（下次仍可用同邮箱 + 正确密码登录）
    await storage.table('session').clear()
  },

  async getCurrentSession(): Promise<AuthSession | null> {
    const rows = await storage.table('session').toArray()
    return rows.length > 0 ? (rows[0] as AuthSession) : null
  },

  async isLoggedIn(): Promise<boolean> {
    const s = await authService.getCurrentSession()
    return !!s && !s.is_guest
  },
}
