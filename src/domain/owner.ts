/**
 * 账号归属（owner）统一口径
 * ------------------------------------------------------------------
 * 目标：让「游客」与「注册账号」的数据各写各的、互不相串，**零 schema 变更**
 * （Dexie 仍 v14、stores() 未动、无新增 version）。
 *
 * 约定：
 *  - 游客 / 无会话 → owner = 'guest'（存量数据全部落在这里，天然兼容）。
 *  - 注册账号 → owner = session.user_id（由邮箱确定性派生，重登同一账号）。
 *  - `vocab.word_id` 与 `readingTime.date` 这两个主键不含 owner：
 *    非游客写入时用 `${owner}::${rawKey}` 复合键；游客保持原键。
 *  - 其余表主键是 UUID，天然不冲突，只需写入/读取时带 owner 并过滤。
 *
 * 本文件只依赖 services/storage（与 learning.ts 等既有 domain 文件一致），
 * 不碰页面、不碰 Dexie、不碰 localStorage。
 */

import { storage } from '@/services/storage'
import type { SessionRow } from './types'

/** 游客归属值，与 v8~v13 迁移回填值一致 */
export const GUEST_OWNER = 'guest'

/** 复合键分隔符；rawKey 常用 ':'（如 `cet4:apple`），用 '::' 避免歧义 */
const SEP = '::'

/** 空 / 缺失 owner 一律按游客处理（存量行兼容） */
export function normalizeOwner(owner?: string | null): string {
  return owner && owner.trim() ? owner : GUEST_OWNER
}

/**
 * 当前归属：从 session 表读，无会话 / 游客会话 → 'guest'。
 * 读的是 Dexie 会话表，不读 localStorage（令牌合规红线）。
 */
export async function getCurrentOwner(): Promise<string> {
  const rows = await storage.table('session').toArray()
  const s = rows[0] as (SessionRow & { is_guest?: boolean }) | undefined
  return s && !s.is_guest && s.user_id ? s.user_id : GUEST_OWNER
}

/** 原始键 → 存储键。游客原样返回（存量数据不变）。 */
export function scopeKey(owner: string, rawKey: string): string {
  const o = normalizeOwner(owner)
  return o === GUEST_OWNER ? rawKey : `${o}${SEP}${rawKey}`
}

/**
 * 幂等版本：已经是该 owner 前缀的键原样返回。
 * 用于 `recordQuiz(entry.word_id)` 这类「入参可能已是存储键」的调用点，
 * 避免 `u_x::u_x::apple` 二次套前缀。
 */
export function scopeKeyOnce(owner: string, key: string): string {
  const o = normalizeOwner(owner)
  if (o === GUEST_OWNER) return key
  const prefix = `${o}${SEP}`
  return key.startsWith(prefix) ? key : scopeKey(o, key)
}

/** 存储键 → 原始键（仅用于把复合键还原成展示/比较口径） */
export function unscopeKey(owner: string, key: string): string {
  const o = normalizeOwner(owner)
  if (o === GUEST_OWNER) return key
  const prefix = `${o}${SEP}`
  return key.startsWith(prefix) ? key.slice(prefix.length) : key
}

/** 行是否属于当前 owner；缺 owner 的存量行归游客 */
export function rowOwnedBy<T extends { owner?: string }>(row: T, owner: string): boolean {
  return normalizeOwner(row.owner) === normalizeOwner(owner)
}

/**
 * 是否对当前 owner 启用「单条读 / 覆盖写」的归属边界。
 *
 * · 注册账号（owner !== 'guest'）：启用 —— 账号之间不得互相读 / 改 / 删对方的行。
 * · 游客态：不启用 —— 沿用 PR #20 口径：单条读与覆盖写照常生效，但**绝不改写已有行的
 *   owner**（覆盖保留原值，新行才写当前 owner）。
 *
 * 列表读与统计（rowsOwnedBy）不受此开关影响，任何 owner 都必须过滤，
 * 否则游客会看到账号数据的聚合结果。
 */
export function ownerBoundaryEnabled(owner: string): boolean {
  return normalizeOwner(owner) !== GUEST_OWNER
}

/** 按 owner 过滤行集合（读路径统一入口） */
export function rowsOwnedBy<T extends { owner?: string }>(rows: T[], owner: string): T[] {
  const o = normalizeOwner(owner)
  return rows.filter((r) => normalizeOwner(r.owner) === o)
}

/**
 * 邮箱 → 稳定 user_id（本地桩阶段）。
 * 同一邮箱重复登录必须落到同一 owner，否则「账号数据隔离」无从谈起。
 * 双 32 位 FNV 变体拼 16 位十六进制，纯函数、无依赖、不泄露邮箱明文。
 */
export function stableUserId(email: string): string {
  const norm = email.trim().toLowerCase()
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < norm.length; i += 1) {
    const c = norm.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0
  }
  return `u_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}
