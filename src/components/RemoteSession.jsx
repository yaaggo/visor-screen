import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AppWindow, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, FolderOpen, Hand, Keyboard, KeyboardOff, LayoutGrid, Lock, Monitor, MousePointer2, ShieldAlert, Signal, X,
  ZoomIn, ZoomOut,
} from 'lucide-react'
import { desktop } from '../lib/env.js'
import { VK, charToVk, codeToVk } from '../lib/remote/keys.js'
import { bindGestures } from '../lib/remote/gestures.js'
import { renderLowLatency } from '../lib/remote/render.js'
import { buzz, canShare, pickFiles, readClipboard, rotate, saveImage, shareFile, showKeyboard, writeClipboard } from '../lib/remote/device.js'
import { pref, setPref, usePref } from '../lib/remote/prefs.js'
import { AdminPanel, AppsPanel, ClipPanel, GesturesPanel, HomePanel, KeysPanel, PANELS, PerfPanel, PowerPanel, QualityPanel, ScreensPanel, SettingsPanel, WindowsPanel } from './RemotePanels.jsx'
import { FilesPanel, TransfersPanel, transferSum, useTransfers } from './RemoteFiles.jsx'
import { Seeker, Sheet } from './remoteUi.jsx'

// Sessao do controle remoto em tela cheia. Retrato: imagem no alto e o resto da tela livre para o dedo. Paisagem: imagem
// inteira e a barra na lateral, fora dela. Numa queda a ultima imagem fica na tela ate reconectar.
const fmtMB = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2).replace('.', ',') + ' GB' : (b / 1e6).toFixed(b >= 1e8 ? 0 : 1).replace('.', ',') + ' MB')
const fmtMbps = (m) => (m >= 10 ? Math.round(m) : m.toFixed(1).replace('.', ',')) + ' Mb/s'

// Cursor do PC desenhado aqui (a captura vai sem ele): segue o dedo na hora, sem esperar o video.
// [svg, ponta x, ponta y] em uma caixa de 24 px; branco com contorno preto, como no Windows.
const ARROW = 'M3 2v17l4.6-4.4 3 6.6 2.8-1.3-3-6.4H17z'
const CURSORS = {
  arrow: [ARROW, 3, 2],
  text: ['M8 3h2.5c.6 0 1 .2 1.5.6.5-.4.9-.6 1.5-.6H16v2h-2v14h2v2h-2.5c-.6 0-1-.2-1.5-.6-.5.4-.9.6-1.5.6H8v-2h2V5H8z', 12, 12],
  hand: ['M9 3.5a1.5 1.5 0 0 1 3 0V10l.4-.1V8a1.5 1.5 0 0 1 3 0v2.3l.3-.1a1.5 1.5 0 0 1 3 .3V16c0 3-2 5.5-5.5 5.5h-1.5c-2 0-3.3-.8-4.4-2.3L4 14.6c-.6-.9-.3-2 .6-2.4.8-.4 1.6-.1 2.2.6L9 15z', 10, 2],
  cross: ['M11 2h2v9h9v2h-9v9h-2v-9H2v-2h9z', 12, 12],
  ew: ['M2 12l5-5v3.5h10V7l5 5-5 5v-3.5H7V17z', 12, 12],
  ns: ['M12 2l5 5h-3.5v10H17l-5 5-5-5h3.5V7H7z', 12, 12],
  nwse: ['M4 4h7l-2.6 2.6 9.2 9.2L20.2 13.2V20h-7l2.6-2.6-9.2-9.2L4 10.8z', 12, 12],
  nesw: ['M20 4v7l-2.6-2.6-9.2 9.2 2.6 2.6H4v-7l2.6 2.6 9.2-9.2L13.2 4z', 12, 12],
  move: ['M12 1l4 4h-3v6h6V8l4 4-4 4v-3h-6v6h3l-4 4-4-4h3v-6H5v3l-4-4 4-4v3h6V5H8z', 12, 12],
  no: ['M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zm-4.7 3.1 10.6 10.6A6.5 6.5 0 0 0 7.3 6.1zM6.1 7.3a6.5 6.5 0 0 0 10.6 10.6z', 12, 12],
}
CURSORS.wait = CURSORS.progress = CURSORS.arrow
const CSS_CURSOR = { arrow: 'default', text: 'text', hand: 'pointer', wait: 'wait', progress: 'progress', cross: 'crosshair', ew: 'ew-resize', ns: 'ns-resize', nwse: 'nwse-resize', nesw: 'nesw-resize', move: 'move', no: 'not-allowed', none: 'none' }

const VIEWS = {
  home: HomePanel, windows: WindowsPanel, files: FilesPanel, transfers: TransfersPanel, apps: AppsPanel, keys: KeysPanel, clip: ClipPanel, perf: PerfPanel, power: PowerPanel,
  settings: SettingsPanel, quality: QualityPanel, screens: ScreensPanel, gestures: GesturesPanel, admin: AdminPanel,
}
const UP = { apps: 'home', keys: 'home', clip: 'home', perf: 'home', power: 'home', settings: 'home', quality: 'settings', screens: 'settings', gestures: 'settings', admin: 'settings', transfers: 'files' }
const TALL = new Set(['files', 'transfers', 'apps', 'windows']) // abrem a folha inteira
// Sem isto o WebView do Android mostra um botao de play cinza ate o primeiro quadro.
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const KEYS_H = 104        // altura das duas fileiras de teclas (em paisagem viram uma)
const KEYS_WIDE_H = 55
const MAX_ZOOM = 6
const TAP_FOCUS_MS = 1600 // campo focado ate este tempo depois de um toque: foi o toque que o abriu
let popBack = 0

