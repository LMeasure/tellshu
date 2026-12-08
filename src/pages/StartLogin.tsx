import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowRight,
  KeyRound,
  Leaf,
  Loader2,
  LogIn,
  Mail,
  UserPlus,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store/useAppStore'
import { authService } from '@/services/auth'
import {
  authFlow,
  RESEND_COOLDOWN_SEC,
  VerificationError,
} from '@/domain/authFlow'

type Mode = 'login' | 'register' | 'reset'

/**
 * 启动 / 登录（前置门）。
 * - 登录：邮箱必须已注册，且密码与首次注册一致；错误给出具体提示。
 * - 注册：邮箱唯一 + 邮箱验证码（真实发信验证；未接入邮件服务如实提示）。
 * - 忘记密码：邮箱验证码重置密码，user_id 不变、数据归属不变，重置后自动登录。
 * - 游客：写 is_guest 会话进入，数据与账号隔离。
 * 本地桩阶段凭证只存本机 Dexie；云端接入（Supabase）后由服务端校验。
 */
export function StartLogin() {
  const navigate = useNavigate()
  const setGuest = useAppStore((s) => s.setGuest)

  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [loading, setLoading] = useState(false)
  const [guestLoading, setGuestLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const [sentHint, setSentHint] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // 发码冷却倒计时（秒）；到 0 恢复可点
  useEffect(() => {
    if (cooldown <= 0) return
    const timer = globalThis.setTimeout(() => setCooldown((c) => c - 1), 1000)
    return () => globalThis.clearTimeout(timer)
  }, [cooldown])

  function switchMode(next: Mode) {
    setMode(next)
    setErr(null)
    setSentHint(null)
    setCode('')
  }

  const needCode = mode === 'register' || mode === 'reset'

  async function handleSendCode() {
    setErr(null)
    setSentHint(null)
    setSending(true)
    try {
      const purpose = mode === 'reset' ? 'reset' : 'register'
      const r = await authFlow.sendVerificationCode(email, purpose)
      const min = Math.max(1, Math.round(r.expires_in_sec / 60))
      setSentHint(`验证码已发送至邮箱（${min} 分钟内有效）`)
      setCooldown(RESEND_COOLDOWN_SEC)
    } catch (e) {
      if (e instanceof VerificationError && e.retryAfterSec) {
        setCooldown(e.retryAfterSec)
      }
      setErr(e instanceof Error ? e.message : '发送验证码失败，请重试')
    } finally {
      setSending(false)
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setErr(null)
    setLoading(true)
    try {
      const emailNorm = email.trim().toLowerCase()
      if (mode === 'register') {
        await authFlow.registerWithCode({ email: emailNorm, password, code })
      } else if (mode === 'reset') {
        await authFlow.resetPasswordWithCode({ email: emailNorm, password, code })
      } else {
        await authService.login({ email: emailNorm, password })
      }
      setGuest(false)
      navigate('/profile')
    } catch (e) {
      // AuthError / VerificationError 的 message 均是可直接展示的人话提示；其余兜底不暴露堆栈
      setErr(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      setLoading(false)
    }
  }

  async function handleGuest() {
    setErr(null)
    setGuestLoading(true)
    try {
      await authService.loginGuest()
      setGuest(true)
      navigate('/diagnosis')
    } catch (e) {
      setErr(e instanceof Error ? e.message : '游客进入失败，请重试')
    } finally {
      setGuestLoading(false)
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-between bg-gradient-to-b from-primary/15 to-background px-6 py-12">
      <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
        <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-primary text-primary-foreground shadow-soft">
          <Leaf className="h-10 w-10" />
        </div>
        <h1 className="text-3xl font-bold text-foreground">述树</h1>
        <p className="max-w-xs text-sm leading-relaxed text-muted-foreground">
          中文母语者的零基础英语。点读、慢速、中文辅助，7 天敢开口，30 天能对话。
        </p>
      </div>

      <div className="w-full max-w-xs space-y-3">
        {/* 登录 / 注册 / 忘记密码 切换 */}
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
          {(
            [
              ['login', '登录'],
              ['register', '注册'],
              ['reset', '忘记密码'],
            ] as const
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              onClick={() => switchMode(m)}
              aria-label={`切换到${label}`}
              title={`切换到${label}`}
              className={`rounded-lg py-2 text-sm font-medium transition-colors ${
                mode === m
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* 账号表单 */}
        <form onSubmit={handleSubmit} className="space-y-2">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="邮箱"
            autoComplete="email"
            aria-label="邮箱"
            className="w-full rounded-xl border border-border bg-card px-4 py-3 text-base outline-none placeholder:text-muted-foreground focus:border-primary"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={mode === 'reset' ? '新密码' : '密码'}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            aria-label={mode === 'reset' ? '新密码' : '密码'}
            className="w-full rounded-xl border border-border bg-card px-4 py-3 text-base outline-none placeholder:text-muted-foreground focus:border-primary"
          />
          {needCode && (
            <div className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                placeholder="6 位验证码"
                autoComplete="one-time-code"
                aria-label="验证码"
                className="w-full rounded-xl border border-border bg-card px-4 py-3 text-base outline-none placeholder:text-muted-foreground focus:border-primary"
              />
              <Button
                type="button"
                variant="outline"
                className="shrink-0 whitespace-nowrap"
                disabled={sending || cooldown > 0 || loading}
                onClick={() => void handleSendCode()}
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Mail className="h-4 w-4" />
                )}
                {cooldown > 0 ? `${cooldown}s` : '发验证码'}
              </Button>
            </div>
          )}
          {sentHint && (
            <p className="px-1 text-xs text-muted-foreground">{sentHint}</p>
          )}
          {err && (
            <p role="alert" className="px-1 text-xs text-destructive">
              {err}
            </p>
          )}
          <Button type="submit" size="lg" className="w-full" disabled={loading || guestLoading}>
            {loading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : mode === 'register' ? (
              <UserPlus className="h-5 w-5" />
            ) : mode === 'reset' ? (
              <KeyRound className="h-5 w-5" />
            ) : (
              <LogIn className="h-5 w-5" />
            )}
            {mode === 'register' ? '注册并登录' : mode === 'reset' ? '重置密码并登录' : '登录'}
          </Button>
        </form>
        <p className="px-1 text-center text-xs text-muted-foreground">
          {mode === 'register'
            ? '注册需邮箱验证码验证；同一邮箱只能注册一次，密码以摘要形式存本机。'
            : mode === 'reset'
              ? '通过邮箱验证码重置密码；重置后原密码失效，学习数据保持不变。'
              : '请使用注册时的邮箱与密码；同邮箱不同密码无法登录。'}
        </p>

        <div className="flex items-center gap-3 px-1 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          或
          <span className="h-px flex-1 bg-border" />
        </div>

        {/* 游客直接进入 */}
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          disabled={guestLoading || loading}
          onClick={() => void handleGuest()}
        >
          {guestLoading ? (
            <Loader2 className="h-5 w-5 animate-spin" />
          ) : (
            <ArrowRight className="h-5 w-5" />
          )}
          以游客身份开始
        </Button>
        <p className="mt-1 text-center text-xs text-muted-foreground">
          游客数据仅存本机，与账号数据各自独立；登录后可跨设备同步（Phase 2）
        </p>
      </div>
    </div>
  )
}
