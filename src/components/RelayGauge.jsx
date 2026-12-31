import { useEffect, useState } from 'react'
import { relayAmount, relayLabel } from '../lib/relay.js'

const REFRESH_MS = 120000
const CALL_REFRESH_MS = 30000
// Anel com o uso do retransmissor (TURN) no mes. Tocar mostra o numero ao lado (no celular nao ha tooltip).
// read() resolve com os bytes do mes, ou nulo quando nao da para saber (o anel some).
// call: na sala, um createCallUsage() por call. O gasto dela e o ritmo por hora ficam a vista; o toque troca pelo do mes.
export default function RelayGauge({ read, call }) {
  const [bytes, setBytes] = useState(null)
  const [rate, setRate] = useState(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let alive = true
    const load = async () => {
      if (document.hidden && !call) return // na call segue medindo: o jogo costuma cobrir o Visor
      const value = await read().catch(() => null)
      if (!alive || value == null) return
      call?.add(value)
      setBytes(value)
      setRate(call?.perHour ?? null)
    }
    void load()
    const timer = setInterval(load, call ? CALL_REFRESH_MS : REFRESH_MS)
    document.addEventListener('visibilitychange', load)
    return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', load) }
  }, [read, call])
  if (bytes == null) return null
  const { ratio, percent, text } = relayLabel(bytes)
  const spent = call && relayAmount(call.spent)
  const hourly = rate == null ? null : `~${relayAmount(rate)}/h`
  const tip = 'TURN: ' + [spent && spent + ' nesta call', hourly, text].filter(Boolean).join(', ')
  const high = ratio >= .8
  return <button className={'relay-gauge' + (high ? ' is-high' : '')} aria-label={tip + ' neste mês'} aria-expanded={open} data-tip={open ? undefined : tip} onClick={() => setOpen(!open)}>
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><circle cx="8" cy="8" r="6"/>
      {ratio > 0 && <circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray="100 100" strokeDashoffset={100 - Math.max(1, Math.min(100, ratio * 100))}/>}</svg>
    {open ? <span key="text">{text}</span> : spent ? <span key="call" className="relay-call"><b>{spent}</b>{hourly && <i>{hourly}</i>}</span> : high && <span key="percent">{percent}</span>}
  </button>
}
