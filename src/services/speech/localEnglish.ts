let audio: AudioContext | undefined
let worker: Worker | undefined
let releaseTimer: ReturnType<typeof setTimeout> | undefined

function contextType() {
  return window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
}

export function canUseLocalEnglish() {
  return typeof window !== 'undefined' && (typeof contextType() === 'function' || typeof window.Audio === 'function')
    && typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined'
}

// Unlock during the original tap. The browser may refuse resume after asynchronous loading.
export function prepareEnglishAudio() {
  if (!canUseLocalEnglish()) return
  try {
    const Ctor = contextType()
    if (!Ctor) return new Audio()
    if (!audio || audio.state === 'closed') audio = new Ctor()
    if (audio.state !== 'running') void audio.resume().catch(() => {})
    return audio
  } catch { return }
}

export function playEnglish(ctx: AudioContext | HTMLAudioElement, text: string, rate: number, signal: AbortSignal,
  onStart?: () => void): Promise<boolean> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(false)
    let source: AudioBufferSourceNode | undefined
    let url: string | undefined
    let finished = false
    let loaded = false
    let wav: Blob | undefined
    clearTimeout(releaseTimer)
    const finish = (ok: boolean) => {
      if (finished) return
      finished = true
      signal.removeEventListener('abort', cancel)
      clearTimeout(timer)
      if (source) {
        source.onended = null
        try { source.stop() } catch { /* already stopped */ }
        source.disconnect()
      }
      if (url && 'play' in ctx) {
        ctx.onended = ctx.onerror = ctx.onplaying = null
        ctx.pause()
        ctx.removeAttribute('src')
        URL.revokeObjectURL(url)
      }
      if (worker) {
        worker.onmessage = worker.onerror = null
        if (!loaded) { worker.terminate(); worker = undefined }
        else releaseTimer = setTimeout(() => { worker?.terminate(); worker = undefined }, 60000)
      }
      if (!ok && wav && !signal.aborted) {
        window.dispatchEvent(new CustomEvent('reader-audio-unavailable', { detail: wav }))
      }
      resolve(ok)
    }
    const cancel = () => finish(false)
    let timer = setTimeout(cancel, 120000)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      worker ??= new Worker(new URL('./english.worker.ts', import.meta.url), { type: 'module' })
      worker.onerror = cancel
      worker.onmessage = async ({ data }) => {
        if (finished || !(data instanceof ArrayBuffer)) return finish(false)
        loaded = true
        wav = new Blob([data], {type:'audio/wav'})
        try {
          if ('play' in ctx) {
            url = URL.createObjectURL(wav)
            ctx.src = url
            ctx.playbackRate = Math.min(2, Math.max(.6, rate))
            ctx.onplaying = () => {
              clearTimeout(timer)
              timer = setTimeout(cancel, 3000 + (ctx.duration || 60) * 1000 / ctx.playbackRate)
              onStart?.()
            }
            ctx.onended = () => finish(true)
            ctx.onerror = cancel
            await ctx.play()
            return
          }
          const buffer = await ctx.decodeAudioData(data)
          if (finished) return
          if (ctx.state !== 'running') return finish(false)
          source = ctx.createBufferSource()
          source.buffer = buffer
          source.playbackRate.value = Math.min(2, Math.max(.6, rate))
          source.connect(ctx.destination)
          source.onended = () => finish(true)
          clearTimeout(timer)
          timer = setTimeout(cancel, 3000 + buffer.duration * 1000 / source.playbackRate.value)
          source.start()
          onStart?.()
        } catch { finish(false) }
      }
      worker.postMessage({ text })
    } catch { finish(false) }
  })
}
