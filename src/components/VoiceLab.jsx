import './partStyles.js'
import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { ScreenRoom } from '../lib/screen.js'
import ScreenChannel from './ScreenChannel.jsx'

// Sala de teste da voz (somente `npm run dev`, em #/voz-teste): a ScreenChannel real num canal Realtime simulado em
// memoria, com WebRTC real. Duas pessoas simuladas entram: ana fala (tom pulsando) e bia fica com o microfone no mudo.
// O microfone do navegador e trocado por um oscilador. Nada vai ao Supabase.

const topics = new Map() // topico -> Set de canais
function fakeChannel(topic, opts) {
  const key = opts?.config?.presence?.key ?? Math.random().toString(36).slice(2)
  const handlers = []
  const ch = {
    state: 'closed', key, meta: null,
    on(type, filter, fn) { handlers.push({ type, event: filter?.event, fn }); return ch },
    subscribe(cb) {
      if (!topic.startsWith('screen:')) return ch // chat, diretorio: so precisam existir
      if (!topics.has(topic)) topics.set(topic, new Set())
      topics.get(topic).add(ch)
      ch.state = 'joined'
      setTimeout(() => { cb?.('SUBSCRIBED'); sync(topic) }, 30)
      return ch
    },
    track(meta) { ch.meta = meta; setTimeout(() => sync(topic), 20); return Promise.resolve('ok') },
    presenceState() {
      const out = {}
      for (const c of topics.get(topic) ?? []) if (c.meta) out[c.key] = [c.meta]
      return out
    },
    send({ event, payload }) {
      for (const c of topics.get(topic) ?? []) if (c !== ch) setTimeout(() => c.fire('broadcast', event, { payload }), 5)
      return Promise.resolve('ok')
    },
    fire(type, event, arg) { for (const h of handlers) if (h.type === type && h.event === event) h.fn(arg) },
    leave() { ch.state = 'closed'; topics.get(topic)?.delete(ch); sync(topic) },
  }
  return ch
}
function sync(topic) { for (const c of topics.get(topic) ?? []) c.fire('presence', 'sync', {}) }
const fake = { channel: fakeChannel, removeChannel: ch => ch?.leave?.() }

// Microfone simulado: tom com envelope de "fala" (liga e desliga), para o medidor e o anel de quem fala.
function fakeMic(freq = 220, talk = true) {
  const ctx = new AudioContext()
  const osc = ctx.createOscillator(), gain = ctx.createGain(), out = ctx.createMediaStreamDestination()
  osc.type = 'sawtooth'; osc.frequency.value = freq
  gain.gain.value = 0
  osc.connect(gain).connect(out)
  osc.start()
  let on = false
  const timer = setInterval(() => { on = talk && !on; gain.gain.setTargetAtTime(on ? 0.08 : 0, ctx.currentTime, 0.03) }, 900)
  const [track] = out.stream.getAudioTracks()
  track.addEventListener('ended', () => { clearInterval(timer); ctx.close() })
  const stop = track.stop.bind(track)
  track.stop = () => { clearInterval(timer); ctx.close(); stop() }
  return out.stream
}

let patched = false
function patch() {
  if (patched) return
  patched = true
  Object.assign(supabase, fake)
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getUserMedia = async c => (c?.audio && !c.video ? fakeMic(330) : real(c))
}

export default function VoiceLab() {
  patch()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const bots = [
      { id: 'bot-ana', profileId: 'ana', name: 'ana', talk: true, freq: 180 },
      { id: 'bot-bia', profileId: 'bia', name: 'bia', talk: true, freq: 260, mute: true },
    ].map(b => {
      const room = new ScreenRoom({ supabase: fake, roomId: 'voz', me: { id: b.id, profileId: b.profileId, name: b.name, device: 'desktop' }, onChange: () => {} })
      room.join()
      room.voice.setDeaf(true) // as simuladas nao tocam nada (o som sai das caixas de quem testa)
      const gum = navigator.mediaDevices.getUserMedia
      setTimeout(async () => {
        navigator.mediaDevices.getUserMedia = async () => fakeMic(b.freq, b.talk)
        await room.voice.enableMic()
        navigator.mediaDevices.getUserMedia = gum
        if (b.mute) room.voice.setMuted(true)
      }, 600)
      return room
    })
    window.__bots = bots
    setReady(true)
    return () => bots.forEach(r => r.leave())
  }, [])
  return (
    <div style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}>
      <header className="main-head">
        <div className="main-title"><span>voz-teste</span></div>
        <div id="call-head-slot" className="head-slot"/>
      </header>
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {ready && <ScreenChannel channel={{ id: 'voz', name: 'voz' }} profile={{ id: 'qa', username: 'voce' }} chatChannel={null} onVoice={v => { window.__voiceCard = v }}/>}
      </div>
    </div>
  )
}
