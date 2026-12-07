import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, HeadphoneOff, Headphones, LoaderCircle, Mic, MicOff, Volume2, VolumeX } from 'lucide-react'
import { Avatar } from './ui.jsx'
import { play } from '../lib/sound.js'

// Voz da call: recurso secundario, fica no canto da barra do canal (ao lado da plateia).
// Desligado: so o botao do microfone (cinza) e a seta das opcoes. Ligado: o botao silencia/ativa.
// Fones aparecem quando alguem fala (ou voce desligou as vozes): ouvir so a transmissao.
// A seta abre o painel: microfone (lista vertical de entradas + nivel), ouvir vozes e quem esta com o microfone
// ligado, com mudo e volume por pessoa.
export default function VoiceBar({ room, voice, people, me }) {
  const [open, setOpen] = useState(false)
  const [shake, setShake] = useState(0)
  const bar = useRef(null)
  const panel = useRef(null)
  const talkers = voice.peers.filter(p => p.mic)
  const showDeaf = voice.deaf || talkers.length > 0
  const v = room?.voice

  useEffect(() => {
    if (!open) return
    const down = e => { if (!bar.current?.contains(e.target) && !panel.current?.contains(e.target)) setOpen(false) }
    const key = e => e.key === 'Escape' && setOpen(false)
    addEventListener('pointerdown', down)
    addEventListener('keydown', key)
    return () => { removeEventListener('pointerdown', down); removeEventListener('keydown', key) }
  }, [open])

  const enable = async () => {
    if (!v) return
    if (await v.enableMic()) play('micOn')
    else { setShake(n => n + 1); setOpen(true) }
  }
  const micClick = () => {
    if (!v || voice.starting) return
    if (!voice.mic) return enable()
    v.setMuted(!voice.muted)
    play(voice.muted ? 'micOn' : 'micOff')
  }
  const micLabel = voice.starting ? 'Abrindo microfone' : !voice.mic ? (voice.error === 'denied' ? 'Microfone bloqueado' : 'Ligar microfone')
    : voice.muted ? 'Ativar microfone' : 'Silenciar'

  return (
    <div ref={bar} className={'voice-bar' + (voice.mic ? ' is-on' : '') + (voice.mic && voice.muted ? ' is-muted' : '') + (open ? ' is-open' : '')}>
      <button type="button" key={shake} className={'voice-btn voice-mic' + (shake ? ' is-shake' : '')} aria-label={micLabel} data-tip={micLabel}
        aria-pressed={voice.mic && !voice.muted} data-voice={voice.mic && !voice.muted ? me : undefined} onClick={micClick}>
        {voice.starting ? <LoaderCircle size={15} className="spin-icon"/> : voice.mic && !voice.muted ? <Mic size={15} strokeWidth={1.9}/> : <MicOff size={15} strokeWidth={1.75}/>}
      </button>
      {showDeaf && <button type="button" className={'voice-btn voice-deaf' + (voice.deaf ? ' is-deaf' : '')} aria-pressed={voice.deaf}
        aria-label={voice.deaf ? 'Ouvir vozes' : 'Só a transmissão'} data-tip={voice.deaf ? 'Ouvir vozes' : 'Só a transmissão'}
        onClick={() => v?.setDeaf(!voice.deaf)}>
        {voice.deaf ? <HeadphoneOff size={15} strokeWidth={1.75}/> : <Headphones size={15} strokeWidth={1.75}/>}
      </button>}
      <button type="button" className="voice-btn voice-more" aria-label="Voz" data-tip={open ? undefined : 'Voz'} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <ChevronDown size={14} strokeWidth={1.75}/>
        {!!talkers.length && !open && <span className="voice-count mono">{talkers.length}</span>}
      </button>
      {open && createPortal(<VoicePanel ref={panel} anchor={bar} room={room} voice={voice} talkers={talkers} people={people} onEnable={enable}/>, document.body)}
    </div>
  )
}

