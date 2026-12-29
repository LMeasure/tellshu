import { WASI, File, OpenFile, PreopenDirectory, ConsoleStdout } from '@bjorn3/browser_wasi_shim'
import moduleUrl from '@echogarden/flite-wasi/flite.wasm?url'

// Only the engine is downloaded. All speech data and the WAV stay inside this worker.
let engine: Promise<WebAssembly.Module> | undefined
async function load() {
  const response = await fetch(moduleUrl)
  if (!response.ok) throw new Error('Speech engine unavailable')
  return WebAssembly.compile(await response.arrayBuffer())
}

self.onmessage = async ({ data }: MessageEvent<{ text: string }>) => {
  try {
    engine ??= load()
    const wasm = await engine
    const wav = new File([])
    const silent = () => ConsoleStdout.lineBuffered(() => {})
    const wasi = new WASI(['flite', '-t', data.text, '-o', 'speech.wav'], [], [
      new OpenFile(new File([])), silent(), silent(), new PreopenDirectory('.', new Map([['speech.wav', wav]])),
    ], { debug: false })
    const instance = await WebAssembly.instantiate(wasm, { wasi_snapshot_preview1: wasi.wasiImport })
    const { memory, _start } = instance.exports
    if (!(memory instanceof WebAssembly.Memory) || typeof _start !== 'function') throw new Error('Invalid engine')
    if (wasi.start({ exports: { memory, _start: () => _start() } }) !== 0 || wav.data.length <= 44) throw new Error('No audio')
    const bytes = wav.data.slice().buffer
    self.postMessage(bytes, { transfer: [bytes] })
  } catch {
    engine = undefined
    self.postMessage(null)
  }
}
