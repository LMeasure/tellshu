import { useCallback, useEffect, useRef, useState } from 'react'
import {
  listen,
  cancelSpeech,
  isRecognitionSupported,
  pronunciationScore,
} from '@/lib/speech'
import { recordingService, isRecordingSupported, type RecordingSession, type Recording } from '@/services/recording'
import { formatSeconds } from '@/lib/followScore'
import { audioBus, type AudioHolder } from '@/lib/audioBus'
import { useAppStore } from '@/store/useAppStore'

/**
 * 跟读录音（单词级 / 例句级共用一套逻辑）
 * ------------------------------------------------------------------
 * 两条路互斥，绝不并行（抢同一个麦克风会互相掐死）：
 *   1. 浏览器支持语音识别 → 直接比对识别文本，出**真实分**；
 *   2. 不支持 → 用 MediaRecorder 录真实音频，只回听，不用时长推测发音质量。
 *
 * 录音停止后会**自动回放用户语音**，让用户听到自己读的效果（2026-12-08 新增）。
 * 卸载时必定 dispose，否则标签页上的「正在录音」红点不会消失。
 * 状态不进 store：跟读是瞬时交互，不跨页保留。
 */

export type FollowPhase = 'idle' | 'starting' | 'stopping' | 'recognizing' | 'recording' | 'replaying'

let activeMic: symbol | null = null