const stamp = () => { const d = new Date(), two = (v) => String(v).padStart(2, '0'); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}` }

function useMedia(query) {
  const [on, setOn] = useState(() => matchMedia(query).matches)
  useEffect(() => { const m = matchMedia(query), fn = () => setOn(m.matches); fn(); m.addEventListener('change', fn); return () => m.removeEventListener('change', fn) }, [query])
  return on
}

export default function RemoteSession({ client, c }) {
  const stage = useRef(null), view = useRef(null), video = useRef(null), canvas = useRef(null), guard = useRef(null)
  const curEl = useRef(null), curPath = useRef(null), hud = useRef(null), map = useRef(null)
  const dims = useRef(null) // tamanho do quadro quando desenhado no canvas
  const plainDims = useRef(null) // o da imagem normal, enquanto a tela protegida (UAC, bloqueio) esta por cima
  const cursor = useRef({ x: 0.5, y: 0.5, k: 'arrow', local: 0, known: false }) // previsto (0..1); known = o PC ja disse onde ele esta
  const kbd = useRef(null)
  const tf = useRef({ s: 1, x: 0, y: 0 })
  const fine = desktop || matchMedia('(pointer: fine)').matches
  const wide = useMedia('(min-aspect-ratio: 11/10)')
  const [touchMode, setTouchMode] = usePref('remoteMode')
  const mode = fine ? 'mouse' : touchMode === 'touch' ? 'touch' : 'pad'
  const [buttons] = usePref('remoteButtons')
  const [panel, setPanel] = useState(() => (client.videoHidden ? 'files' : null))
  const [typing, setTyping] = useState(false)
  const [mods, setMods] = useState({}) // vk -> 1 (vale para a proxima tecla) | 2 (travada)
  const [zoomed, setZoomed] = useState(false)
  const [chrome, setChrome] = useState(true)
  const [kb, setKb] = useState(0)
  const [turned, setTurned] = useState(false)
  const [toast, setToast] = useState(null)
  const [shown, setShown] = useState(false) // chegou o primeiro quadro
  const [onCanvas, setOnCanvas] = useState(false)
  const live = !!(c.state === 'live' && c.stream)
  const desk = !!c.caps?.includes('desk')

  const say = useCallback((text, action = null) => setToast({ text, action, id: Math.random() }), [])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), toast.action ? 5500 : 2200); return () => clearTimeout(t) }, [toast])

  // ---- imagem: canvas de baixa latencia; o <video> fica so para o som (ou como reserva sem MediaStreamTrackProcessor)
  useEffect(() => { if (video.current && c.stream && video.current.srcObject !== c.stream) video.current.srcObject = c.stream }, [c.stream])
  useEffect(() => {
    if (!c.stream || !canvas.current) return
    let got = false
    const stop = renderLowLatency(c.stream, canvas.current, (w, h) => { got = true; plainDims.current = { w, h }; if (!client.secureView) dims.current = { w, h }; setShown(true); apply(tf.current) })
    setOnCanvas(!!stop)
    // Conectado e nada no canvas (WebView sem suporte de verdade): volta para o <video>.
    const fallback = stop && setTimeout(() => { if (!got && !client.videoHidden) { stop(); setOnCanvas(false) } }, 6000)
    return () => { clearTimeout(fallback); stop?.() }
  }, [c.stream]) // eslint-disable-line react-hooks/exhaustive-deps
  // Som ligado depois do inicio: o navegador pode ter pausado o <video> ao tirar o mudo.
  useEffect(() => { if (c.info?.audio) video.current?.play().catch(() => {}) }, [c.info?.audio, c.stream])

  // ---- tela cheia, tela sempre acesa e teclado virtual (visualViewport) enquanto a sessao esta aberta
  useEffect(() => {
    document.body.classList.add('rc-open')
    let lock = null, open = true
    const awake = () => navigator.wakeLock?.request('screen').then((l) => { if (open) lock = l; else l.release() }).catch(() => {})
    awake()
    // App Android: ponte nativa (MainActivity.java); navegador: Fullscreen API.
    const app = window.VisorNative
    app?.keepAwake(true)
    if (app) app.immersive(true)
    else if (!desktop && matchMedia('(pointer: coarse)').matches) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {})
    const vv = window.visualViewport
    let was = 0, tallest = innerHeight
    const onVv = () => {
      const next = vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0
      // Teclado fechado pelo sistema (voltar do Android) sem tirar o foco. Conforme o navegador, ele cobre a pagina
      // (visualViewport menor) ou a encolhe (innerHeight menor).
      if (innerHeight > tallest || Math.abs(innerWidth - onVv.width) > 40) tallest = innerHeight
      onVv.width = innerWidth
      const open = Math.max(next, tallest - innerHeight)
      if (was > 80 && open < 20 && document.activeElement === kbd.current) { kbd.current.blur(); app?.immersive(true) }
      was = open
      setKb(next)
    }
    onVv.width = innerWidth
    // O sistema solta o Wake Lock e mostra as barras quando a pagina some.
    const onVisible = () => { if (document.visibilityState === 'visible') { awake(); app?.immersive(true) } }
    document.addEventListener('visibilitychange', onVisible)
    vv?.addEventListener('resize', onVv)
    vv?.addEventListener('scroll', onVv)
    return () => {
      open = false
      document.removeEventListener('visibilitychange', onVisible)
      document.body.classList.remove('rc-open')
      lock?.release().catch(() => {})
      app?.keepAwake(false)
      app?.immersive(false)
      app?.landscape?.(false)
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
      vv?.removeEventListener('resize', onVv)
      vv?.removeEventListener('scroll', onVv)
    }
  }, [])

  // ---- voltar (botao do Android, gesto ou navegador): um passo por vez, sem sair da pagina
  const panelBack = useRef(null) // o painel de arquivos trata o voltar dentro das pastas
  const stepBack = useRef(null)
  const leaving = useRef(-Infinity)
  stepBack.current = () => {
    if (document.activeElement === kbd.current) { kbd.current.blur(); return true }
    if (panel && panelBack.current?.()) return true
    if (panel) { setPanel(UP[panel] && panel !== 'transfers' ? UP[panel] : null); return true }
    // Sair sem querer derrubaria a sessao e os arquivos no meio do caminho.
    if (performance.now() - leaving.current < 2500) return false
    leaving.current = performance.now()
    say('Volte de novo para sair')
    return true
  }
  useEffect(() => {
    // StrictMode (dev) desmonta e remonta: o "voltar" da limpeza espera um tique e e cancelado se remontar.
    if (popBack) { clearTimeout(popBack); popBack = 0 } else history.pushState({ rc: true }, '')
    const onPop = () => { if (stepBack.current()) history.pushState({ rc: true }, ''); else client.disconnect() }
    addEventListener('popstate', onPop)
    // App Android: o botao voltar chama isto (MainActivity.java) antes de mexer no historico.
    window.__visorBack = () => { if (!stepBack.current()) client.disconnect(); return true }
    return () => {
      removeEventListener('popstate', onPop)
      delete window.__visorBack
      popBack = setTimeout(() => { popBack = 0; if (history.state?.rc) history.back() }, 60)
    }
  }, [client])

  // ---- geometria: ponto na tela do aparelho -> coordenada normalizada no PC
  const layout = useRef({})
  layout.current = { kb, typing, wide, buttons: buttons && !fine }
  const geo = () => {
    const el = stage.current, v = video.current
    const W = el.clientWidth, H = el.clientHeight
    const vw = dims.current?.w || v?.videoWidth || 16, vh = dims.current?.h || v?.videoHeight || 9
    const f = Math.min(W / vw, H / vh), dw = vw * f, dh = vh * f
    // Em retrato a imagem encosta no alto: embaixo ficam o espaco do dedo, o teclado e os paineis.
    const top = (hud.current?.offsetTop ?? 0) + (hud.current?.offsetHeight ?? 0) + 8
    const oy = W < H && !fine ? Math.max(0, Math.min((H - dh) / 2, top)) : (H - dh) / 2
    return { W, H, dw, dh, ox: (W - dw) / 2, oy }
  }
  const toNorm = (clientX, clientY) => {
    const r = stage.current.getBoundingClientRect(), g = geo(), t = tf.current
    const cx = (clientX - r.left - t.x) / t.s, cy = (clientY - r.top - t.y) / t.s
    return { x: Math.max(0, Math.min(1, (cx - g.ox) / g.dw)), y: Math.max(0, Math.min(1, (cy - g.oy) / g.dh)), inside: cx >= g.ox && cx <= g.ox + g.dw && cy >= g.oy && cy <= g.oy + g.dh }
  }
  // Altura livre: teclado e fileiras de teclas nao contam.
  const freeH = (H) => { const l = layout.current; return l.typing ? Math.max(80, H - l.kb - (l.wide ? KEYS_WIDE_H : KEYS_H)) : H }
  const apply = (next) => {
    if (!stage.current) return
    const g = geo(), H = freeH(g.H)
    const s = Math.max(1, Math.min(MAX_ZOOM, next.s))
    // A imagem nao sai da vista: maior que o espaco, cobre ate as bordas; menor, fica inteira dentro dele.
    const hold = (v, size, off, room) => { const a = room - (off + size) * s, b = -off * s; return Math.max(Math.min(a, b), Math.min(Math.max(a, b), v)) }
    let x = hold(next.x, g.dw, g.ox, g.W), y = hold(next.y, g.dh, g.oy, H)
    // Retrato: enquanto couber na altura, a imagem com zoom continua encostada no alto.
    if (g.W < g.H && !fine && g.oy + g.dh * s <= H) y = g.oy - g.oy * s
    if (s <= 1.001) { x = 0; y = g.oy + g.dh > H ? Math.max(-g.oy, H - g.oy - g.dh) : 0 }
    tf.current = { s, x, y }
    if (view.current) {
      view.current.style.transform = `translate(${x}px,${y}px) scale(${s})`
      stage.current.style.setProperty('--oy', g.oy + 'px')
      stage.current.style.setProperty('--below', g.oy + g.dh + 'px')
    }
    placeCursor()
    drawMap()
    const z = s > 1.02
    setZoomed((p) => (p === z ? p : z))
  }
  // Zoom animado (botao, teclado): interrompido por qualquer gesto.
  const glide = useRef(0)
  const before = useRef(null) // vista antes do zoom do teclado
  const zoomTo = (target) => {
    cancelAnimationFrame(glide.current)
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return apply(target())
    const step = () => {
      const to = target(), t = tf.current, k = 0.24
      const next = { s: t.s + (to.s - t.s) * k, x: t.x + (to.x - t.x) * k, y: t.y + (to.y - t.y) * k }
      if (Math.abs(to.s - t.s) < 0.01 && Math.hypot(to.x - t.x, to.y - t.y) < 1) return apply(to)
      const before = tf.current
      apply(next)
      // Chegou ao limite da imagem: nao ha mais para onde ir.
      if (Math.abs(tf.current.s - before.s) < 0.001 && Math.hypot(tf.current.x - before.x, tf.current.y - before.y) < 0.3) return
      glide.current = requestAnimationFrame(step)
    }
    glide.current = requestAnimationFrame(step)
  }
  const centered = (nx, ny, s) => () => { const g = geo(); return { s, x: g.W / 2 - (g.ox + nx * g.dw) * s, y: freeH(g.H) / 2 - (g.oy + ny * g.dh) * s } }
  // Escrevendo: em retrato, o dobro; em paisagem, a imagem na largura inteira do aparelho.
  const typingView = () => {
    const g = geo(), at = client.edit ?? cursor.current
    return centered(at.x, at.y, layout.current.wide ? Math.max(1.3, g.W / g.dw) : 2)()
  }
  const resetZoom = () => zoomTo(() => ({ s: 1, x: 0, y: 0 }))

  // Girar, redimensionar, abrir o teclado: reencaixa a vista e o cursor.
  useEffect(() => { apply(tf.current); placeCursor(true) }, [kb, typing, wide]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // O teclado encolheu a pagina depois do zoom: enquadra o campo de novo no espaco que sobrou.
    const ro = new ResizeObserver(() => { apply(tf.current); if (before.current && layout.current.typing) zoomTo(typingView) })
    ro.observe(stage.current)
    return () => { ro.disconnect(); cancelAnimationFrame(glide.current) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- mapa: com zoom, a tela inteira em miniatura e o pedaco visivel; arrastar nele move a vista
  const drawMap = () => {
    const el = map.current
    if (!el || tf.current.s <= 1.02) return
    const g = geo(), t = tf.current, H = freeH(g.H)
    const w = g.W / (g.dw * t.s), h = H / (g.dh * t.s)
    const x = (-t.x - g.ox * t.s) / (g.dw * t.s), y = (-t.y - g.oy * t.s) / (g.dh * t.s)
    const l = Math.max(0, x), u = Math.max(0, y)
    Object.assign(el.querySelector('i').style, { left: l * 100 + '%', top: u * 100 + '%', width: (Math.min(1, x + w) - l) * 100 + '%', height: (Math.min(1, y + h) - u) * 100 + '%' })
  }
  useEffect(() => {
    if (!zoomed || !map.current) return
    const small = map.current.querySelector('canvas'), ctx = small.getContext('2d', { alpha: false })
    const d = dims.current ?? { w: 16, h: 9 }
    small.width = 192; small.height = Math.round(192 * d.h / d.w)
    const paint = () => { try { ctx.drawImage(onCanvas ? canvas.current : video.current, 0, 0, small.width, small.height) } catch { /* sem imagem ainda */ } }
    paint(); drawMap()
    const t = setInterval(paint, 400)
    return () => clearInterval(t)
  }, [zoomed, onCanvas]) // eslint-disable-line react-hooks/exhaustive-deps
  const onMap = (e) => {
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId)
    else if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    cancelAnimationFrame(glide.current)
    const r = map.current.getBoundingClientRect()
    apply(centered((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, tf.current.s)())
  }

  // ---- cursor: desenhado aqui com a posicao prevista (o que o dedo mandou) e corrigido pelo PC quando o dedo para.
  // Com zoom, a vista acompanha o cursor (margem de 18%).
  const infoRef = useRef(c.info)
  infoRef.current = c.info
  // Na tela protegida o cursor nunca vem na imagem.
  const overlay = () => client.secureView || infoRef.current?.cursor === 'overlay'
  const modeRef = useRef(mode)
  modeRef.current = mode
  const reveal = (nx, ny) => {
    const g = geo(), t = tf.current, H = freeH(g.H)
    if (t.s <= 1.02 && H >= g.oy + g.dh) return
    const px = t.x + t.s * (g.ox + nx * g.dw), py = t.y + t.s * (g.oy + ny * g.dh), mx = g.W * 0.18, my = H * 0.18
    let { x, y } = t
    if (px < mx) x += mx - px; else if (px > g.W - mx) x -= px - (g.W - mx)
    if (py < my) y += my - py; else if (py > H - my) y -= py - (H - my)
    if (x !== t.x || y !== t.y) apply({ s: t.s, x, y })
  }
  const placeCursor = (follow = false) => {
    const el = curEl.current, p = cursor.current
    if (!el || !stage.current) return
    const show = overlay() && modeRef.current !== 'mouse' && p.k !== 'none' && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
    if (!show) { el.style.opacity = '0'; return }
    if (follow && modeRef.current === 'pad') reveal(p.x, p.y)
    const g = geo(), t = tf.current
    const [d, hx, hy] = CURSORS[p.k] ?? CURSORS.arrow
    if (curPath.current.getAttribute('d') !== d) curPath.current.setAttribute('d', d)
    const sx = t.x + t.s * (g.ox + p.x * g.dw) - hx, sy = t.y + t.s * (g.oy + p.y * g.dh) - hy
    el.style.opacity = '1'
    el.style.transform = `translate3d(${sx}px,${sy}px,0)`
  }
  useEffect(() => client.onCursor((cur) => {
    const p = cursor.current
    p.k = cur.k ?? p.k
    p.known = true
    // Enquanto o dedo move, a previsao manda (a posicao do PC chega atrasada e puxaria o cursor para tras).
    const own = performance.now() - p.local <= 160
    if (!own) { p.x = cur.x; p.y = cur.y }
    if (modeRef.current === 'mouse' && overlay() && stage.current) stage.current.style.cursor = CSS_CURSOR[p.k] ?? 'default'
    placeCursor(own)
  }), [client, c.info?.cursor]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (stage.current) stage.current.style.cursor = mode === 'mouse' && overlay() ? (CSS_CURSOR[cursor.current.k] ?? 'default') : ''; placeCursor() }, [mode, c.info?.cursor]) // eslint-disable-line react-hooks/exhaustive-deps
  // Move o cursor previsto e devolve a posicao normalizada para mandar ao PC.
  const predict = (x, y) => {
    const p = cursor.current
    p.x = Math.max(0, Math.min(1, x)); p.y = Math.max(0, Math.min(1, y)); p.local = performance.now()
    placeCursor(true)
    return { x: p.x, y: p.y }
  }
  // Pixels do PC na tela atual (para converter o movimento do touchpad).
  const screenPx = () => {
    const info = infoRef.current
    const sc = (info?.screens ?? []).find((x) => x.sourceId === info?.screen)
    return { w: sc?.width || dims.current?.w || 1920, h: sc?.height || dims.current?.h || 1080 }
  }

  // ---- envio
  const ctl = (m) => client.sendCtl(m)
  const combo = (vks) => { ctl({ t: 'combo', vks }); buzz() }
  const tap = (vk) => { ctl({ t: 'key', vk, d: 1 }); ctl({ t: 'key', vk, d: 0 }) }
  const key = (vk) => { tap(vk); spent() }

  // Modificadores: um toque vale para a proxima tecla ou clique; dois toques travam.
  const modsRef = useRef({})
  const putMods = (next) => { modsRef.current = next; setMods(next) }
  const toggleMod = (vk) => {
    const now = modsRef.current[vk]
    buzz()
    if (!now) { ctl({ t: 'key', vk, d: 1 }); return putMods({ ...modsRef.current, [vk]: 1 }) }
    if (now === 1) return putMods({ ...modsRef.current, [vk]: 2 })
    ctl({ t: 'key', vk, d: 0 })
    const { [vk]: _, ...rest } = modsRef.current
    putMods(rest)
  }
  const spent = (all = false) => {
    const off = Object.entries(modsRef.current).filter(([, v]) => all || v === 1).map(([vk]) => Number(vk))
    if (!off.length) return
    for (const vk of off) client.sendCtl({ t: 'key', vk, d: 0 })
    putMods(Object.fromEntries(Object.entries(modsRef.current).filter(([vk]) => !off.includes(Number(vk)))))
  }
  // As teclas somem com o teclado: nada pode continuar apertado sem um botao na tela para soltar.
  useEffect(() => { if (!typing) spent(true) }, [typing]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { for (const vk of Object.keys(modsRef.current)) client.sendCtl({ t: 'key', vk: Number(vk), d: 0 }) }, [client])

  // ---- teclado virtual do celular: textarea escondida; compara o texto (funciona com IME/autocorretor)
  const SENT = '\u200b'
  const last = useRef(SENT)
  const composing = useRef(false)
  const auto = useRef(false)      // aberto sozinho: fecha sozinho quando o campo perde o foco
  const tapAt = useRef(-Infinity)
  const onType = () => {
    const el = kbd.current
    // Por caractere (nao por unidade UTF-16): apagar um emoji e um Backspace so.
    const cur = Array.from(el.value), prev = Array.from(last.current)
    let i = 0
    while (i < prev.length && i < cur.length && prev[i] === cur[i]) i++
    const removed = prev.length - i, added = cur.slice(i).join('')
    for (let k = 0; k < removed; k++) tap(VK.BACK)
    // Ctrl, Alt ou Win apertados: letras viram teclas (Ctrl + C), ja que texto Unicode nao dispara atalhos.
    const shortcut = Object.keys(modsRef.current).some((vk) => Number(vk) !== VK.SHIFT)
    added.split('\n').forEach((part, idx) => {
      if (idx > 0) tap(VK.ENTER)
      const clean = part.replaceAll(SENT, '')
      if (!clean) return
      if (!shortcut) return client.sendText(clean)
      for (const ch of clean) { const vk = charToVk(ch); if (vk) tap(vk); else client.sendText(ch) }
    })
    if (removed || added) spent()
    last.current = el.value
    if (!composing.current && (cur.length > 120 || cur.includes('\n') || cur[0] !== SENT)) { el.value = SENT; last.current = SENT }
  }
  const openKeyboard = (byItself = false) => {
    const el = kbd.current
    if (!el || document.activeElement === el) return
    el.value = SENT; last.current = SENT
    el.focus({ preventScroll: true })
    auto.current = byItself
    if (byItself) showKeyboard()
    setTyping(true)
    setPanel(null)
    // Texto do PC num celular e pequeno demais para escrever: aproxima do campo e volta ao fechar.
    const at = client.edit ?? (overlay() && cursor.current.known ? cursor.current : null)
    if (at && tf.current.s < 1.5) { before.current = { ...tf.current }; layout.current.typing = true; zoomTo(typingView) }
  }
  const closeKeyboard = () => kbd.current?.blur()
  const onKbdBlur = () => {
    setTyping(false)
    auto.current = false
    if (before.current) { const back = before.current; before.current = null; layout.current.typing = false; zoomTo(() => back) }
  }

  // ---- gestos
  const act = useRef(null)
  act.current = {
    onChrome: () => setChrome((v) => !v),
    spent,
    onTap: (b) => {
      if (b !== 0 || !pref('remoteAutoKeys')) return
      tapAt.current = performance.now()
      // O campo ja tinha o foco (o PC nao avisa de novo): o cursor de texto diz que o toque foi nele.
      if (client.edit && cursor.current.k === 'text' && !typing) openKeyboard(true)
    },
  }
  useEffect(() => {
    if (!stage.current) return
    return bindGestures(stage.current, client, {
      live: () => client.state === 'live', mode: () => modeRef.current, overlay, cursor: () => cursor.current, predict, screenPx, toNorm,
      zoom: () => tf.current, setZoom: (t) => { cancelAnimationFrame(glide.current); before.current = null; apply(t) },
    }, { onTap: (b) => act.current.onTap(b), onChrome: () => act.current.onChrome(), spent: () => act.current.spent() })
  }, [client, mode]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- teclado fisico (computador ou teclado bluetooth no celular): tecla por tecla
  useEffect(() => {
    if (!live) return
    const held = new Set()
    const own = (e) => e.target instanceof HTMLInputElement || (e.target instanceof HTMLTextAreaElement && e.target !== kbd.current)
    const onKey = (e) => {
      if (own(e) || e.isComposing || e.keyCode === 229) return
      const vk = codeToVk(e.code)
      if (!vk) return
      // No teclado virtual do celular, letras chegam pelo 'input' (texto); aqui so teclas de controle.
      if (e.target === kbd.current && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) return
      e.preventDefault()
      const down = e.type === 'keydown'
      if (down) held.add(vk); else held.delete(vk)
      ctl({ t: 'key', vk, d: down ? 1 : 0 })
      if (!down) spent()
    }
    const blur = () => { for (const vk of held) ctl({ t: 'key', vk, d: 0 }); held.clear() }
    addEventListener('keydown', onKey, true)
    addEventListener('keyup', onKey, true)
    addEventListener('blur', blur)
    return () => { blur(); removeEventListener('keydown', onKey, true); removeEventListener('keyup', onKey, true); removeEventListener('blur', blur) }
  }, [live]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- acoes rapidas (painel inicial, arquivos, avisos)
  const pasteText = (text, enter = false) => {
    // Senha do Windows: digitada, sem passar pela area de transferencia nem pelo historico.
    if (client.pcState !== 'ok') { client.sendText(text); if (enter) tap(VK.ENTER); return setPanel(null) }
    client.sendClip(text)
    setTimeout(() => { combo([VK.CTRL, VK.V]); if (enter) setTimeout(() => tap(VK.ENTER), 120) }, 120)
    setPanel(null)
  }
  const pasteFiles = async (paths) => {
    try { await client.rpc('clipfiles', { paths }); combo([VK.CTRL, VK.V]); setPanel(null) } catch (e) { say(e.message) }
  }
  const fetchCopied = async (kind) => {
    try {
      const got = kind === 'image' ? { files: [await client.rpc('clipimage')] } : await client.rpc('clip')
      if (got?.files?.length) { void client.transfers.download(got.files); say(got.files.length === 1 ? got.files[0].name : got.files.length + ' arquivos', { label: 'Ver', run: () => setPanel('transfers') }) }
      else if (got?.image) await fetchCopied('image')
      else say('Nada selecionado')
    } catch (e) { say(e.message) }
  }
  const actions = {
    pasteText, pasteFiles,
    paste: async () => { const text = await readClipboard(); if (text) pasteText(text); else setPanel('clip') },
    // Com a copia automatica o texto chega sozinho; sem ela, pede.
    copy: () => { combo([VK.CTRL, VK.C]); if (!desk || !pref('remoteSync')) setTimeout(() => ctl({ t: 'getclip' }), 300); setPanel(null) },
    grab: () => { combo([VK.CTRL, VK.C]); setTimeout(() => fetchCopied('files'), 450) },
    send: async () => {
      const files = await pickFiles()
      if (files.length) void upload(files)
    },
    shot: () => {
      const source = client.secureView ? guard.current : onCanvas ? canvas.current : video.current, out = document.createElement('canvas')
      out.width = dims.current?.w || source.videoWidth; out.height = dims.current?.h || source.videoHeight
      out.getContext('2d').drawImage(source, 0, 0)
      const name = `Tela ${stamp()}.png`
      out.toBlob(async (blob) => {
        try { const saved = await saveImage(blob, name); say('Foto salva', canShare(saved) ? { label: 'Compartilhar', run: () => shareFile(saved, name) } : null) } catch (e) { say(e.message) }
      }, 'image/png')
      setPanel(null)
    },
    rotate: () => { const on = !turned; setTurned(on); void rotate(on); setPanel(null) },
  }
  const upload = async (files) => {
    setPanel(null)
    say(files.length === 1 ? 'Enviando ' + files[0].name : `Enviando ${files.length} arquivos`)
    const done = await client.transfers.upload(files)
    if (done.length) say(done.length === 1 ? 'No PC: ' + done[0].remote.name : done.length + ' arquivos no PC', { label: 'Colar', run: () => pasteFiles(done.map((i) => i.remote.path)) })
  }

  // ---- avisos do PC
  const onEvent = useRef(null)
  onEvent.current = async (e) => {
    if (e.t === 'clip') {
      if (e.auto) { if (await writeClipboard(e.text)) say('Copiado do PC') } else if (panel !== 'clip') { await writeClipboard(e.text); say('Copiado do PC') }
    } else if (e.t === 'copied') say(e.kind === 'image' ? 'Imagem copiada no PC' : e.count === 1 ? 'Arquivo copiado no PC' : e.count + ' arquivos copiados no PC', { label: 'Baixar', run: () => fetchCopied(e.kind) })
    else if (e.t === 'push') say(e.files.length === 1 ? 'Do PC: ' + e.files[0].name : `Do PC: ${e.files.length} arquivos`, { label: 'Ver', run: () => setPanel('transfers') })
    else if (e.t === 'edit' && !fine) {
      if (e.on && typing) reveal(e.x, e.y)
      else if (e.on && !panel && pref('remoteAutoKeys') && performance.now() - tapAt.current < TAP_FOCUS_MS) openKeyboard(true)
      else if (!e.on && typing && auto.current) closeKeyboard()
    } else if (e.t === 'shared') void upload(e.files)
    else if (e.t === 'notice') say(e.text)
    else if (e.t === 'secure') {
      try {
        const image = await createImageBitmap(e.image), el = guard.current
        if (el && client.secureView) {
          const fresh = dims.current?.w !== e.width || dims.current?.h !== e.height || el.width !== e.width
          if (fresh) { el.width = e.width; el.height = e.height; dims.current = { w: e.width, h: e.height } }
          el.getContext('2d', { alpha: false }).drawImage(image, 0, 0)
          if (fresh) { setShown(true); apply(tf.current) }
        }
        image.close()
      } finally { e.drawn() }
    }
  }
  useEffect(() => client.onEvent((e) => void onEvent.current(e)), [client])
  // Primeira vez: onde ver os gestos.
  useEffect(() => {
    if (!shown || fine || pref('remoteHinted')) return
    const t = setTimeout(() => { setPref('remoteHinted', true); say('Conheça os gestos', { label: 'Ver', run: () => setPanel('gestures') }) }, 1500)
    return () => clearTimeout(t)
  }, [shown, fine, say])

  // Tela protegida entrou ou saiu: a vista volta ao tamanho da imagem da vez.
  useEffect(() => {
    if (c.secureView) { cursor.current.known = true; if (cursor.current.k === 'none') cursor.current.k = 'arrow' } else if (plainDims.current) dims.current = plainDims.current
    apply({ s: 1, x: 0, y: 0 })
  }, [c.secureView]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- paineis
  const [full, setFull] = useState(client.videoHidden)
  const covered = !!panel && !wide && full && !fine
  // Folha inteira por cima: o PC para o video e a banda fica para os arquivos.
  useEffect(() => { if (desk || client.videoHidden) client.setVideo(!covered) }, [covered, desk, client])
  useEffect(() => { if (!panel) setFull(false) }, [panel])
  const memory = useRef({})
  const s = {
    client, c, desk, fine, turned, combo, key, toast: say, act: actions, memory: memory.current, back: panelBack,
    open: (name) => { kbd.current?.blur(); setPanel(name) }, close: () => setPanel(null),
  }
  const View = panel && VIEWS[panel]
  const toggle = (name) => { kbd.current?.blur(); setPanel((p) => (p === name || (name === 'home' && p && p !== 'files' && p !== 'transfers' && p !== 'windows') || (name === 'files' && p === 'transfers') ? null : name)) }
  const files = transferSum(useTransfers(client))
  const screens = c.info?.screens ?? c.target?.screens ?? []
  const allowed = c.adminOn && !c.adminNote // este celular responde ao Windows
  const blocked = live && !allowed && { admin: ['Janela de administrador', <ShieldAlert size={14}/>], secure: ['Windows bloqueado ou perguntando', <Lock size={14}/>] }[c.pcState]
  const tab = { home: 'home', files: 'files', transfers: 'files', windows: 'windows' }[panel] ?? (panel ? 'home' : null)

  return <div className={'rc-session' + (chrome ? '' : ' is-bare') + (fine ? ' is-fine' : '') + (wide ? ' is-wide' : ' is-tall') + (typing ? ' is-typing' : '') + (shown ? '' : live ? ' is-opening' : ' is-connecting')} style={{ '--kb': kb + 'px' }}>
    <div ref={stage} className={'rc-stage mode-' + mode} tabIndex={-1} aria-label="Tela do PC">
      <i className="rc-pad" aria-hidden="true"/>
      <div ref={view} className={'rc-view' + (onCanvas ? ' on-canvas' : '') + (c.secureView ? ' is-guarded' : '')}>
        <canvas ref={canvas}/>
        <canvas ref={guard} className="rc-guard"/>
        <video ref={video} poster={BLANK} autoPlay playsInline muted={!c.info?.audio} onLoadedData={() => { if (!onCanvas) setShown(true) }}/>
      </div>
      <svg ref={curEl} className="rc-cursor" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path ref={curPath} d={ARROW}/></svg>
      <div className={'rc-wait' + (shown ? ' is-over' : '') + (live && shown ? ' is-gone' : '')} role="status" aria-hidden={live && shown}>
        <div className="rc-wait-card"><Seeker/><b>{c.target?.name}</b><small>{c.state === 'reconnecting' ? 'Reconectando' : live ? 'Abrindo a tela' : 'Conectando'}</small></div>
      </div>
    </div>

    <textarea ref={kbd} className="rc-kbd" aria-label="Teclado" autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="send"
      onInput={onType} onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false; onType() }} onBlur={onKbdBlur}/>

    <div className="rc-hud" ref={hud}>
      <span className="rc-stat mono" data-tip="Dados desta sessão"><Signal size={12}/>{c.stats?.rtt != null ? c.stats.rtt + ' ms' : '…'}<i/>{fmtMbps(c.stats?.mbps ?? 0)}<i/>{fmtMB(c.stats?.bytes ?? 0)}</span>
      <span className="rc-hud-right">
        {files.count > 0 && <button className="rc-chip is-files mono" style={{ '--v': files.part }} aria-label="Transferências" onClick={() => s.open('transfers')}>{Math.round(files.part * 100)}%</button>}
        {screens.length > 1 && <button className="rc-chip mono" aria-label="Trocar de tela" onClick={() => { const i = screens.findIndex((x) => x.sourceId === c.info?.screen); client.setScreen(screens[(i + 1) % screens.length].sourceId); buzz() }}><Monitor size={15}/>{screens.findIndex((x) => x.sourceId === c.info?.screen) + 1}</button>}
        {!fine && <button className="rc-chip" aria-label={zoomed ? 'Tirar zoom' : 'Ampliar'} onClick={() => { before.current = null; if (zoomed) resetZoom(); else { const p = cursor.current; zoomTo(centered(p.x, p.y, wide ? 1.8 : 2.4)) } }}>{zoomed ? <ZoomOut size={16}/> : <ZoomIn size={16}/>}</button>}
      </span>
    </div>
    {blocked && !panel && <div className="rc-banner" role="status">{blocked[1]}<span>{blocked[0]}</span>{c.caps?.includes('admin') && <button onClick={() => s.open('admin')}>Ativar</button>}</div>}

    {zoomed && !fine && !typing && !panel && <div className="rc-map" ref={map} aria-hidden="true" onPointerDown={onMap} onPointerMove={onMap}><canvas/><i/></div>}
    {buttons && !fine && !typing && !panel && <MouseButtons client={client} settle={() => { const p = cursor.current; if (overlay() && p.known) client.sendPos(p.x, p.y) }}/>}
    {typing && !fine && <KeyBar mods={mods} onMod={toggleMod} onKey={(vk) => { tap(vk); buzz(5) }} onUp={() => spent()} onHide={closeKeyboard}/>}

    {View && <Sheet title={PANELS[panel]} side={wide} start={TALL.has(panel) ? 'full' : 'half'} onSize={(v) => setFull(v === 'full')} onClose={() => setPanel((p) => (p === panel ? null : p))}
      onBack={UP[panel] ? () => setPanel(UP[panel]) : null}><View key={panel} s={s}/></Sheet>}

    {toast && <div className="rc-toast" key={toast.id} role="status"><span>{toast.text}</span>{toast.action && <button onClick={() => { setToast(null); toast.action.run() }}>{toast.action.label}</button>}</div>}

    <nav className="rc-toolbar" aria-label="Controles">
      {!fine && <button aria-label={mode === 'pad' ? 'Touchpad' : 'Toque direto'} data-tip={mode === 'pad' ? 'Touchpad' : 'Toque direto'}
        onClick={() => { setTouchMode(mode === 'pad' ? 'touch' : 'pad'); say(mode === 'pad' ? 'Toque direto' : 'Touchpad') }}>{mode === 'pad' ? <MousePointer2 size={20}/> : <Hand size={20}/>}</button>}
      {!fine && <button aria-label="Teclado" data-tip="Teclado" onPointerDown={(e) => e.preventDefault()} onClick={() => openKeyboard()}><Keyboard size={20}/></button>}
      {desk && <button className={tab === 'windows' ? 'is-on' : ''} aria-label="Janelas" data-tip="Janelas" onClick={() => toggle('windows')}><AppWindow size={20}/></button>}
      {desk && <button className={tab === 'files' ? 'is-on' : ''} aria-label="Arquivos" data-tip="Arquivos" onClick={() => toggle('files')}><FolderOpen size={20}/></button>}
      <button className={tab === 'home' ? 'is-on' : ''} aria-label="Painel" data-tip="Painel" onClick={() => toggle('home')}><LayoutGrid size={20}/></button>
      <button className="rc-end" aria-label="Desconectar" data-tip="Desconectar" onClick={() => client.disconnect()}><X size={20}/></button>
    </nav>
    {!chrome && <button className="rc-reveal" aria-label="Mostrar controles" onClick={() => setChrome(true)}><i/></button>}
  </div>
}

// ---------------------------------------------------------------- teclas acima do teclado do celular
const MODS = [['Ctrl', VK.CTRL], ['Alt', VK.ALT], ['Shift', VK.SHIFT], ['Win', VK.WIN]]
const NAV = [['Esquerda', VK.LEFT, <ArrowLeft size={16}/>], ['Cima', VK.UP, <ArrowUp size={16}/>], ['Baixo', VK.DOWN, <ArrowDown size={16}/>], ['Direita', VK.RIGHT, <ArrowRight size={16}/>],
  ['Del', VK.DEL], ['Home', VK.HOME], ['End', VK.END], ['PgUp', VK.PGUP], ['PgDn', VK.PGDN], ['Ins', VK.INS], ['PrtSc', VK.PRINT]]
const FN = Array.from({ length: 12 }, (_, i) => ['F' + (i + 1), 0x70 + i])

function KeyBar({ mods, onMod, onKey, onUp, onHide }) {
  const [fn, setFn] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  // Segurar repete, como num teclado de verdade. preventDefault: o toque nao tira o foco e o teclado fica aberto.
  const hold = (vk) => ({
    onPointerDown: (e) => {
      e.preventDefault()
      onKey(vk)
      const again = () => { onKey(vk); timer.current = setTimeout(again, 45) }
      clearTimeout(timer.current)
      timer.current = setTimeout(again, 380)
    },
    onPointerUp: () => { clearTimeout(timer.current); onUp() },
    onPointerCancel: () => { clearTimeout(timer.current); onUp() },
    onPointerLeave: () => clearTimeout(timer.current),
  })
  const plain = { onPointerDown: (e) => e.preventDefault() }
  return <div className="rc-keys" role="toolbar" aria-label="Teclas">
    <div>
      <button {...hold(VK.ESC)}>Esc</button>
      <button {...hold(VK.TAB)}>Tab</button>
      {MODS.map(([label, vk]) => <button key={label} aria-pressed={!!mods[vk]} className={mods[vk] === 2 ? 'is-on is-locked' : mods[vk] ? 'is-on' : ''} {...plain} onClick={() => onMod(vk)}>{label}</button>)}
      <button className={fn ? 'is-on' : ''} aria-pressed={fn} {...plain} onClick={() => setFn(!fn)}>Fn</button>
      <button aria-label="Fechar teclado" {...plain} onClick={onHide}><KeyboardOff size={17}/></button>
    </div>
    <div className="is-scroll">{(fn ? FN : NAV).map(([label, vk, icon]) => <button key={label} aria-label={label} {...hold(vk)}>{icon ?? label}</button>)}</div>
  </div>
}

// ---------------------------------------------------------------- botoes do mouse (segurar para arrastar com o outro dedo)
function MouseButtons({ client, settle }) {
  const [down, setDown] = useState({})
  const held = useRef(down)
  const set = (b, d) => { if (!!held.current[b] === d) return; settle(); client.sendCtl({ t: 'btn', b, d: d ? 1 : 0 }); held.current = { ...held.current, [b]: d }; setDown(held.current); if (d) buzz() }
  useEffect(() => () => { for (const [b, d] of Object.entries(held.current)) if (d) client.sendCtl({ t: 'btn', b: Number(b), d: 0 }) }, [client])
  return <div className="rc-buttons">{[[0, 'Botão esquerdo'], [2, 'Botão do meio'], [1, 'Botão direito']].map(([b, label]) => <button key={b} aria-label={label} className={down[b] ? 'is-on' : ''}
    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); set(b, true) }} onPointerUp={() => set(b, false)} onPointerCancel={() => set(b, false)}/>)}</div>
}
