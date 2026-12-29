/** 账号会话（令牌只存 Dexie `session` 表，不进 localStorage） */
export interface AuthSession {
  user_id: string
  email: string
  /** true = 游客会话（owner 仍为 'guest'，不参与账号隔离）；缺省/false = 注册账号 */
  is_guest?: boolean
  access_token: string
  refresh_token: string
  expires_at: number
  updated_at: number
}

export interface Credentials {
  email: string
  password: string
}

/** 身份种类：游客会话 owner='guest'；注册账号 owner=user_id */
export type IdentityKind = 'guest' | 'account'

export interface AuthResult {
  session: AuthSession
}

/**
 * 账号凭证（存 sync_meta 表，key = `account:<小写邮箱>`；零 schema 变更）。
 * 只存密码摘要与盐，绝不存明文；本地桩不上传服务端。
 */
export interface AccountRecord {
  /** = stableUserId(email)，与 session.user_id / owner 一致 */
  user_id: string
  email: string
  /** salt + 密码的 SHA-256 十六进制摘要 */
  password_hash: string
  /** 每账号随机盐（hex） */
  password_salt: string
  created_at: number
  updated_at: number
}

/** 账号错误码：UI 据此给出可读文案，不直接暴露内部细节 */
export type AuthErrorCode =
  | 'EMAIL_REQUIRED'
  | 'EMAIL_INVALID'
  | 'PASSWORD_REQUIRED'
  | 'EMAIL_ALREADY_REGISTERED'
  | 'EMAIL_NOT_REGISTERED'
  | 'PASSWORD_MISMATCH'

/** 带错误码的账号异常；message 是可直接展示的人话提示 */
export class AuthError extends Error {
  constructor(
    readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AuthError'
  }
}
