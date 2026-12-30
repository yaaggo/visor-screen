import { useEffect, useState } from 'react'
import { relayLabel } from '../lib/relay.js'

const REFRESH_MS = 120000
// Anel com o uso do retransmissor (TURN) no mes. Tocar mostra o numero ao lado (no celular nao ha tooltip).
// read() resolve com os bytes do mes, ou nulo quando nao da para saber (o anel some).
export default function RelayGauge({ read }) {
  const [bytes, setBytes] = useState(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let alive = true
    const load = async () => {
      if (document.hidden) return
      const value = await read().catch(() => null)
      if (alive && value != null) setBytes(value)
    }
    void load()
    const timer = setInterval(load, REFRESH_MS)
    document.addEventListener('visibilitychange', load)
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', load) }
  }, [read])
  if (bytes == null) return null
  const { ratio, percent, text } = relayLabel(bytes)
  const tip = 'TURN: ' + text
  const high = ratio >= .8
  return <button className={'relay-gauge' + (high ? ' is-high' : '')} aria-label={tip + ' neste mês'} aria-expanded={open} data-tip={open ? undefined : tip} onClick={() => setOpen(!open)}>
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><circle cx="8" cy="8" r="6"/>
      {ratio > 0 && <circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray="100 100" strokeDashoffset={100 - Math.max(1, Math.min(100, ratio * 100))}/>}</svg>
    {open ? <span key="text">{text}</span> : high && <span key="percent">{percent}</span>}
  </button>
}
