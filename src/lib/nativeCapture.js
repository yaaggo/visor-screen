// Imports the GPU frames already transferred by the isolated Electron preload.
// The regular ScreenRoom sends the resulting track to browser viewers.
const bridge = Symbol.for('visor.captureReceivers')
const receivers = window[bridge] ?? new Map()
if (window.visor?.captureAvailable && !window[bridge]) {
  window[bridge] = receivers
  window.addEventListener('message', ({ source, data }) => {
    if (source !== window || data?.type !== 'visor:capture:frame' || !(data.frame instanceof VideoFrame)) return
    const receiver = receivers.get(data.id)
    if (receiver) receiver(data.frame)
    else data.frame.close()
  })
}

const START_TIMEOUT_MS = 10000
// If the helper dies mid-broadcast (GPU reset, display mode change from a fullscreen
// game, a stalled renderer), it is reopened on the same track: viewers keep the
// connection and only see a short freeze. Give up only when the source is gone.
const RETRY_DELAYS_MS = [300, 1500, 4000]
const MAX_RESTARTS_PER_MIN = 5
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function captureNative(sourceId, preset) {
  const generator = new MediaStreamTrackGenerator({ kind: 'video' })
  const writer = generator.writable.getWriter()
  let id = null
  let current = preset
  let started = false
  let closed = false
  let stats = null
  let pending = null
  let writing = false
  let writerDrops = 0
  const restarts = []
  let resolveFirst, rejectFirst
  const firstFrame = new Promise((resolve, reject) => {
    resolveFirst = resolve
    rejectFirst = reject
  })
  const timeout = setTimeout(() => rejectFirst(new Error('A captura nativa não entregou quadros')), 6500)

  function end(error) {
    if (closed) return
    rejectFirst(error)
    close()
    generator.dispatchEvent(new Event('ended'))
  }

  function writeLatest() {
    if (closed || !pending || writing) return
    const frame = pending
    pending = null
    writing = true
    writer.write(frame).then(resolveFirst, end).finally(() => {
      frame.close()
      writing = false
      writeLatest()
    })
  }

  const onFrame = (frame) => {
    if (closed || frame.codedWidth === 0) {
      frame.close()
      return
    }
    if (pending) {
      pending.close()
      writerDrops++
    }
    pending = frame
    writeLatest()
  }

  // Starts one helper session; resolves once WGC is running (or rejects with its error).
  async function open() {
    const next = crypto.randomUUID()
    receivers.set(next, onFrame)
    id = next
    let timer
    try {
      await Promise.race([
        window.visor.captureStart(next, sourceId, current),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('A captura nativa não respondeu')), START_TIMEOUT_MS) }),
      ])
    } catch (error) {
      if (id === next) id = null
      receivers.delete(next)
      window.visor.captureStop(next).catch(() => {})
      throw error
    } finally {
      clearTimeout(timer)
    }
    if (closed) window.visor.captureStop(next).catch(() => {})
  }

  async function recover(message) {
    const now = Date.now()
    while (restarts.length && now - restarts[0] > 60000) restarts.shift()
    if (restarts.length >= MAX_RESTARTS_PER_MIN) return end(new Error(message || 'A captura nativa caiu repetidamente'))
    restarts.push(now)
    console.warn('[visor-capture] reabrindo:', message || 'fonte fechada')
    let last = message
    for (const delay of RETRY_DELAYS_MS) {
      await sleep(delay)
      if (closed) return
      try {
        await open()
        return
      } catch (error) {
        last = error.message
      }
    }
    end(new Error(last || 'A fonte de captura foi fechada'))
  }

  const offEnd = window.visor.onCaptureEnd((session, message) => {
    if (closed || session !== id) return
    receivers.delete(session)
    id = null
    if (!started) end(new Error(message || 'A fonte de captura foi fechada'))
    else void recover(message)
  })
  const offStats = window.visor.onCaptureStats((session, sample) => {
    if (session === id) {
      stats = { ...sample, writerDrops }
      writerDrops = 0
    }
  })

  function close() {
    if (closed) return
    closed = true
    clearTimeout(timeout)
    if (id) receivers.delete(id)
    offEnd()
    offStats()
    pending?.close()
    pending = null
    generator.stop()
    writer.abort().catch(() => {})
    if (id) window.visor.captureStop(id).catch(() => {})
  }

  firstFrame.catch(() => {})
  try {
    await open()
    // A window may be minimized or paused (a fullscreen game after alt-tab): WGC
    // only delivers frames once it is shown again, so start without waiting.
    if (!sourceId.startsWith('window:')) await firstFrame
  } catch (error) {
    close()
    throw error
  } finally {
    clearTimeout(timeout)
  }
  started = true

  return {
    track: generator,
    stop: close,
    setPreset: (next) => {
      current = next
      return id ? window.visor.capturePreset(id, next) : Promise.resolve()
    },
    getStats: () => stats,
  }
}
