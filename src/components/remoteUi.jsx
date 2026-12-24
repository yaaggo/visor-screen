// Pecas comuns da lista e da sessao do controle remoto.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, X } from 'lucide-react'

export const fmtGB = (mb) => (mb >= 1000 ? (mb / 1000).toFixed(1).replace('.', ',') + ' GB/h' : mb + ' MB/h')
export function fmtSize(b) {
  if (b < 1000) return b + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  let i = -1
  do { b /= 1000; i++ } while (b >= 999.5 && i < units.length - 1)
  return (b < 10 && i > 0 ? b.toFixed(1).replace('.', ',') : Math.round(b)) + ' ' + units[i]
}
export function fmtWhen(at) {
  const d = new Date(at), now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) }).replace('.', '')
}
export const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export function Switch({ on, label, onChange, disabled }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
    className={'rc-switch' + (on ? ' is-on' : '')} onClick={(e) => { e.stopPropagation(); onChange(!on) }}><i/></button>
}

// Marca do Visor procurando o PC: o traco do olho vai de um lado ao outro.
export const Seeker = ({ size = 56 }) => <svg className="rc-seeker" width={size} height={size * 0.75} viewBox="0 0 48 36" fill="none" aria-hidden="true">
  <rect x="2" y="2" width="44" height="32" rx="10" stroke="currentColor" strokeWidth="3"/><path d="M18 18h12" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round"/></svg>

// Linha de lista: icone, texto, detalhe e o que houver a direita.
export function Row({ icon, title, sub, right, go, on, danger, className = '', ...props }) {
  const Tag = props.onClick ? 'button' : 'div'
  return <Tag className={'rc-line' + (danger ? ' is-danger' : '') + (on ? ' is-on' : '') + ' ' + className} {...(Tag === 'button' && { type: 'button' })} {...props}>
    {icon && <span className="rc-line-icon">{icon}</span>}
    <span className="rc-line-text"><b>{title}</b>{sub && <small>{sub}</small>}</span>
    {right}
    {on && <Check size={17}/>}
    {go && <ChevronRight size={17} className="rc-line-go"/>}
  </Tag>
}
export const Group = ({ label, children }) => <div className="rc-lines">{label && <span className="rc-label">{label}</span>}{children}</div>

// Menu vertical preso a um botao.
export function Menu({ icon, label, items, onPick }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  useEffect(() => {
    if (!open) return
    const out = (e) => { if (!box.current?.contains(e.target)) setOpen(false) }
    addEventListener('pointerdown', out, true)
    return () => removeEventListener('pointerdown', out, true)
  }, [open])
  return <span className="rc-menu" ref={box}>
    <button className="rc-act" aria-label={label} aria-expanded={open} data-tip={label} onClick={() => setOpen(!open)}>{icon}</button>
    {open && <span className="rc-menu-list" role="menu">
      {items.map((i) => <button key={i.id} role="menuitem" className={i.on ? 'is-on' : ''} onClick={() => { setOpen(false); onPick(i.id) }}>{i.icon}{i.label}{i.on && <Check size={15}/>}</button>)}
    </span>}
  </span>
}

// Barra deslizante com o valor acompanhando o dedo; onChange sai no maximo a cada 60 ms.
export function Slider({ value, min = 0, max = 100, step = 1, label, onChange, onDone }) {
  const [local, setLocal] = useState(null)
  const last = useRef({ at: 0, timer: 0 })
  const shown = local ?? value ?? min
  const send = (v) => {
    clearTimeout(last.current.timer)
    const wait = 60 - (performance.now() - last.current.at)
    const go = () => { last.current.at = performance.now(); onChange(v) }
    if (wait <= 0) go()
    else last.current.timer = setTimeout(go, wait)
  }
  const done = () => { if (local === null) return; onDone?.(local); setTimeout(() => setLocal(null), 700) }
  return <input className="rc-range" type="range" min={min} max={max} step={step} value={shown} aria-label={label}
    style={{ '--v': (shown - min) / (max - min) }} onChange={(e) => { const v = Number(e.target.value); setLocal(v); send(v) }} onPointerUp={done} onKeyUp={done}/>
}

