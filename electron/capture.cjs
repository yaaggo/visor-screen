const { app, ipcMain, screen, sharedTexture } = require('electron')
const { spawn } = require('node:child_process')
const { appendFile, existsSync, rename, stat } = require('node:fs')
const path = require('node:path')
const { createInterface } = require('node:readline')
const { screenSources } = require('./screens.cjs')

const binary = () => app.isPackaged
  ? path.join(process.resourcesPath, 'bin', 'visor-capture.exe')
  : path.join(__dirname, 'capture-rs', 'target', 'release', 'visor-capture.exe')

const max = { width: 1920, height: 1080, fps: 60 }
const presetArgs = (preset) => Object.keys(max).map((key) => {
  const value = preset?.[key]
  if (!Number.isInteger(value) || value < 1 || value > max[key]) throw new Error('Preset inválido')
  return String(value)
})

async function targetFor(id) {
  if (typeof id !== 'string' || !/^(screen|window):\d+:\d+$/.test(id)) throw new Error('Fonte inválida')
  // The window id carries the HWND; the helper itself rejects one that no longer exists.
  if (id.startsWith('window:')) return ['window', id.split(':')[1]]
  const source = (await screenSources()).find((entry) => entry.id === id)
  if (!source) throw new Error('Fonte indisponível')

  const display = screen.getAllDisplays().find((entry) => String(entry.id) === source.display_id)
  if (!display) throw new Error('Monitor indisponível')
  const { x, y, width, height } = display.bounds
  const point = screen.dipToScreenPoint({ x: x + Math.floor(width / 2), y: y + Math.floor(height / 2) })
  return ['monitor', `${point.x},${point.y}`]
}

// Small rolling log (userData/capture.log) so a dropped broadcast leaves a reason behind.
let logPath = null
function log(text) {
  try {
    logPath ??= path.join(app.getPath('userData'), 'capture.log')
    const line = `${new Date().toISOString()} ${String(text).trim().slice(0, 400)}\n`
    stat(logPath, (_, info) => {
      const write = () => appendFile(logPath, line, () => {})
      if (info?.size > 256 * 1024) rename(logPath, logPath + '.old', write)
      else write()
    })
  } catch {}
}

// sendSharedTexture gives up after 1 s. A renderer busy for a moment (heavy game,
// alt-tab, GC) costs that frame only; the session ends only after this long without
// a single delivered frame.
const FORWARD_GIVE_UP_MS = 8000

// Frames the renderer received and has not released yet. Nothing downstream pushes back
// (the track accepts every frame at once), so a slow encoder used to queue all eight
// textures and show seconds-old frames. Beyond this, only the newest frame waits.
const MAX_IN_FLIGHT = 4

function alive(session) {
  return !session.stopped && !session.contents.isDestroyed() && !session.frame.isDestroyed()
}

function send(session, channel, data) {
  if (alive(session)) session.frame.send(channel, session.id, data)
}

function command(session, text) {
  if (session.child?.stdin.writable) session.child.stdin.write(text + '\n')
}

async function forward(session, data, onRelease) {
  const { slot, handle, timestamp, width, height } = data
  const ntHandle = Buffer.alloc(8)
  ntHandle.writeBigUInt64LE(BigInt('0x' + handle))
  const released = () => {
    if (!session.stopped) command(session, `release ${slot}`)
    onRelease()
  }
  let imported
  try {
    imported = sharedTexture.importSharedTexture({
      textureInfo: {
        pixelFormat: 'bgra',
        codedSize: { width, height },
        visibleRect: { x: 0, y: 0, width, height },
        timestamp,
        handle: { ntHandle },
      },
      allReferencesReleased: released,
    })
  } catch (error) {
    released()
    throw error
  }
  try {
    await sharedTexture.sendSharedTexture({ frame: session.frame, importedSharedTexture: imported }, session.id)
  } finally {
    imported.release()
  }
}

function supported() {
  return process.platform === 'win32' && Boolean(sharedTexture?.importSharedTexture) && existsSync(binary())
}

// A broadcast and a remote control session can capture at the same time, each with its own helper.
const MAX_SESSIONS = 3

