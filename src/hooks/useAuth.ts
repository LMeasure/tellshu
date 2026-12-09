import { useCallback, useEffect, useState } from 'react'
import { authService } from '@/services/auth'
import type { AuthSession, Credentials, IdentityKind } from '@/services/auth/types'
import { authFlow } from '@/domain/authFlow'
import { getCurrentOwner } from '@/domain/owner'
import { useAppStore } from '@/store/useAppStore'

/**
 * 账号状态钩子：包裹本地桩 authService（会话存 Dexie，不进 localStorage）。
 * 每个用到账号态的组件各自在挂载时读取一次会话；login / loginGuest / logout 会即时更新本地状态。
 * owner 是当前数据归属：游客 → 'guest'，注册账号 → session.user_id。
 */
export function useAuth() {
  const [session, setSession] = useState<AuthSession | null>(null)
  const [owner, setOwner] = useState('guest')
  const [ready, setReady] = useState(false)

  useEffect(() => {
    let alive = true
    Promise.all([authService.getCurrentSession(), getCurrentOwner()])
      .then(([s, o]) => {
        if (alive) {
          setSession(s)
          setOwner(o)
          setReady(true)
        }
      })
      .catch(() => alive && setReady(true))
    return () => {
      alive = false
    }
  }, [])

  const setGuest = useAppStore((s) => s.setGuest)

  const sync = useCallback(async () => {
    const [s, o] = await Promise.all([authService.getCurrentSession(), getCurrentOwner()])
    setSession(s)
    setOwner(o)
    // 与 zustand 的展示标志保持一致（isGuest 无其它读取方，这里只做同步不引入新语义）
    setGuest(!s || !!s.is_guest)
    return s
  }, [setGuest])

  const login = useCallback(
    async (creds: Credentials) => {
      const s = await authService.login(creds)
      await sync()
      return s
    },
    [sync],
  )

  /** 注册走验证码链路（authFlow：先验码再建档），不提供无验证码的注册入口 */
  const register = useCallback(
    async (creds: Credentials & { code: string }) => {
      const s = await authFlow.registerWithCode(creds)
      await sync()
      return s
    },
    [sync],
  )

  const loginGuest = useCallback(async () => {
    const s = await authService.loginGuest()
    await sync()
    return s
  }, [sync])

  const logout = useCallback(async () => {
    await authService.logout()
    await sync()
  }, [sync])

  /** 未登录或游客会话都不算「已登录账号」 */
  const isLoggedIn = !!session && !session.is_guest
  const kind: IdentityKind = isLoggedIn ? 'account' : 'guest'

  return { session, owner, kind, isLoggedIn, ready, login, register, loginGuest, logout }
}