// Botao que pede confirmacao no proprio lugar.
export function Confirm({ children, ask = 'Confirmar', onConfirm, className = '', ...props }) {
  const [sure, setSure] = useState(false)
  useEffect(() => { if (!sure) return; const t = setTimeout(() => setSure(false), 3500); return () => clearTimeout(t) }, [sure])
  return <button type="button" className={className + (sure ? ' is-sure' : '')} {...props} onClick={(e) => { e.stopPropagation(); if (!sure) return setSure(true); setSure(false); onConfirm() }}>
    {sure ? ask : children}
  </button>
}

// Pedido ao PC com recarga opcional. data fica com o ultimo valor enquanto recarrega.
export function useDesk(client, name, args, every = 0) {
  const [state, setState] = useState({ data: null, error: null })
  const key = JSON.stringify(args ?? null)
  const load = useCallback(async () => {
    try { const data = await client.rpc(name, args); setState({ data, error: null }); return data } catch (e) { setState((s) => ({ data: s.data, error: e.message })) }
  }, [client, name, key]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let timer, alive = true
    setState({ data: null, error: null })
    const turn = async () => { await load(); if (alive && every) timer = setTimeout(turn, every) }
    turn()
    return () => { alive = false; clearTimeout(timer) }
  }, [load, every])
  // Reconectou: o que falhou com a queda e pedido de novo.
  useEffect(() => client.onEvent((e) => { if (e.t === 'ready') void load() }), [client, load])
  return { ...state, load, set: (data) => setState({ data, error: null }) }
}

// Painel da sessao. Retrato: folha arrastada pelo topo (metade, inteira ou fecha). Paisagem: coluna ao lado da imagem.
export function Sheet({ title, start = 'half', side, onBack, onClose, onSize, tools, children }) {
  const el = useRef(null), body = useRef(null)
  const [size, setSize] = useState(start)
  const drag = useRef(null)
  useEffect(() => setSize(start), [start])
  useEffect(() => { onSize?.(size) }, [size]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { body.current.scrollTop = 0 }, [title])

  const close = () => {
    if (reduced()) return onClose()
    const node = el.current, from = getComputedStyle(node).transform
    node.animate([{ transform: from === 'none' ? 'none' : from }, { transform: side ? 'translateX(110%)' : 'translateY(105%)' }], { duration: 200, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' }).onfinish = onClose
  }
  const down = (e) => {
    if (side || e.target.closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { y: e.clientY, h: el.current.offsetHeight, last: e.clientY, at: performance.now(), v: 0 }
    el.current.style.transition = 'none'
  }
  const move = (e) => {
    const d = drag.current
    if (!d) return
    const now = performance.now(), dt = Math.max(1, now - d.at)
    d.v += ((e.clientY - d.last) / dt - d.v) * 0.6
    d.last = e.clientY; d.at = now
    const dy = e.clientY - d.y, node = el.current
    node.style.height = dy < 0 ? d.h - dy + 'px' : ''
    node.style.transform = dy > 0 ? `translateY(${dy}px)` : ''
  }
  const up = () => {
    const d = drag.current
    if (!d) return
    drag.current = null
    const node = el.current, dy = d.last - d.y
    // Para onde o gesto ia parar, nao onde o dedo saiu.
    const end = dy + d.v * 180
    node.style.transition = ''
    if (Math.abs(dy) < 6) { node.style.height = node.style.transform = ''; return setSize(size === 'half' ? 'full' : 'half') }
    if (end > (size === 'full' ? innerHeight * 0.5 : 110)) return close()
    // Um quadro com o valor atual antes de soltar: a transicao parte de onde o dedo deixou.
    requestAnimationFrame(() => { node.style.height = node.style.transform = '' })
    setSize(end < -50 ? 'full' : end > 90 ? 'half' : size)
  }
  return <section ref={el} className={'rc-sheet is-' + (side ? 'side' : size)} role="dialog" aria-label={title}>
    <header onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {!side && <i className="rc-grip"/>}
      {onBack ? <button className="rc-act" aria-label="Voltar" onClick={onBack}><ArrowLeft size={19}/></button> : <span/>}
      <b>{title}</b>
      <span className="rc-sheet-tools">{tools}<button className="rc-act" aria-label="Fechar" onClick={close}><X size={19}/></button></span>
    </header>
    <div className="rc-sheet-body" ref={body}>{children}</div>
  </section>
}

export const Empty = ({ icon, children }) => <div className="rc-none">{icon}<span>{children}</span></div>
export const Loading = () => <div className="rc-ghosts" aria-hidden="true"><i/><i/><i/><i/></div>
