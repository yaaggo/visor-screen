import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardCopy, ClipboardPaste, Command, Hand, Keyboard, Loader2, Lock, Maximize,
  Monitor, MonitorSmartphone, MousePointer2, Pause, ShieldCheck, Signal, SkipBack, SkipForward, Smartphone, Trash2,
  Volume1, Volume2, VolumeX, X, ZoomOut,
} from 'lucide-react'
import { supabase } from '../lib/supabase.js'
import { desktop } from '../lib/env.js'
import { QUALITIES, RemoteClient, VK, codeToVk, defaultQuality, estimateMBh, quality, renderLowLatency } from '../lib/remote.js'
import { Segmented } from './ui.jsx'

// Controle remoto do proprio PC (mesma conta). Lista os PCs com o Visor aberto e "Permitir" ligado;
// a sessao ocupa a tela toda: touchpad ou toque direto, pinça para zoom, teclado, atalhos, midia e area de transferencia.
const fmtMB = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2).replace('.', ',') + ' GB' : (b / 1e6).toFixed(b >= 1e8 ? 0 : 1).replace('.', ',') + ' MB')
const fmtMbps = (m) => (m >= 10 ? Math.round(m) : m.toFixed(1).replace('.', ',')) + ' Mb/s'
const fmtGB = (mb) => (mb >= 1000 ? (mb / 1000).toFixed(1).replace('.', ',') + ' GB/h' : mb + ' MB/h')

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

function Switch({ on, label, onChange, disabled }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
    className={'rc-switch' + (on ? ' is-on' : '')} onClick={() => onChange(!on)}><i/></button>
}

export default function RemotePage({ profile, host, onBack, bus = null }) {
  const clientRef = useRef(null)
  const [c, setC] = useState({ hosts: [], state: 'idle', status: null })
  const [q, setQ] = useState(defaultQuality)

  useEffect(() => {
    const client = new RemoteClient({ supabase, uid: profile.id, onChange: setC, bus })
    clientRef.current = client
    if (import.meta.env.DEV) window.__remote = client
    client.start()
    return () => client.stop()
  }, [profile.id])

  const client = clientRef.current
  const inSession = ['connecting', 'live'].includes(c.state)
  const asking = ['asking', 'pending'].includes(c.state)
  const notice = { denied: 'Recusado no PC', busy: 'PC em uso', lost: 'Conexão encerrada', failed: 'Sem conexão' }[c.state]

  return <section className="server-hub remote-hub" aria-label="Controle remoto">
    <header className="hub-titlebar rc-bar">
      <div className="rc-tools">
        <button className="rc-icon" aria-label="Voltar ao deck" data-tip="Deck" onClick={onBack}><ArrowLeft size={17}/></button>
        <span className="rc-title"><MonitorSmartphone size={16} strokeWidth={1.8}/>Remoto</span>
      </div>
    </header>

    <div className="rc-body">
      {c.status === 'CHANNEL_ERROR' && <p className="rc-denied" role="alert"><ShieldCheck size={15}/>Sem acesso</p>}

      <div className="rc-group">
        <span className="rc-label">Computadores</span>
        {c.hosts.length ? <ul className="rc-hosts">
          {c.hosts.map((h, i) => <li key={h.key} style={{ '--i': i }}>
            <button className="rc-host" disabled={h.busy && c.target?.hostId !== h.hostId || asking}
              onClick={() => client.connect(h, { quality: q })}>
              <span className="rc-host-icon"><Monitor size={20} strokeWidth={1.6}/></span>
              <span className="rc-host-text"><b>{h.name}</b><small>{h.busy ? 'em uso' : `${h.screens?.length || 1} ${h.screens?.length > 1 ? 'telas' : 'tela'}`}</small></span>
              <span className="rc-host-go"><ArrowRight size={17}/></span>
            </button>
          </li>)}
        </ul> : <div className="rc-empty"><Monitor size={26} strokeWidth={1.4}/><span>Nenhum PC online</span></div>}
      </div>

      <div className="rc-group">
        <span className="rc-label">Qualidade</span>
        <Segmented size="sm" label="Qualidade" value={q} onChange={(v) => { setQ(v); localStorage.setItem('visor.remoteQuality', v) }}
          options={QUALITIES.map((x) => ({ value: x.id, text: x.label, tip: `${x.height}p ${x.fps} fps` }))}/>
        <span className="rc-estimate mono" data-tip="Teto por hora; tela parada gasta menos"><Signal size={12}/>até {fmtGB(estimateMBh(quality(q)))}</span>
      </div>

      {host?.can && <HostCard host={host}/>}
    </div>

    {(asking || notice) && createPortal(<div className="rc-ask" role="dialog" aria-label="Conectando">
      <div className="rc-ask-card">
        {c.state === 'asking' && <><Loader2 className="rc-spin" size={22}/><span>{c.target?.name}</span></>}
        {c.state === 'pending' && <><ShieldCheck size={22}/><span>Aprove no PC</span><b className="rc-code mono">{c.code}</b></>}
        {notice && <><X size={22}/><span>{notice}</span></>}
        <button className="rc-ask-close" onClick={() => client.disconnect()}>{notice ? 'Ok' : 'Cancelar'}</button>
      </div>
    </div>, document.body)}

    {inSession && createPortal(<RemoteSession client={client} c={c}/>, document.body)}
  </section>
}