function VoicePanel({ ref, anchor, room, voice, talkers, people, onEnable }) {
  const v = room?.voice
  const [pos, setPos] = useState(null)
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect()
      if (r) setPos({ top: r.bottom + 8, right: Math.max(8, innerWidth - r.right) })
    }
    place()
    addEventListener('resize', place)
    return () => removeEventListener('resize', place)
  }, [anchor])
  const mics = useMics(voice.mic)
  const current = voice.deviceId && mics.some(m => m.id === voice.deviceId) ? voice.deviceId : null
  const nameOf = id => people.find(p => p.id === id)

  return (
    <div ref={ref} className="voice-panel" role="dialog" aria-label="Voz" style={pos ? { top: pos.top, right: pos.right } : { visibility: 'hidden' }}>
      <div className="vp-row vp-main">
        <span className={'vp-icon' + (voice.mic ? ' is-on' : '')}>{voice.mic ? <Mic size={15} strokeWidth={1.9}/> : <MicOff size={15} strokeWidth={1.75}/>}</span>
        {voice.mic ? <Meter voice={v} muted={voice.muted}/> : <span className="vp-label">{voice.error === 'denied' ? 'Bloqueado' : voice.error ? 'Falhou' : 'Microfone'}</span>}
        <Switch on={voice.mic} busy={voice.starting} label="Microfone" onChange={on => {
          if (on) onEnable()
          else { v?.disableMic(); play('micOff') }
        }}/>
      </div>
      <ul className="dd-list vp-mics" role="radiogroup" aria-label="Entrada">
        {[{ id: null, label: 'Padrão' }, ...mics].map(m => {
          const on = current === m.id
          return <li key={m.id ?? 'default'}>
            <button type="button" role="radio" aria-checked={on} className={'dd-row' + (on ? ' is-on' : '')} onClick={() => v?.setDevice(m.id)}>
              <span className="dd-check is-radio">{on && <Check size={11} strokeWidth={2.5}/>}</span>
              <span className="dd-name">{m.label}</span>
            </button>
          </li>
        })}
      </ul>
      <div className="vp-row">
        <span className={'vp-icon' + (voice.deaf ? '' : ' is-on')}>{voice.deaf ? <HeadphoneOff size={15} strokeWidth={1.75}/> : <Headphones size={15} strokeWidth={1.75}/>}</span>
        <span className="vp-label">Vozes</span>
        <Switch on={!voice.deaf} label="Ouvir vozes" onChange={on => v?.setDeaf(!on)}/>
      </div>
      {!!talkers.length && <ul className={'vp-people' + (voice.deaf ? ' is-deaf' : '')} aria-label="Quem está com microfone">
        {talkers.map(t => {
          const p = nameOf(t.id)
          const vol = t.silenced ? 0 : t.volume
          return <li key={t.id} className={'vp-person' + (t.silenced ? ' is-silenced' : '')}>
            <span className="vp-avatar" data-voice={t.id}><Avatar id={p?.profileId} revision={p?.photo} name={p?.name ?? '?'} size={26}/>
              {t.muted && <i className="vp-badge" aria-label="Microfone silenciado"><MicOff size={9} strokeWidth={2.2}/></i>}</span>
            <span className="vp-name">{p?.name ?? '…'}</span>
            <button type="button" className="vp-mute" aria-label={t.silenced ? 'Ouvir ' + (p?.name ?? '') : 'Silenciar ' + (p?.name ?? '')}
              aria-pressed={t.silenced} onClick={() => v?.setSilenced(t.id, !t.silenced)}>
              {t.silenced || !t.volume ? <VolumeX size={14} strokeWidth={1.75}/> : <Volume2 size={14} strokeWidth={1.75}/>}
            </button>
            <input type="range" className="audio-gain-range vp-range" min={0} max={1} step={0.02} value={vol} aria-label={'Volume de ' + (p?.name ?? '')}
              style={{ '--v': `${vol * 100}%` }}
              onChange={e => { const n = Number(e.target.value); if (t.silenced && n > 0) v?.setSilenced(t.id, false); v?.setVolume(t.id, n) }}/>
            <span className="vp-pct mono">{Math.round(vol * 100)}%</span>
          </li>
        })}
      </ul>}
    </div>
  )
}

function Switch({ on, busy = false, label, onChange }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={'vp-switch' + (on ? ' is-on' : '') + (busy ? ' is-busy' : '')}
    disabled={busy} onClick={() => onChange(!on)}><i/></button>
}

// Nivel do proprio microfone (le o medidor da malha a cada quadro, so com o painel aberto).
function Meter({ voice, muted }) {
  const bar = useRef(null)
  useEffect(() => {
    let raf, shown = 0
    const step = () => {
      const target = muted ? 0 : Math.min(1, (voice?.level() ?? 0) * 7)
      shown += (target - shown) * (target > shown ? 0.5 : 0.12)
      bar.current?.style.setProperty('--lv', shown.toFixed(3))
      raf = requestAnimationFrame(step)
    }
    step()
    return () => cancelAnimationFrame(raf)
  }, [voice, muted])
  return <span ref={bar} className={'vp-meter' + (muted ? ' is-muted' : '')} aria-hidden><i/></span>
}

// Entradas de audio do sistema. Sem permissao os nomes vem vazios: ai so aparece "Padrao" (os nomes chegam ao ligar).
function useMics(micOn) {
  const [list, setList] = useState([])
  useEffect(() => {
    let alive = true
    const load = () => navigator.mediaDevices?.enumerateDevices().then(all => {
      if (!alive) return
      setList(all.filter(d => d.kind === 'audioinput' && d.label && d.deviceId !== 'default' && d.deviceId !== 'communications')
        .map(d => ({ id: d.deviceId, label: d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '') })))
    }).catch(() => {})
    load()
    navigator.mediaDevices?.addEventListener('devicechange', load)
    return () => { alive = false; navigator.mediaDevices?.removeEventListener('devicechange', load) }
  }, [micOn])
  return list
}
