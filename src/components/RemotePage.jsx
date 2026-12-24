import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, FolderOpen, Loader2, Monitor, MonitorSmartphone, Power, Send, Share2, ShieldCheck, Smartphone, Trash2, X } from 'lucide-react'
import { RemoteClient } from '../lib/remote/client.js'
import { QUALITIES, defaultQuality, estimateMBh, forgetHost, knownHosts } from '../lib/remote/shared.js'
import { inbox } from '../lib/remote/inbox.js'
import { canWake, wakePc } from '../lib/remote/device.js'
import RemoteSession from './RemoteSession.jsx'
import { Confirm, Row, Seeker, Switch, fmtGB, fmtWhen } from './remoteUi.jsx'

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

  // O que veio de "Compartilhar > Visor" segue assim que houver um PC conectado (ou agora, com a sessao aberta).
  const shared = useSyncExternalStore(inbox.subscribe, inbox.peek)
  useEffect(() => {
    const client = clientRef.current
    const deliver = () => {
      if (!client.canCall) return
      const got = inbox.take()
      if (!got) return
      if (got.files.length) client.fire({ t: 'shared', files: got.files })
      else if (/^https?:\/\/\S+$/i.test(got.text.trim())) client.rpc('open', { text: got.text.trim() }).then(() => client.fire({ t: 'notice', text: 'Aberto no PC' }), (e) => client.fire({ t: 'notice', text: e.message }))
      else { client.sendClip(got.text); client.fire({ t: 'notice', text: 'Texto copiado no PC' }) }
    }
    deliver()
    return client.onEvent((e) => { if (e.t === 'ready') setTimeout(deliver, 50) })
  }, [shared, profile.id])

  // PCs ja usados que nao estao online agora.
  const [known, setKnown] = useState(knownHosts)
  useEffect(() => setKnown(knownHosts()), [c.state, c.hosts.length])
  const away = c.status === 'SUBSCRIBED' || bus ? known.filter((k) => !c.hosts.some((h) => h.hostId === k.hostId)) : []
  const [waking, setWaking] = useState(null)
  useEffect(() => { if (!waking) return; const t = setTimeout(() => setWaking(null), 60000); return () => clearTimeout(t) }, [waking])

  const client = clientRef.current
  const inSession = ['connecting', 'live', 'reconnecting'].includes(c.state)
  const asking = ['asking', 'pending'].includes(c.state)
  const notice = { denied: 'Recusado no PC', busy: 'Em uso em outro aparelho', lost: 'Conexão encerrada', failed: 'Sem conexão' }[c.state]

  return <section className="server-hub remote-hub" aria-label="Controle remoto">
    <header className="hub-titlebar rc-bar">
      <div className="rc-tools">
        <button className="rc-icon" aria-label="Voltar ao deck" data-tip="Deck" onClick={onBack}><ArrowLeft size={17}/></button>
        <span className="rc-title"><MonitorSmartphone size={16} strokeWidth={1.8}/>Remoto</span>
      </div>
    </header>

    <div className="rc-body">
      {c.status === 'CHANNEL_ERROR' && <p className="rc-denied" role="alert"><ShieldCheck size={15}/>Sem acesso</p>}

      {shared && <div className="rc-group"><div className="rc-shared" role="status">
        <Share2 size={18}/>
        <span className="rc-host-text"><b>{shared.files.length ? (shared.files.length === 1 ? shared.files[0].name : shared.files.length + ' arquivos') : shared.text.slice(0, 80)}</b><small>Toque no PC para enviar</small></span>
        <button className="rc-icon" aria-label="Descartar" onClick={() => inbox.take()}><X size={16}/></button>
      </div></div>}

      <div className="rc-group">
        <span className="rc-label">Computadores</span>
        {c.hosts.length + away.length ? <ul className="rc-hosts">
          {c.hosts.map((h, i) => <li key={h.key} style={{ '--i': i }}>
            <button className="rc-host" disabled={asking}
              onClick={() => client.connect(h, { quality: q, filesOnly: !!shared?.files.length && known.some((k) => k.hostId === h.hostId) })}>
              <span className="rc-host-icon"><Monitor size={20} strokeWidth={1.6}/></span>
              <span className="rc-host-text"><b>{h.name}</b><small>{h.busy ? (h.by && h.by === client?.me.id ? 'sessão aberta neste aparelho' : 'em uso') : `${h.screens?.length || 1} ${h.screens?.length > 1 ? 'telas' : 'tela'}`}</small></span>
              <span className="rc-host-go"><ArrowRight size={17}/></span>
            </button>
            {known.some((k) => k.hostId === h.hostId) && <button className="rc-host-side" aria-label={'Arquivos de ' + h.name} data-tip="Só arquivos" disabled={asking}
              onClick={() => client.connect(h, { quality: q, filesOnly: true })}><FolderOpen size={19}/></button>}
          </li>)}
          {away.map((h, i) => <li key={h.hostId} className="is-away" style={{ '--i': c.hosts.length + i }}>
            <div className="rc-row">
              <span className="rc-host-icon"><Monitor size={20} strokeWidth={1.6}/></span>
              <span className="rc-host-text"><b>{h.name}</b><small>{waking === h.hostId ? 'ligando' : 'desligado · ' + fmtWhen(h.seen)}</small></span>
              <Confirm className="rc-icon rc-forget" aria-label={'Esquecer ' + h.name} ask="Esquecer?" onConfirm={() => { forgetHost(h.hostId); setKnown(knownHosts()) }}><Trash2 size={15}/></Confirm>
            </div>
            {canWake && h.macs?.length > 0 && <button className="rc-host-side" aria-label={'Ligar ' + h.name} data-tip="Ligar pela rede" onClick={() => { wakePc(h.macs); setWaking(h.hostId) }}>
              {waking === h.hostId ? <Loader2 className="rc-spin" size={19}/> : <Power size={19}/>}</button>}
          </li>)}
        </ul> : <div className="rc-empty"><Monitor size={26} strokeWidth={1.4}/><span>Nenhum PC online</span></div>}
      </div>

      <div className="rc-group">
        <span className="rc-label">Qualidade</span>
        <div className="rc-lines">{QUALITIES.map((x) => <Row key={x.id} title={x.label} sub={<span className="mono">{x.height}p {x.fps} fps · até {fmtGB(estimateMBh(x))}</span>} on={x.id === q}
          onClick={() => { setQ(x.id); localStorage.setItem('visor.remoteQuality', x.id) }}/>)}</div>
      </div>

      {host?.can && <HostCard host={host}/>}
    </div>

    {(asking || notice) && createPortal(<div className="rc-ask" role="dialog" aria-label="Conectando">
      <div className="rc-ask-card">
        {c.state === 'asking' && <><Seeker size={48}/><span>{c.target?.name}</span></>}
        {c.state === 'pending' && <><ShieldCheck size={22}/><span>Aprove no PC</span><b className="rc-code mono">{c.code}</b></>}
        {notice && <><X size={22}/><span>{notice}</span></>}
        {c.state === 'busy' ? <div className="rc-ask-row">
          <button className="rc-ask-close" onClick={() => client.disconnect()}>Agora não</button>
          <button className="rc-ask-close rc-primary" onClick={() => client.takeOver()}>Usar aqui</button>
        </div> : <button className="rc-ask-close" onClick={() => client.disconnect()}>{notice ? 'Ok' : 'Cancelar'}</button>}
      </div>
    </div>, document.body)}

    {inSession && createPortal(<RemoteSession client={client} c={c}/>, document.body)}
  </section>
}