function HostCard({ host }) {
  const s = host.snap
  return <div className="rc-group rc-this">
    <span className="rc-label">Este PC</span>
    <div className="rc-row">
      <span className="rc-host-icon"><Monitor size={20} strokeWidth={1.6}/></span>
      <span className="rc-host-text"><b>Permitir controle</b><small>{!host.available ? 'indisponível' : !host.enabled ? 'desligado' : s?.session ? s.session.name : s?.status === 'SUBSCRIBED' ? 'aguardando' : 'conectando'}</small></span>
      <Switch on={host.enabled} label="Permitir controle deste PC" disabled={!host.available} onChange={host.setEnabled}/>
    </div>
    {host.enabled && s?.trusted?.length > 0 && <ul className="rc-devices">
      {s.trusted.map((t) => <li key={t.device}>
        <Smartphone size={15}/><span>{t.name}</span>
        <button className="rc-icon" aria-label={`Remover ${t.name}`} data-tip="Remover" onClick={() => host.forget(t.device)}><Trash2 size={14}/></button>
      </li>)}
    </ul>}
  </div>
}

// ---------------------------------------------------------------- sessao
const TAP_MS = 230, SLOP = 9, LONG_MS = 520
let popBack = 0
const SHORTCUTS = [
  ['Esc', [VK.ESC]], ['Tab', [VK.TAB]], ['Alt Tab', [VK.ALT, VK.TAB]], ['Win', [VK.WIN]],
  ['Área de trabalho', [VK.WIN, VK.D]], ['Explorador', [VK.WIN, VK.E]], ['Gerenciador', [VK.CTRL, VK.SHIFT, VK.ESC]], ['Fechar', [VK.ALT, VK.F4]],
  ['Copiar', [VK.CTRL, VK.C]], ['Colar', [VK.CTRL, VK.V]], ['Recortar', [VK.CTRL, VK.X]], ['Desfazer', [VK.CTRL, VK.Z]],
  ['Tudo', [VK.CTRL, VK.A]], ['Salvar', [VK.CTRL, VK.S]], ['Print', [VK.WIN, VK.SHIFT, VK.S]], ['F5', [VK.F5]],
  ['F11', [VK.F11]], ['Nova aba', [VK.CTRL, VK.T]], ['Del', [VK.DEL]], ['Enter', [VK.ENTER]],
]
const MODS = [['Ctrl', VK.CTRL], ['Alt', VK.ALT], ['Shift', VK.SHIFT], ['Win', VK.WIN]]

