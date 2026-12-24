// Gestos na tela do PC: touchpad ou toque direto no celular, mouse no computador. Ver docs/controle-remoto.md.
//   1 dedo: mover (ou arrastar, no toque direto); toque = clique; toque duplo e segurar = arrastar; segurar = botao direito
//   2 dedos: rolar com inercia, pinca = zoom, toque = botao direito
//   3 dedos: lados = trocar de janela (Alt+Tab), cima = visao de tarefas, baixo = area de trabalho, toque = controles
import { VK } from './keys.js'
import { buzz } from './device.js'
import { pref } from './prefs.js'

const TAP_MS = 230, SLOP = 9, LONG_MS = 480
const SWIPE = 46      // px ate um gesto de tres dedos valer
const TAB_STEP = 74   // px por janela no Alt+Tab

// view: { live, mode, overlay, cursor, predict, screenPx, toNorm, zoom, setZoom, follow }; act: { onTap, onChrome, spent }
export function bindGestures(el, client, view, act) {
  const pts = new Map()
  let g = null // gesto atual
  let lastTap = 0, lastTapPos = null
  const acc = { x: 0, y: 0, w: 0, h: 0 }
  let raf = 0, pendingPos = null, glide = 0
  const ctl = (m) => client.sendCtl(m)
  const move = (m) => client.sendMove(m)
  const touch = () => view.mode() === 'touch'

  const flush = () => {
    raf = 0
    if (acc.x || acc.y) {
      if (view.overlay()) {
        // Posicao absoluta a partir do cursor previsto: o cursor desenhado aqui ja esta onde o PC vai ficar.
        const sp = view.screenPx(), p = view.cursor()
        const n = view.predict(p.x + acc.x / sp.w, p.y + acc.y / sp.h)
        acc.x = 0; acc.y = 0
        move({ t: 'pos', x: n.x, y: n.y })
      } else { const dx = Math.trunc(acc.x), dy = Math.trunc(acc.y); if (dx || dy) { move({ t: 'rel', dx, dy }); acc.x -= dx; acc.y -= dy } }
    }
    const dy = Math.trunc(acc.w), dx = Math.trunc(acc.h)
    if (dy || dx) { ctl({ t: 'wheel', dy, dx }); acc.w -= dy; acc.h -= dx }
    if (pendingPos) { if (touch()) view.predict(pendingPos.x, pendingPos.y); move({ t: 'pos', x: pendingPos.x, y: pendingPos.y }); pendingPos = null }
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(flush) }
  // Onde o cursor esta agora, pelo canal confiavel: a ultima posicao do canal rapido pode se perder ou chegar depois.
  const settle = () => { flush(); const c = view.cursor(); if (touch() || (view.overlay() && c.known)) client.sendPos(c.x, c.y) }
  const press = (d) => { settle(); ctl({ t: 'btn', b: 0, d }); if (!d) act.spent() }
  const click = (b, at) => {
    flush()
    if (at) view.predict(at.x, at.y)
    const { x, y, known } = view.cursor()
    client.sendClick(b, at ? { x: at.x, y: at.y } : view.overlay() && known ? { x, y } : null)
    act.spent()
    act.onTap(b)
  }
  const tap = (vk) => { ctl({ t: 'key', vk, d: 1 }); ctl({ t: 'key', vk, d: 0 }) }

  // Rolagem com inercia: continua e desacelera quando os dedos saem em movimento.
  const coast = (vx, vy) => {
    let last = performance.now()
    const step = (now) => {
      const dt = Math.min(40, now - last), k = Math.exp(-dt / 260)
      last = now
      acc.h += vx * dt; acc.w += vy * dt; flush()
      vx *= k; vy *= k
      glide = Math.hypot(vx, vy) > 0.05 ? requestAnimationFrame(step) : 0
    }
    glide = requestAnimationFrame(step)
  }

  // Mouse: o navegador so avisa o primeiro botao com pointerdown; os outros vem no `buttons` dos eventos seguintes.
  const held = new Set()
  const BITS = [[1, 0], [2, 1], [4, 2], [8, 3], [16, 4]]
  const syncButtons = (e, mask = e.buttons) => {
    const changed = BITS.filter(([bit, b]) => !!(mask & bit) !== held.has(b))
    if (!changed.length) return
    const n = view.toNorm(e.clientX, e.clientY)
    pendingPos = null
    client.sendPos(n.x, n.y)
    for (const [bit, b] of changed) {
      if (mask & bit) held.add(b); else held.delete(b)
      ctl({ t: 'btn', b, d: mask & bit ? 1 : 0 })
    }
  }
  const center = () => { let x = 0, y = 0; for (const p of pts.values()) { x += p.x; y += p.y } return { x: x / pts.size, y: y / pts.size } }
  const spread = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) }

  // Alt fica apertado enquanto os tres dedos andam; cada passo e um Tab, como no touchpad do Windows.
  const switchApp = (steps) => {
    if (!g.alt) { g.alt = true; g.steps = 0; ctl({ t: 'key', vk: VK.ALT, d: 1 }); tap(VK.TAB); buzz(10); return }
    const back = steps < g.steps
    if (steps === g.steps) return
    g.steps = steps
    if (back) ctl({ t: 'key', vk: VK.SHIFT, d: 1 })
    tap(VK.TAB)
    if (back) ctl({ t: 'key', vk: VK.SHIFT, d: 0 })
    buzz(6)
  }
  const drop = () => {
    if (g?.dragging) press(0)
    if (g?.alt) ctl({ t: 'key', vk: VK.ALT, d: 0 })
    clearTimeout(g?.long)
  }

  const down = (e) => {
    if (!view.live()) return
    if (e.pointerType === 'mouse') {
      e.preventDefault()
      el.focus({ preventScroll: true })
      el.setPointerCapture(e.pointerId)
      return syncButtons(e)
    }
    cancelAnimationFrame(glide)
    el.setPointerCapture(e.pointerId)
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY })
    const now = performance.now()
    if (pts.size === 1) {
      const armed = !touch() && now - lastTap < 320 && lastTapPos && Math.hypot(e.clientX - lastTapPos.x, e.clientY - lastTapPos.y) < 40
      const me = g = { kind: 'one', t0: now, moved: false, armed, dragging: false, x: e.clientX, y: e.clientY, n: view.toNorm(e.clientX, e.clientY) }
      g.long = setTimeout(() => {
        if (g !== me || g.moved || g.dragging) return
        click(1, touch() ? g.n : null)
        buzz(18)
        g.kind = 'done'
      }, LONG_MS)
    } else if (pts.size === 2) {
      drop()
      const ct = center(), z = view.zoom()
      g = { kind: 'two', t0: g?.t0 ?? now, decided: null, d0: spread(), c0: ct, c: ct, s0: z.s, x0: z.x, y0: z.y, moved: false, vx: 0, vy: 0, at: now }
    } else if (pts.size === 3) {
      drop()
      g = { kind: 'three', t0: g?.t0 ?? now, c0: center(), moved: g?.moved && g.kind === 'two', way: null }
    }
  }

  const moveEv = (e) => {
    if (e.pointerType === 'mouse') {
      if (!view.live()) return
      syncButtons(e)
      const n = view.toNorm(e.clientX, e.clientY)
      if (!n.inside && !el.hasPointerCapture(e.pointerId)) return
      pendingPos = n
      return schedule()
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
        if (touch()) { view.predict(g.n.x, g.n.y); client.sendPos(g.n.x, g.n.y); ctl({ t: 'btn', b: 0, d: 1 }); g.dragging = true }
        else if (g.armed) { press(1); g.dragging = true; buzz(10) }
      }
      if (touch()) { pendingPos = view.toNorm(e.clientX, e.clientY); schedule() }
      else {
        // Aceleracao: movimentos rapidos andam mais (como um touchpad).
        const v = Math.hypot(dx, dy)
        const k = pref('remoteSpeed') * (1 + Math.min(2.5, v / 14)) / view.zoom().s
        acc.x += dx * k; acc.y += dy * k; schedule()
      }
    } else if (g.kind === 'two') {
      if (pts.size < 2) return
      const ct = center(), d = spread()
      if (!g.decided) {
        if (Math.abs(d - g.d0) > 26) g.decided = 'pinch'
        else if (Math.hypot(ct.x - g.c0.x, ct.y - g.c0.y) > 10) g.decided = Math.abs(ct.x - g.c0.x) > Math.abs(ct.y - g.c0.y) * 1.5 ? 'side' : 'scroll'
        else return
        g.moved = true
      }
      if (g.decided === 'pinch') {
        const r = el.getBoundingClientRect(), s = Math.max(1, Math.min(6, g.s0 * d / g.d0))
        // ancora: o ponto sob o centro inicial dos dedos acompanha o centro atual
        const ax = (g.c0.x - r.left - g.x0) / g.s0, ay = (g.c0.y - r.top - g.y0) / g.s0
        view.setZoom({ s, x: ct.x - r.left - ax * s, y: ct.y - r.top - ay * s })
      } else {
        // O conteudo acompanha os dedos; o eixo fica o do comeco do gesto.
        const side = g.decided === 'side', k = 3.2 * pref('remoteScroll')
        const mx = side ? -(ct.x - g.c.x) * k : 0, my = side ? 0 : (ct.y - g.c.y) * k
        const now = performance.now(), dt = Math.max(1, now - g.at), mix = Math.min(1, dt / 40)
        g.vx += (mx / dt - g.vx) * mix; g.vy += (my / dt - g.vy) * mix; g.at = now
        acc.h += mx; acc.w += my
        schedule()
      }
      g.c = ct
    } else if (g.kind === 'three' && pts.size >= 3) {
      const ct = center(), sx = ct.x - g.c0.x, sy = ct.y - g.c0.y
      if (!g.way) {
        if (Math.hypot(sx, sy) > SLOP * 1.5) g.moved = true
        if (Math.hypot(sx, sy) < SWIPE) return
        g.way = Math.abs(sx) > Math.abs(sy) ? 'side' : 'up'
        if (g.way === 'up') { ctl({ t: 'combo', vks: sy < 0 ? [VK.WIN, VK.TAB] : [VK.WIN, VK.D] }); buzz(12) }
        else g.from = ct.x
      }
      if (g.way === 'side') switchApp(Math.round((ct.x - g.from) / TAB_STEP))
    }
  }

  const up = (e) => {
    if (e.pointerType === 'mouse') return view.live() ? syncButtons(e) : undefined
    if (!pts.delete(e.pointerId) || !g) return
    const now = performance.now(), quick = now - g.t0 < TAP_MS
    if (g.alt) { ctl({ t: 'key', vk: VK.ALT, d: 0 }); g.alt = false; g.way = 'done' }
    if (pts.size > 0) {
      // Um dedo saiu de um gesto de dois: o gesto termina aqui, sem virar outro.
      if (['scroll', 'side'].includes(g.decided) && !g.coasted && now - g.at < 60 && Math.hypot(g.vx, g.vy) > 0.6) { g.coasted = true; coast(g.vx, g.vy) }
      return
    }
    clearTimeout(g.long)
    flush()
    if (g.kind === 'one') {
      if (g.dragging) press(0)
      else if (!g.moved && quick) {
        lastTap = now; lastTapPos = { x: g.x, y: g.y }
        click(0, touch() ? g.n : null)
      }
    } else if (g.kind === 'two' && !g.moved && now - g.t0 < 320) {
      click(1, touch() ? view.toNorm(g.c0.x, g.c0.y) : null)
      buzz(12)
    } else if (g.kind === 'three' && !g.moved && now - g.t0 < 380) act.onChrome()
    g = null
  }
  const cancel = (e) => {
    if (e.pointerType === 'mouse') return syncButtons(e, 0)
    pts.delete(e.pointerId)
    if (pts.size) return
    drop()
    g = null
  }
  const wheel = (e) => {
    if (!view.live()) return
    e.preventDefault()
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1
    ctl({ t: 'wheel', dy: Math.round(-e.deltaY * unit * 1.2), dx: Math.round(e.deltaX * unit * 1.2) })
  }
  const menu = (e) => e.preventDefault()
  // O toque nao tira o foco do campo escondido: da para mover o cursor com o teclado aberto.
  const still = (e) => e.preventDefault()
  const events = { mousedown: still, pointerdown: down, pointermove: moveEv, pointerup: up, pointercancel: cancel, contextmenu: menu }
  for (const [name, fn] of Object.entries(events)) el.addEventListener(name, fn)
  el.addEventListener('wheel', wheel, { passive: false })
  return () => {
    cancelAnimationFrame(raf)
    cancelAnimationFrame(glide)
    drop()
    for (const [name, fn] of Object.entries(events)) el.removeEventListener(name, fn)
    el.removeEventListener('wheel', wheel)
  }
}
