import './partStyles.js'
import { useEffect, useRef, useState } from 'react'
import { RemoteHost } from '../lib/remote/host.js'
import { createLocalBuses } from '../lib/remote/bus.js'
import { createFakePc } from '../lib/remote/fakePc.js'
import RemotePage, { RemoteHostOverlay } from './RemotePage.jsx'

// Pagina de teste do controle remoto (somente `npm run dev`, em #/remoto-teste, sem login):
// host e controle na mesma pagina, WebRTC real, canal simulado em memoria. A "tela do PC" e um canvas com
// janelas, cursor e um bloco de notas que reagem aos comandos (mouse, roda, teclas, texto, area de transferencia).
// No Electron, #/remoto-teste?real usa a captura e o visor-input.exe de verdade (move o mouse do PC!).
const W = 1280, H = 720

function fakeDesktop() {
  const canvas = document.createElement('canvas')
  canvas.width = W; canvas.height = H
  const g = canvas.getContext('2d')
  const st = { x: W / 2, y: H / 2, down: new Set(), text: '', clicks: 0, right: 0, scroll: 0, keys: [], clip: '', screen: 0, log: [] }
  const log = (s) => { st.log = [s, ...st.log].slice(0, 6) }
  let frame = 0
  const draw = () => {
    frame++
    g.fillStyle = st.screen ? '#1d1d24' : '#16181c'; g.fillRect(0, 0, W, H)
    for (let i = 0; i < 24; i++) { g.fillStyle = '#ffffff08'; g.fillRect(0, i * 30, W, 1) }
    // janela "bloco de notas"
    g.fillStyle = '#efefef'; g.fillRect(120, 90, 620, 360)
    g.fillStyle = '#d8d8d8'; g.fillRect(120, 90, 620, 30)
    g.fillStyle = '#111'; g.font = '600 15px system-ui'; g.fillText('Bloco de notas', 134, 110)
    g.font = '18px ui-monospace, monospace'
    const lines = (st.text + (frame % 60 < 30 ? '|' : '')).split('\n').slice(-12)
    lines.forEach((l, i) => g.fillText(l.slice(-58), 136, 150 + i * 24))
    // painel de estado
    g.fillStyle = '#ffffff10'; g.fillRect(800, 90, 360, 360)
    g.fillStyle = '#ddd'; g.font = '15px system-ui'
    ;[`tela ${st.screen + 1}`, `cliques ${st.clicks}`, `direito ${st.right}`, `roda ${st.scroll}`, `teclas ${st.keys.slice(-4).join(' ')}`, `area ${st.clip.slice(0, 24)}`, ...st.log]
      .forEach((l, i) => g.fillText(l, 818, 120 + i * 26))
    // movimento constante (para o encoder mandar quadros)
    g.fillStyle = '#ffffff30'; g.fillRect(120 + (frame * 4) % 1040, 600, 80, 8)
    // Como a captura nativa: o video vai sem cursor; a posicao e a forma saem por onCursor.
    const k = st.x >= 120 && st.x <= 740 && st.y >= 120 && st.y <= 450 ? 'text' : 'arrow'
    if (st.x !== sent.x || st.y !== sent.y || k !== sent.k) { sent = { x: st.x, y: st.y, k }; for (const fn of cursorFns) fn({ x: st.x / (W - 1), y: st.y / (H - 1), k }) }
  }
  let sent = {}
  const pc = createFakePc()
  const cursorFns = new Set()
  const timer = setInterval(draw, 33)
  const clamp = () => { st.x = Math.max(0, Math.min(W - 1, st.x)); st.y = Math.max(0, Math.min(H - 1, st.y)) }
  const api = {
    ...pc.api,
    hostname: async () => 'PC teste',
    displays: async () => [
      { sourceId: 'lab:0', displayId: '0', name: 'Tela 1', primary: true, width: W, height: H },
      { sourceId: 'lab:1', displayId: '1', name: 'Tela 2', primary: false, width: W, height: H },
    ],
    session: async () => true,
    display: async (id) => { st.screen = Number(id); return true },
    cursor: async () => ({ x: st.x / W, y: st.y / H }),
    onCursor: (fn) => { cursorFns.add(fn); return () => cursorFns.delete(fn) },
    clipboard: async (text) => { if (typeof text === 'string') { st.clip = text; return true } return st.clip || 'texto do PC' },
    input: (m) => {
      if (m.t === 'pos') { st.x = m.x * (W - 1); st.y = m.y * (H - 1) }
      else if (m.t === 'rel') { st.x += m.dx; st.y += m.dy; clamp() }
      else if (m.t === 'btn') {
        if (m.d) st.down.add(m.b); else { st.down.delete(m.b); if (m.b === 0) { st.clicks++; const on = st.x >= 120 && st.x <= 740 && st.y >= 120 && st.y <= 450; pc.st.emit({ t: 'edit', on, ...(on && { x: st.x / W, y: st.y / H, h: .03 }) }) }; if (m.b === 1) st.right++ }
        log(`btn ${m.b} ${m.d ? 'down' : 'up'}`)
      } else if (m.t === 'wheel') st.scroll += m.dy
      else if (m.t === 'text') st.text += m.s
      else if (m.t === 'key') {
        if (m.d) {
          st.keys.push(m.vk.toString(16))
          if (m.vk === 0x08) st.text = st.text.slice(0, -1)
          if (m.vk === 0x0D) st.text += '\n'
        }
        log(`key ${m.vk.toString(16)} ${m.d ? 'down' : 'up'}`)
      } else log(m.t)
    },
  }
  return { api, capture: async () => Object.assign(canvas.captureStream(30), { visorCursor: 'overlay' }), stop: () => clearInterval(timer), st, pc: pc.st }
}

export default function RemoteLab() {
  const real = location.hash.includes('real') && window.visor?.remote
  const [buses] = useState(createLocalBuses)
  const [snap, setSnap] = useState(null)
  const hostRef = useRef(null)
  useEffect(() => {
    const desk = real ? null : fakeDesktop()
    const host = new RemoteHost({ uid: 'lab', onChange: setSnap, bus: buses.host, ...(desk ? { api: desk.api, capture: desk.capture } : {}) })
    hostRef.current = host
    window.__remoteHost = host
    window.__remoteDesk = desk?.st
    window.__remotePc = desk?.pc
    window.__remoteBuses = buses
    host.start()
    return () => { host.stop(); desk?.stop() }
  }, [buses, real])
  const host = {
    can: true, available: true, enabled: true, snap, setEnabled: () => {},
    approve: () => hostRef.current?.approve(), deny: () => hostRef.current?.deny(),
    forget: (d) => hostRef.current?.forget(d), end: () => hostRef.current?.end('bye', 'user'),
  }
  return <div style={{ position: 'fixed', inset: 0, display: 'grid' }}>
    <RemotePage profile={{ id: 'lab', username: 'yago' }} host={host} bus={buses.client} onBack={() => { location.hash = '#/' }}/>
    <RemoteHostOverlay host={host}/>
  </div>
}