module.exports = function registerCapture(getWindow) {
  const sessions = new Map()
  const trusted = (event) => event.sender === getWindow()?.webContents && event.senderFrame === event.sender.mainFrame

  function stop(session) {
    if (!session || session.stopped) return
    session.stopped = true
    sessions.delete(session.id)
    command(session, 'stop')
    session.child?.stdin.end()
    if (session.child) {
      const timer = setTimeout(() => session.child.kill(), 1500)
      timer.unref()
      session.child.once('close', () => clearTimeout(timer))
    }
  }

  function end(session, error) {
    session.onReady?.(null, error || 'A captura terminou antes de começar')
    if (!alive(session)) return
    log(`fim: ${error || 'fonte fechada'}${session.stderr ? ' | ' + session.stderr : ''}`)
    if (error) console.warn('[visor-capture]', error)
    try {
      send(session, 'capture:ended', error ? 'Falha na captura nativa' : null)
    } finally {
      stop(session)
    }
  }

  async function forwardLatest(session) {
    session.forwarding = true
    try {
      while (alive(session) && session.pending && session.inFlight < MAX_IN_FLIGHT) {
        const data = session.pending
        session.pending = null
        try {
          session.inFlight++
          await forward(session, data, () => {
            session.inFlight--
            if (session.pending && !session.forwarding) void forwardLatest(session)
          })
          session.failingSince = 0
        } catch (error) {
          if (!alive(session)) break
          session.bridgeDrops++
          const now = Date.now()
          if (!session.failingSince) {
            session.failingSince = now
            log(`quadro nao entregue: ${error.message}`)
          }
          if (now - session.failingSince > FORWARD_GIVE_UP_MS) {
            end(session, `renderer sem receber quadros: ${error.message}`)
            break
          }
        }
      }
    } catch (error) {
      end(session, error.message)
    } finally {
      session.forwarding = false
    }
  }

  ipcMain.handle('capture:available', (event) => trusted(event) && supported())
  ipcMain.handle('capture:start', async (event, id, source, preset) => {
    if (!trusted(event) || !supported()) throw new Error('Captura nativa indisponível')
    if (sessions.size >= MAX_SESSIONS || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || sessions.has(id)) throw new Error('Captura nativa ocupada')
    const dimensions = presetArgs(preset)
    const session = {
      id, contents: event.sender, frame: event.senderFrame, child: null, stopped: false,
      pending: null, forwarding: false, inFlight: 0, bridgeDrops: 0, failingSince: 0, stderr: '', onReady: null,
    }
    // Resolves when the helper has started WGC, or rejects with its own error.
    const ready = new Promise((resolve, reject) => {
      session.onReady = (data, error) => {
        session.onReady = null
        if (data) resolve({ minimized: Boolean(data.minimized) })
        else reject(new Error(session.stderr.replace(/^\[visor-capture\]\s*/, '').trim() || error))
      }
    })
    ready.catch(() => {})
    sessions.set(id, session)
    try {
      const [target, info] = await Promise.all([targetFor(source), app.getGPUInfo('basic')])
      if (!alive(session)) throw new Error('Captura cancelada')
      const gpu = info.gpuDevice?.find((device) => device.active)
      const child = spawn(binary(), [...target, String(process.pid), String(gpu?.vendorId ?? 0), String(gpu?.deviceId ?? 0), ...dimensions, ...(preset?.cursor === false ? ['nocursor'] : [])], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      session.child = child
      child.stdin.on('error', () => {})
      child.stderr.on('data', (chunk) => {
        const text = chunk.toString()
        session.stderr = (session.stderr + text).slice(-500)
        console.warn(text.trimEnd())
      })
      child.on('error', (error) => end(session, error.message))
      child.on('close', (code) => end(session, code ? `processo terminou com código ${code}` : null))
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (!alive(session)) return
        try {
          const data = JSON.parse(line)
          if (data.type === 'ready') session.onReady?.(data)
          if (data.type === 'frame') {
            // Keep the latest frame if the renderer falls behind a texture transfer.
            if (session.pending) {
              command(session, `release ${session.pending.slot}`)
              session.bridgeDrops++
            }
            session.pending = data
            if (!session.forwarding) void forwardLatest(session)
          }
          if (data.type === 'stats') {
            send(session, 'capture:stats', { ...data, bridgeDrops: session.bridgeDrops })
            session.bridgeDrops = 0
          }
        } catch (error) {
          end(session, error.message)
        }
      })
      return await ready
    } catch (error) {
      log(`inicio falhou: ${error.message}`)
      stop(session)
      throw error
    }
  })

  ipcMain.handle('capture:preset', (event, id, preset) => {
    if (trusted(event) && sessions.has(id)) command(sessions.get(id), `preset ${presetArgs(preset).join(' ')}`)
  })
  ipcMain.handle('capture:stop', (event, id) => {
    if (trusted(event)) stop(sessions.get(id))
  })
  return () => { for (const session of [...sessions.values()]) stop(session) }
}