function RemoteSession({ client, c }) {
  const stage = useRef(null)
  const view = useRef(null)
  const video = useRef(null)
  const canvas = useRef(null)
  const curEl = useRef(null)
  const curPath = useRef(null)
  const dims = useRef(null) // tamanho do quadro quando desenhado no canvas
  const pc = useRef({ x: 0.5, y: 0.5, k: 'arrow', local: 0 }) // cursor previsto (normalizado)
  const kbd = useRef(null)
  const tf = useRef({ s: 1, x: 0, y: 0 })
  const fineDevice = desktop || matchMedia('(pointer: fine)').matches
  const [mode, setMode] = useState(() => fineDevice ? 'mouse' : (localStorage.getItem('visor.remoteMode') === 'touch' ? 'touch' : 'pad'))
  const [sheet, setSheet] = useState(null) // keys | media | more | clip
  const [typing, setTyping] = useState(false)
  const [mods, setMods] = useState([])
  const [zoomed, setZoomed] = useState(false)
  const [chrome, setChrome] = useState(true)
  const [kb, setKb] = useState(0)
  const [clipText, setClipText] = useState('')
  const fine = mode === 'mouse'
  const live = c.state === 'live' && c.stream

  useEffect(() => { if (video.current && c.stream && video.current.srcObject !== c.stream) video.current.srcObject = c.stream }, [c.stream])
  // Video no canvas de baixa latencia; o <video> fica so para o som (ou como reserva sem MediaStreamTrackProcessor).
  const [onCanvas, setOnCanvas] = useState(false)
  useEffect(() => {
    if (!c.stream || !canvas.current) return
    const stop = renderLowLatency(c.stream, canvas.current, (w, h) => { dims.current = { w, h }; placeCursor() })
    setOnCanvas(!!stop)
    return () => { stop?.(); dims.current = null }
  }, [c.stream]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!fineDevice) localStorage.setItem('visor.remoteMode', mode) }, [mode, fineDevice])
  useEffect(() => { if (c.clip) setClipText(c.clip.text) }, [c.clip])

  // Tela cheia, tela sempre acesa e teclado virtual (visualViewport) enquanto a sessao esta aberta.
  useEffect(() => {
    document.body.classList.add('rc-open')
    let lock = null
    navigator.wakeLock?.request('screen').then((l) => { lock = l }).catch(() => {})
    // App Android: ponte nativa (MainActivity.java); navegador: Fullscreen API.
    const app = window.VisorNative
    app?.keepAwake(true)
    if (app) app.immersive(true)
    else if (!desktop && matchMedia('(pointer: coarse)').matches) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {})
    const vv = window.visualViewport
    const onVv = () => setKb(vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0)
    vv?.addEventListener('resize', onVv)
    vv?.addEventListener('scroll', onVv)
    return () => {
      document.body.classList.remove('rc-open')
      lock?.release().catch(() => {})
      app?.keepAwake(false)
      app?.immersive(false)
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
      vv?.removeEventListener('resize', onVv)
      vv?.removeEventListener('scroll', onVv)
    }
  }, [])

  // Voltar (botao do Android, gesto ou navegador): fecha o painel aberto ou encerra a sessao, sem sair da pagina.
  const sheetRef = useRef(null)
  sheetRef.current = sheet
  useEffect(() => {
    // StrictMode (dev) desmonta e remonta: o "voltar" da limpeza espera um tique e e cancelado se remontar.
    if (popBack) { clearTimeout(popBack); popBack = 0 } else history.pushState({ rc: true }, '')
    const onPop = () => {
      if (sheetRef.current || document.activeElement === kbd.current) {
        setSheet(null); kbd.current?.blur(); history.pushState({ rc: true }, ''); return
      }
      client.disconnect()
    }
    addEventListener('popstate', onPop)
    // App Android: o botao voltar chama isto (MainActivity.java) antes de mexer no historico.
    window.__visorBack = () => {
      if (sheetRef.current || document.activeElement === kbd.current) { setSheet(null); kbd.current?.blur() } else client.disconnect()
      return true
    }
    return () => {
      removeEventListener('popstate', onPop)
      delete window.__visorBack
      popBack = setTimeout(() => { popBack = 0; if (history.state?.rc) history.back() }, 60)
    }
  }, [client])

  // ---- geometria: ponto na tela do aparelho -> coordenada normalizada no PC
  const geo = () => {
    const el = stage.current, v = video.current
    const W = el.clientWidth, H = el.clientHeight
    const vw = dims.current?.w || v?.videoWidth || 16, vh = dims.current?.h || v?.videoHeight || 9
    const f = Math.min(W / vw, H / vh)
    return { W, H, dw: vw * f, dh: vh * f, ox: (W - vw * f) / 2, oy: (H - vh * f) / 2 }
  }
  const toNorm = (clientX, clientY) => {
    const r = stage.current.getBoundingClientRect(), g = geo(), t = tf.current
    const cx = (clientX - r.left - t.x) / t.s, cy = (clientY - r.top - t.y) / t.s
    return { x: Math.max(0, Math.min(1, (cx - g.ox) / g.dw)), y: Math.max(0, Math.min(1, (cy - g.oy) / g.dh)), inside: cx >= g.ox && cx <= g.ox + g.dw && cy >= g.oy && cy <= g.oy + g.dh }
  }
  const apply = (next) => {
    const g = geo()
    const s = Math.max(1, Math.min(5, next.s))
    const x = Math.min(0, Math.max(g.W - g.W * s, next.x)), y = Math.min(0, Math.max(g.H - g.H * s, next.y))
    tf.current = { s, x, y }
    if (view.current) view.current.style.transform = `translate(${x}px,${y}px) scale(${s})`
    placeCursor()
    const z = s > 1.02
    setZoomed((p) => (p === z ? p : z))
  }
  const resetZoom = () => apply({ s: 1, x: 0, y: 0 })

  // ---- cursor: desenhado aqui com a posicao prevista (o que o dedo mandou) e corrigido pelo PC quando o dedo para.
  // Com zoom, a vista acompanha o cursor (margem de 18%).
  const infoRef = useRef(c.info)
  infoRef.current = c.info
  const overlay = () => infoRef.current?.cursor === 'overlay'
  const placeCursor = (follow = false) => {
    const el = curEl.current, p = pc.current
    if (!el || !stage.current) return
    const show = overlay() && modeRef.current !== 'mouse' && p.k !== 'none' && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1
    if (!show) { el.style.opacity = '0'; return }
    const g = geo()
    let t = tf.current
    if (follow && t.s > 1.02) {
      const px = t.x + t.s * (g.ox + p.x * g.dw), py = t.y + t.s * (g.oy + p.y * g.dh)
      const mx = g.W * 0.18, my = g.H * 0.18
      let { x, y } = t
      if (px < mx) x += mx - px; else if (px > g.W - mx) x -= px - (g.W - mx)
      if (py < my) y += my - py; else if (py > g.H - my) y -= py - (g.H - my)
      if (x !== t.x || y !== t.y) { apply({ s: t.s, x, y }); t = tf.current }
    }
    const [d, hx, hy] = CURSORS[p.k] ?? CURSORS.arrow
    if (curPath.current.getAttribute('d') !== d) curPath.current.setAttribute('d', d)
    const sx = t.x + t.s * (g.ox + p.x * g.dw) - hx, sy = t.y + t.s * (g.oy + p.y * g.dh) - hy
    el.style.opacity = '1'
    el.style.transform = `translate3d(${sx}px,${sy}px,0)`
  }
  const modeRef = useRef(mode)
  modeRef.current = mode
  useEffect(() => client.onCursor((cur) => {
    const p = pc.current
    p.k = cur.k ?? p.k
    // Enquanto o dedo move, a previsao manda (a posicao do PC chega atrasada e puxaria o cursor para tras).
    if (performance.now() - p.local > 160) { p.x = cur.x; p.y = cur.y }
    if (modeRef.current === 'mouse' && overlay() && stage.current) stage.current.style.cursor = CSS_CURSOR[p.k] ?? 'default'
    placeCursor(true)
  }), [client, c.info?.cursor]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (stage.current) stage.current.style.cursor = mode === 'mouse' && overlay() ? (CSS_CURSOR[pc.current.k] ?? 'default') : ''; placeCursor() }, [mode, c.info?.cursor]) // eslint-disable-line react-hooks/exhaustive-deps
  // Move o cursor previsto e devolve a posicao normalizada para mandar ao PC.
  const predict = (x, y) => {
    const p = pc.current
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
  const move = (m) => client.sendMove(m)
  const combo = (vks) => { ctl({ t: 'combo', vks }); navigator.vibrate?.(8) }
  const key = (vk) => combo([vk])

  // Modificadores fixos (barra de teclas): ficam apertados ate tocar de novo.
  const modsRef = useRef([])
  modsRef.current = mods
  const toggleMod = (vk) => {
    const on = !mods.includes(vk)
    ctl({ t: 'key', vk, d: on ? 1 : 0 })
    setMods(on ? [...mods, vk] : mods.filter((x) => x !== vk))
  }
  useEffect(() => () => { for (const vk of modsRef.current) client.sendCtl({ t: 'key', vk, d: 0 }) }, [client])

  // ---- gestos de toque (touchpad / toque direto) e mouse (computador)
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const pts = new Map()
    let g = null // gesto atual
    let lastTap = 0, lastTapPos = null
    let acc = { x: 0, y: 0, w: 0 }, raf = 0, pendingPos = null
    const flush = () => {
      raf = 0
      if (acc.x || acc.y) {
        if (overlay()) {
          // Posicao absoluta a partir do cursor previsto: o cursor desenhado aqui ja esta onde o PC vai ficar.
          const sp = screenPx(), p = pc.current
          const n = predict(p.x + acc.x / sp.w, p.y + acc.y / sp.h)
          acc.x = 0; acc.y = 0
          move({ t: 'pos', x: n.x, y: n.y })
        } else { const dx = Math.trunc(acc.x), dy = Math.trunc(acc.y); if (dx || dy) { move({ t: 'rel', dx, dy }); acc.x -= dx; acc.y -= dy } }
      }
      if (Math.abs(acc.w) >= 1) { const w = Math.trunc(acc.w); ctl({ t: 'wheel', dy: w, dx: 0 }); acc.w -= w }
      if (pendingPos) { if (modeRef.current === 'touch') predict(pendingPos.x, pendingPos.y); move({ t: 'pos', x: pendingPos.x, y: pendingPos.y }); pendingPos = null }
    }
    const schedule = () => { if (!raf) raf = requestAnimationFrame(flush) }
    const sensitivity = () => Number(localStorage.getItem('visor.remoteSpeed') || 1.6)
    const center = () => { let x = 0, y = 0; for (const p of pts.values()) { x += p.x; y += p.y } return { x: x / pts.size, y: y / pts.size } }
    const spread = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) }

    const down = (e) => {
      if (e.pointerType === 'mouse') {
        if (!live) return
        e.preventDefault()
        el.focus({ preventScroll: true })
        const n = toNorm(e.clientX, e.clientY)
        const b = { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4 }[e.button] ?? 0
        ctl({ t: 'pos', x: n.x, y: n.y }); ctl({ t: 'btn', b, d: 1 })
        el.setPointerCapture(e.pointerId)
        return
      }
      el.setPointerCapture(e.pointerId)
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY })
      const now = performance.now()
      if (pts.size === 1) {
        const armed = mode === 'pad' && now - lastTap < 320 && lastTapPos && Math.hypot(e.clientX - lastTapPos.x, e.clientY - lastTapPos.y) < 40
        g = { kind: 'one', t0: now, moved: false, armed, dragging: false, x: e.clientX, y: e.clientY, n: toNorm(e.clientX, e.clientY) }
        clearTimeout(g.long)
        g.long = setTimeout(() => {
          if (!g || g.kind !== 'one' || g.moved || g.dragging) return
          if (mode === 'touch') ctl({ t: 'click', b: 1, x: g.n.x, y: g.n.y }); else ctl({ t: 'click', b: 1 })
          navigator.vibrate?.(18)
          g.kind = 'done'
        }, LONG_MS)
      } else if (pts.size === 2) {
        if (g?.dragging) ctl({ t: 'btn', b: 0, d: 0 })
        clearTimeout(g?.long)
        const ct = center()
        g = { kind: 'two', t0: g?.t0 ?? now, decided: null, d0: spread(), c0: ct, c: ct, s0: tf.current.s, x0: tf.current.x, y0: tf.current.y, moved: false }
      } else if (pts.size === 3) {
        clearTimeout(g?.long)
        g = { kind: 'three', t0: g?.t0 ?? now, c: center(), moved: false }
      }
    }

    const moveEv = (e) => {
      if (e.pointerType === 'mouse') {
        if (!live) return
        const n = toNorm(e.clientX, e.clientY)
        if (!n.inside && !el.hasPointerCapture(e.pointerId)) return
        pendingPos = n; schedule()
        return
      }
      const p = pts.get(e.pointerId)
      if (!p || !g) return
      const dx = e.clientX - p.x, dy = e.clientY - p.y
      p.x = e.clientX; p.y = e.clientY
      if (g.kind === 'one') {
        if (!g.moved && Math.hypot(e.clientX - p.x0, e.clientY - p.y0) < SLOP) return
        if (!g.moved) {
          g.moved = true
          clearTimeout(g.long)
          if (mode === 'touch') { predict(g.n.x, g.n.y); ctl({ t: 'pos', x: g.n.x, y: g.n.y }); ctl({ t: 'btn', b: 0, d: 1 }); g.dragging = true }
          else if (g.armed) { ctl({ t: 'btn', b: 0, d: 1 }); g.dragging = true; navigator.vibrate?.(10) }
        }
        if (mode === 'touch') { pendingPos = toNorm(e.clientX, e.clientY); schedule() }
        else {
          // Aceleracao: movimentos rapidos andam mais (como um touchpad).
          const v = Math.hypot(dx, dy)
          const k = sensitivity() * (1 + Math.min(2.5, v / 14)) / tf.current.s
          acc.x += dx * k; acc.y += dy * k; schedule()
        }
      } else if (g.kind === 'two') {
        if (pts.size < 2) return
        const ct = center(), d = spread()
        if (!g.decided) {
          if (Math.abs(d - g.d0) > 26) g.decided = 'pinch'
          else if (Math.hypot(ct.x - g.c0.x, ct.y - g.c0.y) > 10) g.decided = 'scroll'
          else return
          g.moved = true
        }
        if (g.decided === 'pinch') {
          const r = stage.current.getBoundingClientRect()
          const s = Math.max(1, Math.min(5, g.s0 * d / g.d0))
          // ancora: o ponto sob o centro inicial dos dedos acompanha o centro atual
          const ax = (g.c0.x - r.left - g.x0) / g.s0, ay = (g.c0.y - r.top - g.y0) / g.s0
          apply({ s, x: ct.x - r.left - ax * s, y: ct.y - r.top - ay * s })
        } else {
          acc.w += (ct.y - g.c.y) * 3.2
          schedule()
        }
        g.c = ct
      } else if (g.kind === 'three') {
        const ct = center()
        if (!g.moved && Math.hypot(ct.x - g.c.x, ct.y - g.c.y) < SLOP) return
        if (!g.moved) { g.moved = true; g.c = ct }
        const t = tf.current
        apply({ s: t.s, x: t.x + (ct.x - g.c.x), y: t.y + (ct.y - g.c.y) })
        g.c = ct
      }
    }

    const up = (e) => {
      if (e.pointerType === 'mouse') {
        if (!live) return
        const b = { 0: 0, 1: 2, 2: 1, 3: 3, 4: 4 }[e.button] ?? 0
        flush()
        ctl({ t: 'btn', b, d: 0 })
        return
      }
      if (!pts.delete(e.pointerId) || !g) return
      if (pts.size > 0) {
        // Um dedo saiu de um gesto de dois: termina sem virar outro gesto.
        if (g.kind === 'two' || g.kind === 'three') g.ending = true
        return
      }
      const now = performance.now(), quick = now - g.t0 < TAP_MS
      clearTimeout(g.long)
      flush()
      if (g.kind === 'one') {
        if (g.dragging) ctl({ t: 'btn', b: 0, d: 0 })
        else if (!g.moved && quick) {
          if (mode === 'touch') { predict(g.n.x, g.n.y); ctl({ t: 'click', b: 0, x: g.n.x, y: g.n.y }) } else ctl({ t: 'click', b: 0 })
          lastTap = now; lastTapPos = { x: g.x, y: g.y }
        }
      } else if (g.kind === 'two' && !g.moved && now - g.t0 < 320) {
        if (mode === 'touch') { const n = toNorm(g.c0.x, g.c0.y); ctl({ t: 'click', b: 1, x: n.x, y: n.y }) } else ctl({ t: 'click', b: 1 })
        navigator.vibrate?.(12)
      } else if (g.kind === 'three' && !g.moved && now - g.t0 < 360) setChrome((v) => !v)
      g = null
    }
    const cancel = (e) => { if (e.pointerType !== 'mouse') { pts.delete(e.pointerId); if (!pts.size) { if (g?.dragging) ctl({ t: 'btn', b: 0, d: 0 }); clearTimeout(g?.long); g = null } } }
    const wheel = (e) => {
      if (!live) return
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1
      ctl({ t: 'wheel', dy: Math.round(-e.deltaY * unit * 1.2), dx: Math.round(e.deltaX * unit * 1.2) })
    }
    const menu = (e) => e.preventDefault()
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', moveEv)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('contextmenu', menu)
    return () => {
      cancelAnimationFrame(raf)
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', moveEv)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('contextmenu', menu)
    }
  }, [mode, live]) // eslint-disable-line react-hooks/exhaustive-deps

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
    }
    const blur = () => { for (const vk of held) ctl({ t: 'key', vk, d: 0 }); held.clear() }
    addEventListener('keydown', onKey, true)
    addEventListener('keyup', onKey, true)
    addEventListener('blur', blur)
    return () => { blur(); removeEventListener('keydown', onKey, true); removeEventListener('keyup', onKey, true); removeEventListener('blur', blur) }
  }, [live]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- teclado virtual do celular: textarea escondida; compara o texto (funciona com IME/autocorretor)
  const SENT = '​'
  const last = useRef(SENT)
  const composing = useRef(false)
  const onType = () => {
    const el = kbd.current
    const cur = el.value
    let i = 0
    const prev = last.current
    while (i < prev.length && i < cur.length && prev[i] === cur[i]) i++
    const removed = prev.length - i, added = cur.slice(i)
    for (let k = 0; k < removed; k++) ctl({ t: 'key', vk: VK.BACK, d: 1 }), ctl({ t: 'key', vk: VK.BACK, d: 0 })
    added.split('\n').forEach((part, idx) => {
      if (idx > 0) { ctl({ t: 'key', vk: VK.ENTER, d: 1 }); ctl({ t: 'key', vk: VK.ENTER, d: 0 }) }
      const clean = part.replaceAll(SENT, '')
      if (clean) ctl({ t: 'text', s: clean })
    })
    last.current = cur
    if (!composing.current && (cur.length > 120 || cur.includes('\n') || !cur.startsWith(SENT))) { el.value = SENT; last.current = SENT }
  }
  const openKeyboard = () => {
    const el = kbd.current
    if (typing) { el.blur(); setTyping(false); return }
    el.value = SENT; last.current = SENT
    el.focus({ preventScroll: true })
    setTyping(true)
    setSheet(null)
  }

  const q = c.info?.quality ?? client.quality
  const screens = c.info?.screens ?? c.target?.screens ?? []
  const toggleSheet = (name) => setSheet((s) => (s === name ? null : name))

  return <div className={'rc-session' + (chrome ? '' : ' is-bare') + (fine ? ' is-fine' : '')} style={{ '--kb': kb + 'px' }}>
    <div ref={stage} className={'rc-stage mode-' + mode} tabIndex={-1} aria-label="Tela do PC">
      <div ref={view} className={'rc-view' + (onCanvas ? ' on-canvas' : '')}>
        <canvas ref={canvas}/>
        <video ref={video} autoPlay playsInline muted={!c.info?.audio}/>
      </div>
      <svg ref={curEl} className="rc-cursor" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path ref={curPath} d={ARROW}/></svg>
      {!live && <div className="rc-wait"><Loader2 className="rc-spin" size={22}/><span>{c.target?.name}</span></div>}
    </div>

    <textarea ref={kbd} className="rc-kbd" aria-label="Teclado" autoCapitalize="off" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="send"
      onInput={onType} onCompositionStart={() => { composing.current = true }} onCompositionEnd={() => { composing.current = false; onType() }}
      onBlur={() => setTyping(false)}/>

    <div className="rc-hud">
      <span className="rc-stat mono" data-tip="Dados desta sessão"><Signal size={12}/>{fmtMB(c.stats?.bytes ?? 0)}<i/>{fmtMbps(c.stats?.mbps ?? 0)}{c.stats?.rtt != null && <><i/>{c.stats.rtt} ms</>}</span>
      {zoomed && <button className="rc-chip" aria-label="Tirar zoom" onClick={resetZoom}><ZoomOut size={15}/></button>}
    </div>

    {typing && <div className="rc-keys" role="toolbar" aria-label="Teclas">
      {MODS.map(([label, vk]) => <button key={label} className={mods.includes(vk) ? 'is-on' : ''} onPointerDown={(e) => e.preventDefault()} onClick={() => toggleMod(vk)}>{label}</button>)}
      <button onPointerDown={(e) => e.preventDefault()} onClick={() => key(VK.ESC)}>Esc</button>
      <button onPointerDown={(e) => e.preventDefault()} onClick={() => key(VK.TAB)}>Tab</button>
      <button aria-label="Esquerda" onPointerDown={(e) => e.preventDefault()} onClick={() => key(VK.LEFT)}><ArrowLeft size={15}/></button>
      <button aria-label="Cima" onPointerDown={(e) => e.preventDefault()} onClick={() => key(VK.UP)}><ArrowUp size={15}/></button>
      <button aria-label="Baixo" onPointerDown={(e) => e.preventDefault()} onClick={() => key(VK.DOWN)}><ArrowDown size={15}/></button>
      <button aria-label="Direita" onPointerDown={(e) => e.preventDefault()} onClick={() => key(VK.RIGHT)}><ArrowRight size={15}/></button>
      <button onPointerDown={(e) => e.preventDefault()} onClick={() => key(VK.DEL)}>Del</button>
    </div>}

    {sheet && <div className="rc-sheet" role="dialog" aria-label={sheet}>
      {sheet === 'keys' && <div className="rc-grid">
        {SHORTCUTS.map(([label, vks]) => <button key={label} onClick={() => combo(vks)}>{label}</button>)}
      </div>}
      {sheet === 'media' && <div className="rc-media">
        <button aria-label="Anterior" onClick={() => key(VK.PREV)}><SkipBack size={18}/></button>
        <button aria-label="Tocar ou pausar" className="rc-big" onClick={() => key(VK.PLAY)}><Pause size={20}/></button>
        <button aria-label="Próxima" onClick={() => key(VK.NEXT)}><SkipForward size={18}/></button>
        <button aria-label="Diminuir volume" onClick={() => key(VK.VOLDOWN)}><Volume1 size={18}/></button>
        <button aria-label="Mudo" onClick={() => key(VK.MUTE)}><VolumeX size={18}/></button>
        <button aria-label="Aumentar volume" onClick={() => key(VK.VOLUP)}><Volume2 size={18}/></button>
      </div>}
      {sheet === 'clip' && <div className="rc-clip">
        <textarea value={clipText} onChange={(e) => setClipText(e.target.value)} placeholder="Texto" aria-label="Área de transferência"/>
        <div>
          <button data-tip="Pegar do PC" aria-label="Pegar do PC" onClick={() => ctl({ t: 'getclip' })}><ClipboardCopy size={16}/>PC</button>
          <button data-tip="Copiar aqui" aria-label="Copiar aqui" disabled={!clipText} onClick={() => navigator.clipboard?.writeText(clipText).catch(() => {})}><ClipboardCopy size={16}/>Aqui</button>
          <button className="rc-primary" aria-label="Colar no PC" disabled={!clipText} onClick={() => { ctl({ t: 'clip', s: clipText }); setTimeout(() => combo([VK.CTRL, VK.V]), 120); setSheet(null) }}><ClipboardPaste size={16}/>Colar</button>
        </div>
      </div>}
      {sheet === 'more' && <div className="rc-more">
        <Segmented size="sm" label="Qualidade" value={q} onChange={(v) => client.setQuality(v)}
          options={QUALITIES.map((x) => ({ value: x.id, text: x.label, tip: `${x.height}p ${x.fps} fps · até ${fmtGB(estimateMBh(x, c.info?.audio))}` }))}/>
        {screens.length > 1 && <Segmented size="sm" label="Tela" value={c.info?.screen ?? screens[0]?.sourceId} onChange={(v) => client.setScreen(v)}
          options={screens.map((x, i) => ({ value: x.sourceId, icon: <Monitor size={14}/>, text: String(i + 1), tip: x.width ? `${x.width}×${x.height}` : x.name }))}/>}
        <div className="rc-more-row">
          <span><Volume2 size={15}/>Som do PC</span>
          <Switch on={!!c.info?.audio} label="Som do PC" onChange={(on) => client.setAudio(on)}/>
        </div>
        <div className="rc-more-row">
          <span><MousePointer2 size={15}/>Velocidade</span>
          <input type="range" min="0.6" max="3.4" step="0.2" defaultValue={localStorage.getItem('visor.remoteSpeed') || 1.6} aria-label="Velocidade do cursor"
            onChange={(e) => localStorage.setItem('visor.remoteSpeed', e.target.value)}/>
        </div>
        <div className="rc-more-actions">
          <button onClick={() => { ctl({ t: 'lock' }); setSheet(null) }}><Lock size={15}/>Bloquear PC</button>
          {!desktop && <button onClick={() => window.VisorNative ? window.VisorNative.immersive(true) : document.documentElement.requestFullscreen?.().catch(() => {})}><Maximize size={15}/>Tela cheia</button>}
        </div>
      </div>}
    </div>}

    <nav className="rc-toolbar" aria-label="Controles">
      {!fine && <button className={'rc-mode'} aria-label={mode === 'pad' ? 'Touchpad' : 'Toque direto'} data-tip={mode === 'pad' ? 'Touchpad' : 'Toque direto'}
        onClick={() => setMode((m) => (m === 'pad' ? 'touch' : 'pad'))}>{mode === 'pad' ? <MousePointer2 size={18}/> : <Hand size={18}/>}</button>}
      {!desktop && <button className={typing ? 'is-on' : ''} aria-label="Teclado" data-tip="Teclado" onPointerDown={(e) => e.preventDefault()} onClick={openKeyboard}><Keyboard size={18}/></button>}
      <button className={sheet === 'keys' ? 'is-on' : ''} aria-label="Atalhos" data-tip="Atalhos" onClick={() => toggleSheet('keys')}><Command size={18}/></button>
      <button className={sheet === 'media' ? 'is-on' : ''} aria-label="Mídia" data-tip="Mídia" onClick={() => toggleSheet('media')}><Volume2 size={18}/></button>
      <button className={sheet === 'clip' ? 'is-on' : ''} aria-label="Área de transferência" data-tip="Área de transferência" onClick={() => toggleSheet('clip')}><ClipboardPaste size={18}/></button>
      <button className={sheet === 'more' ? 'is-on' : ''} aria-label="Ajustes" data-tip="Ajustes" onClick={() => toggleSheet('more')}><Monitor size={18}/></button>
      <button className="rc-end" aria-label="Desconectar" data-tip="Desconectar" onClick={() => client.disconnect()}><X size={18}/></button>
    </nav>
  </div>
}

// ---------------------------------------------------------------- host (PC): aprovacao e aviso de sessao
export function RemoteHostOverlay({ host }) {
  const s = host?.snap
  const [shown, setShown] = useState(false)
  useLayoutEffect(() => { if (s?.pending) setShown(true) }, [s?.pending])
  if (!s) return null
  return createPortal(<>
    {s.pending && shown && <div className="rc-ask" role="alertdialog" aria-label="Controle remoto">
      <div className="rc-ask-card">
        <Smartphone size={22}/>
        <span>{s.pending.name}</span>
        <b className="rc-code mono">{s.pending.code}</b>
        <div className="rc-ask-row">
          <button className="rc-ask-close" onClick={() => host.deny()}>Recusar</button>
          <button className="rc-ask-close rc-primary" onClick={() => host.approve()}>Permitir</button>
        </div>
      </div>
    </div>}
    {s.session && <div className="rc-live-pill" role="status">
      <i className="rc-dot"/><MonitorSmartphone size={14}/><span>{s.session.name}</span>
      <button aria-label="Encerrar controle remoto" data-tip="Encerrar" onClick={() => host.end()}><X size={14}/></button>
    </div>}
  </>, document.body)
}
