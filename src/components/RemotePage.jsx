import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, Loader2, Monitor, MonitorSmartphone, ShieldCheck, Signal, Smartphone, Trash2, X } from 'lucide-react'
import { RemoteClient } from '../lib/remote/client.js'
import { QUALITIES, defaultQuality, estimateMBh, quality } from '../lib/remote/shared.js'
import RemoteSession from './RemoteSession.jsx'
import { Switch, fmtGB } from './remoteUi.jsx'
import { Segmented } from './ui.jsx'

// Controle remoto do proprio PC (mesma conta): lista os PCs com "Permitir controle" ligado, o pedido de acesso e, no
// desktop, este PC e a aprovacao de aparelhos novos. A sessao em si fica em RemoteSession.jsx.
export default function RemotePage({ profile, host, onBack, bus = null }) {
  const clientRef = useRef(null)
  const [c, setC] = useState({ hosts: [], state: 'idle', status: null })
  const [q, setQ] = useState(defaultQuality)

  useEffect(() => {
    const client = new RemoteClient({ uid: profile.id, onChange: setC, bus })
    clientRef.current = client
    if (import.meta.env.DEV) window.__remote = client
    client.start()
    return () => client.stop()
  }, [profile.id])

  const client = clientRef.current
  const inSession = ['connecting', 'live', 'reconnecting'].includes(c.state)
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