// Arrastar arquivos do Explorador para ca manda para o celular.
function useDrop(host) {
  const [over, setOver] = useState(false)
  if (!host.drop) return [false, {}]
  return [over, {
    onDragOver: (e) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); setOver(true) },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false) },
    onDrop: (e) => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) void host.drop(e.dataTransfer.files) },
  }]
}

function HostCard({ host }) {
  const s = host.snap
  const [over, drop] = useDrop(host)
  return <div className="rc-group rc-this">
    <span className="rc-label">Este PC</span>
    <div className="rc-row">
      <span className="rc-host-icon"><Monitor size={20} strokeWidth={1.6}/></span>
      <span className="rc-host-text"><b>Permitir controle</b><small>{!host.available ? 'indisponível' : !host.enabled ? 'desligado' : s?.session ? s.session.name : s?.status === 'SUBSCRIBED' ? 'aguardando' : 'conectando'}</small></span>
      <Switch on={host.enabled} label="Permitir controle deste PC" disabled={!host.available} onChange={host.setEnabled}/>
    </div>
    {host.enabled && host.pick && s?.trusted?.length > 0 && <button className={'rc-row rc-drop' + (over ? ' is-over' : '')} onClick={() => host.pick()} {...drop}>
      <span className="rc-host-icon"><Send size={18} strokeWidth={1.7}/></span>
      <span className="rc-host-text"><b>Enviar ao celular</b><small>{s.waiting ? `${s.waiting} ${s.waiting === 1 ? 'arquivo espera' : 'arquivos esperam'} o celular` : 'Escolha ou arraste arquivos'}</small></span>
    </button>}
    {host.enabled && s?.trusted?.length > 0 && <ul className="rc-devices">
      {s.trusted.map((t) => <li key={t.device}>
        <Smartphone size={15}/><span>{t.name}</span>{t.admin && <ShieldCheck size={15} aria-label="Responde a avisos de administrador" data-tip="Acesso total"/>}
        <button className="rc-icon" aria-label={`Remover ${t.name}`} data-tip="Remover" onClick={() => host.forget(t.device)}><Trash2 size={14}/></button>
      </li>)}
    </ul>}
    {host.adminOff && s?.trusted?.some((t) => t.admin) && <Confirm className="rc-danger" ask="Desativar de todos?" onConfirm={() => host.adminOff()}><ShieldCheck size={16}/>Desativar acesso total</Confirm>}
  </div>
}

// ---------------------------------------------------------------- host (PC): aprovacao e aviso de sessao
export function RemoteHostOverlay({ host }) {
  const s = host?.snap
  const [shown, setShown] = useState(false)
  const [over, drop] = useDrop(host ?? {})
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
    {s.session && <div className={'rc-live-pill' + (over ? ' is-over' : '')} role="status" {...drop}>
      <i className="rc-dot"/><MonitorSmartphone size={14}/><span>{over ? 'Solte para enviar' : s.session.name}</span>
      {s.session.files && host.pick && <button aria-label="Enviar arquivos ao celular" data-tip="Enviar arquivos" onClick={() => host.pick()}><Send size={13}/></button>}
      <button aria-label="Encerrar controle remoto" data-tip="Encerrar" onClick={() => host.end()}><X size={14}/></button>
    </div>}
  </>, document.body)
}
