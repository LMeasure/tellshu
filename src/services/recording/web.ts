/**
 * 录音服务 · Web 实现（MediaRecorder）
 * ------------------------------------------------------------------
 * ⚠️ 全项目**唯一**允许直接引用 `MediaRecorder` / `getUserMedia` 的文件。
 *
 * 编码格式按浏览器能力择优，而不是写死一个：
 *   Chrome/Edge/Firefox → audio/webm;codecs=opus（体积最小）
 *   Safari(iOS/macOS)   → audio/mp4（Safari 不支持 webm，写死会导致录不出文件）
 *
 * 夸克/UC 浏览器兼容（2026-12-08）：
 *   安卓夸克/UC 基于 UC 内核，会**伪造** WebRTC 特性（MediaRecorder / getUserMedia
 *   都存在但调用后静默失败或不回调），导致 `isSupported()` 误判为 true。
 *   这里在 UA 层面提前拦截，避免用户点了麦克风后卡住。
 */

import type { Recording, RecordingService, RecordingSession } from './types'

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
]

function pickMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  const supported = (MediaRecorder as unknown as { isTypeSupported?: (m: string) => boolean })
    .isTypeSupported
  if (typeof supported !== 'function') return undefined
  for (const m of MIME_CANDIDATES) {
    try {
      if (supported.call(MediaRecorder, m)) return m
    } catch {
      /* 个别实现会对某些 mime 抛错，跳过 */
    }
  }
  return undefined
}

/** 是否处于安全上下文 —— getUserMedia 在 http 非 localhost 下直接不可用 */
function isSecureContext(): boolean {
  if (typeof window === 'undefined') return false
  return window.isSecureContext === true
}

/**
 * 检测夸克 / UC 浏览器（UC 内核）。
 * 这些浏览器在安卓上会**伪造** WebRTC 特性：MediaRecorder 和 getUserMedia 都存在，
 * 但调用后静默失败或不回调。提前检测避免用户点了麦克风后卡住。
 * iOS 上夸克/UC 是 WKWebView 套壳，录音能力取决于系统 WebKit，不受此限制。
 */
function isUCKernelBrowser(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  // 安卓夸克：UA 含 "Quark" 且含 "Android"
  // UC 浏览器：UA 含 "UCBrowser" 或 "UCWEB"
  // 阿里系其它壳：含 "AliApp" 的安卓浏览器
  const isAndroid = /Android/i.test(ua)
  const isQuark = /Quark/i.test(ua)
  const isUC = /UCBrowser|UCWEB/i.test(ua)
  const isAliApp = /AliApp/i.test(ua)
  return isAndroid && (isQuark || isUC || isAliApp)
}

/** 夸克/UC 浏览器的专用提示 */
const UC_BROWSER_HINT = '夸克/UC 浏览器不支持录音，请用 Chrome / Edge / Safari 打开本页再试'

class WebRecordingSession implements RecordingSession {
  private rec: MediaRecorder | null = null
  private chunks: Blob[] = []
  private stream: MediaStream | null = null
  private startedAt = 0
  private mime = ''
  private cancelled = false

  get isRecording(): boolean {
    return this.rec?.state === 'recording'
  }

  async start(): Promise<void> {
    if (!isRecordingSupported()) {
      throw new Error(
        isUCKernelBrowser()
          ? UC_BROWSER_HINT
          : isSecureContext()
            ? '当前浏览器不支持录音'
            : '录音需要安全上下文（https 或 localhost），当前页面不满足',
      )
    }
    if (this.rec) throw new Error('录音已在进行中')

    // getUserMedia 超时保护：夸克/UC 内核的伪 getUserMedia 可能不回调，
    // 8 秒内无响应视为不支持（参考 recorder 库的同类做法）
    this.cancelled = false
    const stream = await getUserMediaWithTimeout({ audio: true }, 8000)
    if (this.cancelled) {
      stream.getTracks().forEach(track => track.stop())
      throw new Error('cancelled')
    }
    this.stream = stream
    this.chunks = []
    try {
      const mime = pickMime()
      let rec: MediaRecorder
      try {
        rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
      } catch {
        rec = new MediaRecorder(stream)
      }
      this.mime = rec.mimeType || ''
      rec.ondataavailable = (e: BlobEvent) => {
        if (this.rec === rec && e.data?.size) this.chunks.push(e.data)
      }
      this.rec = rec
      this.startedAt = Date.now()
      rec.start()
    } catch (err) {
      this.cleanup()
      throw err
    }
  }

  stop(): Promise<Recording> {
    return new Promise<Recording>((resolve, reject) => {
      const rec = this.rec
      if (!rec) {
        reject(new Error('尚未开始录音'))
        return
      }
      rec.onstop = () => {
        if (this.cancelled) {
          this.cleanup()
          reject(new Error('cancelled'))
          return
        }
        const durationMs = Date.now() - this.startedAt
        const type = this.chunks[0]?.type || rec.mimeType || this.mime || 'audio/webm'
        const blob = new Blob(this.chunks, { type })
        this.cleanup()
        resolve({ blob, durationMs, mediaType: type })
      }
      rec.onerror = () => {
        this.cleanup()
        reject(new Error('录音失败'))
      }
      try {
        rec.stop()
      } catch (err) {
        this.cleanup()
        reject(err instanceof Error ? err : new Error('录音停止失败'))
      }
    })
  }

  cancel(): void {
    this.cancelled = true
    try {
      this.rec?.stop()
    } catch {
      /* 已经停了 */
    }
    this.cleanup()
  }

  dispose(): void {
    this.cancel()
  }

  private cleanup(): void {
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    this.rec = null
    this.chunks = []
  }
}

/**
 * getUserMedia 带超时保护。
 * 夸克/UC 内核的伪 getUserMedia 可能永远不回调（不 resolve 也不 reject），
 * 超时后主动抛错，避免界面永久卡在「正在录音」状态。
 */
function getUserMediaWithTimeout(
  constraints: MediaStreamConstraints,
  timeoutMs: number,
): Promise<MediaStream> {
  return new Promise<MediaStream>((resolve, reject) => {
    let settled = false
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      reject(new Error(UC_BROWSER_HINT))
    }, timeoutMs)

    navigator.mediaDevices
      .getUserMedia(constraints)
      .then((stream) => {
        if (settled) {
          // 超时后才回调：主动释放拿到的流，避免资源泄漏
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        settled = true
        window.clearTimeout(timer)
        resolve(stream)
      })
      .catch((err) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        reject(err)
      })
  })
}

function isRecordingSupported(): boolean {
  // 夸克/UC 内核提前拦截：它们伪造 WebRTC 特性但实际不工作
  if (isUCKernelBrowser()) return false
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    isSecureContext()
  )
}

export const webRecordingService: RecordingService = {
  driver: 'web',
  isSupported: isRecordingSupported,
  createSession(): RecordingSession {
    return new WebRecordingSession()
  },
}