export function useFollowMic(onScore: (score: number, real: boolean) => void, targetKey = '') {
  const owner = useRef(Symbol())
  const recognitionFailed = useRef(false)
  const controller = useRef<AbortController | null>(null)
  /** 用 ref 存回调：父组件每次 render 传新函数也不会让 toggle 失效 */
  const [heardText, setHeardText] = useState('')
  const scoreRef = useRef(onScore)
  scoreRef.current = onScore

  const accent = useAppStore((s) => s.settings.accent)
  const [phase, setPhase] = useState<FollowPhase>('idle')
  const [hasRecording, setHasRecording] = useState(false)
  const [msg, setMsg] = useState('')
  const sessionRef = useRef<RecordingSession | null>(null)
  /** 上一次录音的产物（用于手动重听） */
  const lastRecordingRef = useRef<Recording | null>(null)

  useEffect(() => {
    setPhase('idle')
    setMsg('')
    lastRecordingRef.current = null
    setHasRecording(false)
    recognitionFailed.current = false
    setHeardText('')
    return () => {
      controller.current?.abort()
      if (activeMic === owner.current) activeMic = null
      sessionRef.current?.dispose()
      sessionRef.current = null
      cleanupReplay()
    }
  }, [targetKey])

  /** 上一次录音的回放控制器（用于手动重听 + 卸载清理） */
  const replayAudioRef = useRef<HTMLAudioElement | null>(null)
  const replayHolderRef = useRef<AudioHolder | null>(null)
  const replayUrlRef = useRef<string | null>(null)

  /** 播放用户录音（自动回放 + 手动重听共用） */
  const playRecording = useCallback((rec: Recording) => {
    // 清理上一条回放
    cleanupReplay()
    try {
      const url = URL.createObjectURL(rec.blob)
      replayUrlRef.current = url
      const audio = new Audio(url)
      replayAudioRef.current = audio
      const holder: AudioHolder = {
        role: 'media',
        suspend() {
          audio.pause()
        },
        resume() {
          void audio.play().catch(() => {})
        },
      }
      replayHolderRef.current = holder
      audioBus.claim(holder)
      setPhase('replaying')
      audio.onended = () => {
        if (replayAudioRef.current !== audio) return
        cleanupReplay()
        setPhase('idle')
        setMsg('回放完成')
      }
      audio.onerror = () => {
        if (replayAudioRef.current !== audio) return
        cleanupReplay()
        setPhase('idle')
        setMsg('录音回放失败（浏览器不支持该音频格式）')
      }
      void audio.play().catch(() => {
        if (replayAudioRef.current !== audio) return
        cleanupReplay()
        setPhase('idle')
        setMsg('录音回放失败，可能浏览器限制了自动播放')
      })
    } catch {
      cleanupReplay()
      setPhase('idle')
      setMsg('录音回放失败')
    }
  }, [])

  /** 清理回放资源（URL 回收 + audioBus 释放） */
  function cleanupReplay() {
    if (replayAudioRef.current) {
      try {
        replayAudioRef.current.onended = replayAudioRef.current.onerror = null
        replayAudioRef.current.pause()
      } catch {
        /* 已停止 */
      }
      replayAudioRef.current = null
    }
    if (replayHolderRef.current) {
      audioBus.release(replayHolderRef.current)
      replayHolderRef.current = null
    }
    if (replayUrlRef.current) {
      URL.revokeObjectURL(replayUrlRef.current)
      replayUrlRef.current = null
    }
  }

  /** 手动重听上一次录音 */
  const replayLastRecording = useCallback(() => {
    if (phase === 'idle' && !activeMic && lastRecordingRef.current) {
      playRecording(lastRecordingRef.current)
    }
  }, [phase, playRecording])

  /** 无识别时只回放真实录音。 */
  const stopRecording = useCallback(async () => {
    const s = sessionRef.current
    if (!s) {
      setPhase('idle')
      return
    }
    try {
      setPhase('stopping')
      const rec = await s.stop()
      if (sessionRef.current !== s) return
      setPhase('idle')
      setMsg(rec.blob?.size ? '录了 ' + formatSeconds(rec.durationMs) + '，正在回放你的录音…' : '未录到声音，请重试')
      if (rec.blob && rec.blob.size > 0) {
        lastRecordingRef.current = rec
        setHasRecording(true)
        playRecording(rec)
      }
    } catch {
      if (sessionRef.current !== s) return
      setPhase('idle')
      setMsg('录音没能保存，再试一次')
    } finally {
      if (sessionRef.current === s) {
        s.dispose()
        sessionRef.current = null
        if (activeMic === owner.current) activeMic = null
      }
    }
  }, [playRecording])

  /** 点一下开始 / 再点一下结束 */
  const toggle = useCallback(
    async (target: string, recordOnly = false) => {
      const text = (target ?? '').trim()
      if (!text) return
      // 回放中点一下 → 停止回放（不开始新录音，避免抢麦）
      if (phase === 'replaying') {
        cleanupReplay()
        setPhase('idle')
        setMsg('')
        return
      }
      if (phase === 'starting' || phase === 'stopping') return
      if (phase === 'recognizing') {
        controller.current?.abort()
        if (activeMic === owner.current) activeMic = null
        setPhase('idle')
        return
      }
      if (phase === 'recording') {
        await stopRecording()
        return
      }
      setMsg('')
      if (activeMic) {
        setMsg('请先结束当前跟读')
        return
      }
      setHeardText('')
      activeMic = owner.current
      cancelSpeech()
      const task = new AbortController()
      controller.current = task
      // 路线一：能识别就走真实比对（不碰 MediaRecorder）
      if (isRecognitionSupported() && !recordOnly && !recognitionFailed.current) {
        setPhase('recognizing')
        try {
          const heard = await listen({ lang: accent, signal: task.signal })
          if (task.signal.aborted) return
          if (!heard.trim()) {
            setMsg('没听清，再读一次')
            return
          }
          setHeardText(heard)
          scoreRef.current(pronunciationScore(text, heard), true)
        } catch {
          if (task.signal.aborted) return
          recognitionFailed.current = true
          setMsg(isRecordingSupported() ? '识别不可用，再点一次可录音回听' : '当前设备无法识别或录音')
        } finally {
          if (!task.signal.aborted) {
            activeMic = null
            setPhase('idle')
          }
        }
        return
      }
      // 用户主动录音或无法识别时，仅保存真实音频供回听。
      if (!isRecordingSupported()) {
        activeMic = null
        // 检测夸克/UC 浏览器，给出针对性提示（不是 HTTPS 问题而是浏览器内核限制）
        const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
        const isUC = /Android/i.test(ua) && /Quark|UCBrowser|UCWEB|AliApp/i.test(ua)
        setMsg(
          isUC
            ? '夸克/UC 浏览器不支持录音，请用 Chrome / Edge / Safari 打开本页'
            : '当前环境不支持录音（需要 https 或 localhost）',
        )
        return
      }
      setPhase('starting')
      const session = recordingService.createSession()
      sessionRef.current = session
      try {
        await session.start()
        if (task.signal.aborted) { session.dispose(); return }
        sessionRef.current = session
        setPhase('recording')
      } catch (err) {
        session.dispose()
        if (task.signal.aborted) return
        activeMic = null
        sessionRef.current = null
        setPhase('idle')
        setMsg(err instanceof Error && err.name === 'NotAllowedError' ? '请允许麦克风权限后再试' : '无法启动录音，请检查麦克风和浏览器权限')
      }
    },
    [accent, phase, stopRecording],
  )

  return { phase, msg, heardText, toggle, hasRecording, canScore: isRecognitionSupported() && !recognitionFailed.current, clearMsg: () => setMsg(''), replayLastRecording }
}
