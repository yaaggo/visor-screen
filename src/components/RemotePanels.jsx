import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AppWindow, ArrowDownUp, BatteryCharging, BatteryMedium, Camera, ChevronsUpDown, ClipboardCopy, ClipboardPaste, Command, Copy, CornerDownLeft, Cpu, EyeOff,
  Files, Gauge, Globe, Hand, HardDrive, Keyboard, LayoutGrid, Lock, Maximize, Maximize2, MemoryStick, Minus, Monitor, MonitorDown, MonitorOff, Moon, Mouse, MousePointer2,
  MoveHorizontal, MoveVertical, Music, Pause, Pin, PinOff, Play, Plus, Power, RotateCcw, RotateCw, Search, Send, Settings2, ShieldCheck, SkipBack, SkipForward, SquareX, Trash2,
  Type, Volume1, Volume2, VolumeX, X, ZoomIn,
} from 'lucide-react'
import { VK, charToVk } from '../lib/remote/keys.js'
import { QUALITIES, estimateMBh } from '../lib/remote/shared.js'
import { canRotate, readClipboard, writeClipboard } from '../lib/remote/device.js'
import { usePref } from '../lib/remote/prefs.js'
import { Confirm, Empty, Group, Loading, Menu, Row, Seeker, Slider, Switch, fmtGB, fmtSize, plain, useDesk } from './remoteUi.jsx'

// Paineis da sessao do controle remoto. `s` = { client, c, desk, open, close, combo, key, toast, act } (RemoteSession.jsx).

export const PANELS = {
  home: 'Painel', windows: 'Janelas', files: 'Arquivos', transfers: 'Transferências', apps: 'Programas', keys: 'Atalhos', clip: 'Texto',
  perf: 'Desempenho', power: 'Energia', settings: 'Ajustes', quality: 'Qualidade', screens: 'Telas', gestures: 'Gestos', admin: 'Avisos e bloqueio',
}

// ---------------------------------------------------------------- painel inicial
export function HomePanel({ s }) {
  const { c, desk, client } = s
  const [buttons, setButtons] = usePref('remoteButtons')
  const tiles = [
    desk && ['Enviar', <Send size={19}/>, s.act.send],
    ['Colar', <ClipboardPaste size={19}/>, s.act.paste],
    ['Copiar', <Copy size={19}/>, s.act.copy],
    ['Foto da tela', <Camera size={19}/>, s.act.shot],
    ['Som', c.info?.audio ? <Volume2 size={19}/> : <VolumeX size={19}/>, () => client.setAudio(!c.info?.audio), !!c.info?.audio],
    desk && ['Privada', <EyeOff size={19}/>, () => { client.setPrivacy(!c.privacy); s.toast(c.privacy ? 'Tela do PC visível' : 'Tela do PC apagada') }, c.privacy],
    !s.fine && ['Botões', <Mouse size={19}/>, () => { setButtons(!buttons); s.close() }, buttons],
    !s.fine && canRotate && ['Girar', <RotateCw size={19}/>, s.act.rotate, s.turned],
  ].filter(Boolean)
  return <>
    {desk ? <MediaCard s={s}/> : <div className="rc-note"><MonitorDown size={16}/>Atualize o Visor no PC para ver tudo</div>}
    <div className="rc-tiles">
      {tiles.map(([label, icon, run, on]) => <button key={label} className={on ? 'is-on' : ''} aria-pressed={on ?? undefined} onClick={run}>{icon}<span>{label}</span></button>)}
    </div>
    <Group>
      {desk && <Row icon={<LayoutGrid size={18}/>} title="Programas" go onClick={() => s.open('apps')}/>}
      <Row icon={<Command size={18}/>} title="Atalhos" go onClick={() => s.open('keys')}/>
      <Row icon={<Type size={18}/>} title="Escrever e colar" go onClick={() => s.open('clip')}/>
      {desk && <Row icon={<Gauge size={18}/>} title="Desempenho" go onClick={() => s.open('perf')}/>}
      <Row icon={<Power size={18}/>} title="Energia" go onClick={() => s.open('power')}/>
      <Row icon={<Settings2 size={18}/>} title="Ajustes" go onClick={() => s.open('settings')}/>
    </Group>
  </>
}

const clock = (ms) => { const t = Math.max(0, Math.round(ms / 1000)), h = Math.floor(t / 3600); return (h ? h + ':' + String(Math.floor(t / 60) % 60).padStart(2, '0') : Math.floor(t / 60)) + ':' + String(t % 60).padStart(2, '0') }

function MediaCard({ s }) {
  const media = useDesk(s.client, 'media', null, 2500), vol = useDesk(s.client, 'volume', null, 4000)
  const m = media.data, v = vol.data
  const run = async (op, vk) => {
    if (m) await s.client.rpc('media', { op }).catch(() => {})
    else s.key(vk)
    setTimeout(media.load, 350)
  }
  const setVolume = (args) => s.client.rpc('volume', args).then((data) => data && vol.set(data)).catch(() => {})
  const Speaker = !v || v.mute || !v.level ? VolumeX : v.level < 50 ? Volume1 : Volume2
  return <div className="rc-media">
    <div className="rc-media-top">
      <span className="rc-media-art"><Music size={18}/></span>
      <span className="rc-line-text"><b>{m?.title || 'Mídia'}</b><small>{m?.artist || (m?.title ? m.app?.split('.')[0] : 'nada tocando')}</small></span>
      <button className="rc-act" aria-label="Anterior" onClick={() => run('prev', VK.PREV)}><SkipBack size={18}/></button>
      <button className="rc-act is-main" aria-label={m?.playing ? 'Pausar' : 'Tocar'} onClick={() => run('play', VK.PLAY)}>{m?.playing ? <Pause size={18}/> : <Play size={18}/>}</button>
      <button className="rc-act" aria-label="Próxima" onClick={() => run('next', VK.NEXT)}><SkipForward size={18}/></button>
    </div>
    {m?.dur > 0 && m.seek && <div className="rc-media-line mono"><small>{clock(m.pos)}</small>
      <Slider label="Posição" value={Math.min(m.pos, m.dur)} max={m.dur} step={1000} onChange={() => {}} onDone={(at) => s.client.rpc('media', { op: 'seek', at }).then(() => setTimeout(media.load, 400)).catch(() => {})}/>
      <small>{clock(m.dur)}</small></div>}
    <div className="rc-media-line">
      <button className={'rc-act' + (v?.mute ? ' is-on' : '')} aria-label={v?.mute ? 'Tirar do mudo' : 'Mudo'} onClick={() => setVolume({ mute: !v?.mute })}><Speaker size={18}/></button>
      <Slider label="Volume do PC" value={v?.level ?? 0} onChange={(level) => setVolume({ level, ...(v?.mute && level > 0 && { mute: false }) })}/>
      <small className="mono rc-media-n">{v?.level ?? 0}</small>
    </div>
  </div>
}

// ---------------------------------------------------------------- janelas
export function WindowsPanel({ s }) {
  const { data, error, load } = useDesk(s.client, 'windows', null, 4000)
  const shots = useDesk(s.client, 'shots', null)
  const [more, setMore] = useState(null)
  const list = data?.filter((w) => !w.own)
  const run = async (op, w) => {
    try { await s.client.rpc('win', { op, id: w.id }) } catch (e) { return s.toast(e.message) }
    if (op === 'focus' || op === 'here' || op === 'max') return s.close()
    setMore(null)
    setTimeout(load, 350)
  }
  const screens = s.c.info?.screens?.length ?? 1
  return <>
    <div className="rc-pair">
      <button onClick={() => { s.combo([VK.WIN, VK.D]); s.close() }}><Monitor size={16}/>Área de trabalho</button>
      <button onClick={() => { s.combo([VK.WIN, VK.TAB]); s.close() }}><AppWindow size={16}/>Ver todas</button>
    </div>
    {!list ? error ? <Empty icon={<AppWindow size={24}/>}>{error}</Empty> : <Loading/>
      : !list.length ? <Empty icon={<AppWindow size={24}/>}>Nenhuma janela aberta</Empty>
        : <ul className="rc-wins">{list.map((w) => <li key={w.id} className={(w.front ? 'is-front' : '') + (w.min ? ' is-min' : '')}>
          <button className="rc-win" onClick={() => run('focus', w)} aria-label={w.title}>
            <span className="rc-win-shot">{shots.data?.[w.id] ? <img src={shots.data[w.id]} alt=""/> : w.icon ? <img className="is-icon" src={w.icon} alt=""/> : <AppWindow size={24}/>}</span>
            <span className="rc-win-name">{w.icon && <img src={w.icon} alt=""/>}<b>{w.title}</b></span>
          </button>
          <button className="rc-win-more" aria-label={'Opções de ' + w.title} aria-expanded={more === w.id} onClick={() => setMore(more === w.id ? null : w.id)}><ChevronsUpDown size={15}/></button>
          {more === w.id && <div className="rc-win-ops">
            <button onClick={() => run('max', w)}><Maximize size={15}/>{w.max ? 'Restaurar' : 'Maximizar'}</button>
            {!w.min && <button onClick={() => run('min', w)}><Minus size={15}/>Minimizar</button>}
            {screens > 1 && <button onClick={() => run('here', w)}><Monitor size={15}/>Trazer para esta tela</button>}
            <button onClick={() => run('close', w)}><X size={15}/>Fechar</button>
          </div>}
        </li>)}</ul>}
  </>
}

// ---------------------------------------------------------------- programas
const iconCache = new Map()
export function AppsPanel({ s }) {
  const { data, error } = useDesk(s.client, 'apps', null)
  const [q, setQ] = useState('')
  const [pins, setPins] = usePref('remotePins')
  const [, redraw] = useState(0)
  const [limit, setLimit] = useState(40)
  useEffect(() => setLimit(40), [q])
  const list = useMemo(() => {
    if (!data) return []
    const words = plain(q).split(/\s+/).filter(Boolean)
    if (!words.length) return data
    const hit = data.filter((a) => words.every((w) => plain(a.name).includes(w)))
    return hit.sort((a, b) => plain(b.name).startsWith(words[0]) - plain(a.name).startsWith(words[0]))
  }, [data, q])
  const pinned = q ? [] : pins.filter((p) => data?.some((a) => a.id === p.id))
  const shown = list.slice(0, limit)
  // Icones so dos que aparecem: extrair todos custa dezenas de segundos no PC.
  const want = [...pinned, ...shown].map((a) => a.id).filter((id) => !iconCache.has(id)).slice(0, 12)
  const wantKey = want.join('\n')
  useEffect(() => {
    if (!wantKey) return
    let on = true
    s.client.rpc('icons', { ids: want }).then((r) => { for (const id of want) iconCache.set(id, r[id] ?? null); if (on) redraw((n) => n + 1) }).catch(() => {})
    return () => { on = false }
  }, [wantKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const launch = async (a) => { try { await s.client.rpc('launch', { id: a.id }); s.toast('Abrindo ' + a.name); s.close() } catch (e) { s.toast(e.message) } }
  const go = async () => { await s.client.rpc('open', { text: q }).then(() => s.close(), (e) => s.toast(e.message)) }
  const url = /^(https?:\/\/|[\w-]+\.[a-z]{2,})/i.test(q.trim())
  const line = (a, pin) => <Row key={(pin ? 'p' : '') + a.id} className="rc-app" icon={iconCache.get(a.id) ? <img src={iconCache.get(a.id)} alt=""/> : <AppWindow size={18}/>} title={a.name} role="button" tabIndex={0}
    onClick={() => launch(a)}
    right={<span className="rc-act" role="button" tabIndex={0} aria-label={(pins.some((p) => p.id === a.id) ? 'Soltar ' : 'Fixar ') + a.name}
      onClick={(e) => { e.stopPropagation(); setPins(pins.some((p) => p.id === a.id) ? pins.filter((p) => p.id !== a.id) : [...pins, { id: a.id, name: a.name }]) }}>
      {pins.some((p) => p.id === a.id) ? <PinOff size={15}/> : <Pin size={15}/>}</span>}/>
  return <>
    <SearchField value={q} onChange={setQ} placeholder="Programa, site ou busca" onEnter={() => (shown[0] && !url ? launch(shown[0]) : q.trim() && go())}/>
    {q.trim() && <Group><Row icon={<Globe size={18}/>} title={url ? 'Abrir site' : 'Buscar na web'} sub={q.trim()} go onClick={go}/></Group>}
    {!data ? error ? <Empty icon={<LayoutGrid size={24}/>}>{error}</Empty> : <Loading/> : <>
      {pinned.length > 0 && <Group label="Fixados">{pinned.map((a) => line(a, true))}</Group>}
      <Group label={pinned.length ? 'Todos' : null}>{shown.map((a) => line(a))}</Group>
      {list.length > limit && <More onSeen={() => setLimit(limit + 40)}/>}
    </>}
  </>
}
// Fim da lista visivel: carrega mais.
export function More({ onSeen }) {
  const el = useRef(null), fn = useRef(onSeen)
  fn.current = onSeen
  useEffect(() => { const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) fn.current() }, { rootMargin: '300px' }); io.observe(el.current); return () => io.disconnect() })
  return <div ref={el} className="rc-more-end"/>
}
export function SearchField({ value, onChange, placeholder, onEnter }) {
  return <label className="rc-search"><Search size={16}/>
    <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} autoCapitalize="none" autoCorrect="off" enterKeyHint="go"
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); onEnter?.() } }}/>
    {value && <button aria-label="Limpar" onClick={() => onChange('')}><X size={15}/></button>}
  </label>
}

// ---------------------------------------------------------------- atalhos
const { CTRL, ALT, SHIFT, WIN } = VK
const SHORTCUTS = [
  ['Windows', [['Iniciar', [WIN]], ['Buscar', [WIN, VK.S]], ['Alternar janela', [ALT, VK.TAB]], ['Explorador', [WIN, VK.E]], ['Executar', [WIN, VK.R]], ['Gerenciador', [CTRL, SHIFT, VK.ESC]],
    ['Recortar tela', [WIN, SHIFT, VK.S]], ['Janela à esquerda', [WIN, VK.LEFT]], ['Janela à direita', [WIN, VK.RIGHT]], ['Fechar janela', [ALT, VK.F4]], ['Área de transf.', [WIN, VK.V]], ['Emojis', [WIN, 0xBE]]]],
  ['Edição', [['Copiar', [CTRL, VK.C]], ['Colar', [CTRL, VK.V]], ['Recortar', [CTRL, VK.X]], ['Desfazer', [CTRL, VK.Z]], ['Refazer', [CTRL, VK.Y]], ['Selecionar tudo', [CTRL, VK.A]],
    ['Salvar', [CTRL, VK.S]], ['Procurar', [CTRL, VK.F]], ['Imprimir', [CTRL, VK.P]]]],
  ['Navegador', [['Nova aba', [CTRL, VK.T]], ['Fechar aba', [CTRL, VK.W]], ['Reabrir aba', [CTRL, SHIFT, VK.T]], ['Próxima aba', [CTRL, VK.TAB]], ['Endereço', [CTRL, VK.L]], ['Voltar', [ALT, VK.LEFT]],
    ['Recarregar', [VK.F5]], ['Ampliar', [CTRL, 0xBB]], ['Reduzir', [CTRL, 0xBD]]]],
  ['Vídeo e slides', [['Tela cheia', [VK.F11]], ['Pausar', [VK.SPACE]], ['Voltar', [VK.LEFT]], ['Avançar', [VK.RIGHT]], ['Apresentar', [VK.F5]], ['Sair', [VK.ESC]]]],
]
const NAMES = { [CTRL]: 'Ctrl', [ALT]: 'Alt', [SHIFT]: 'Shift', [WIN]: 'Win', [VK.TAB]: 'Tab', [VK.ESC]: 'Esc', [VK.ENTER]: 'Enter', [VK.SPACE]: 'Espaço', [VK.DEL]: 'Del', [VK.LEFT]: '←', [VK.RIGHT]: '→', [VK.UP]: '↑', [VK.DOWN]: '↓', 0xBB: '+', 0xBD: '−', 0xBE: '.', [VK.BACK]: '⌫' }
const keyName = (vk) => NAMES[vk] ?? (vk >= 0x70 && vk <= 0x7B ? 'F' + (vk - 0x6F) : String.fromCharCode(vk))
const comboName = (vks) => vks.map(keyName).join(' ')
const SPECIAL = [VK.ENTER, VK.TAB, VK.ESC, VK.SPACE, VK.DEL, VK.LEFT, VK.RIGHT, VK.UP, VK.DOWN, ...Array.from({ length: 12 }, (_, i) => 0x70 + i)]

export function KeysPanel({ s }) {
  const [mine, setMine] = usePref('remoteKeysMine')
  const [adding, setAdding] = useState(false)
  const button = ([label, vks]) => <button key={label + vks} onClick={() => s.combo(vks)}><b>{label}</b><small>{comboName(vks)}</small></button>
  return <>
    {adding ? <NewShortcut onDone={(item) => { if (item) setMine([...mine, item]); setAdding(false) }}/> : <Group label="Meus">
      <div className="rc-combos">{mine.map((m, i) => <span key={i}>{button([m.name || comboName(m.vks), m.vks])}
        <Confirm className="rc-combo-x" aria-label={'Apagar ' + (m.name || comboName(m.vks))} ask={<Trash2 size={13}/>} onConfirm={() => setMine(mine.filter((_, k) => k !== i))}><X size={13}/></Confirm></span>)}
        <button className="is-new" onClick={() => setAdding(true)}><Plus size={17}/><small>Novo</small></button></div>
    </Group>}
    {SHORTCUTS.map(([label, list]) => <Group key={label} label={label}><div className="rc-combos">{list.map(button)}</div></Group>)}
  </>
}
function NewShortcut({ onDone }) {
  const [mods, setMods] = useState([])
  const [main, setMain] = useState(0)
  const [name, setName] = useState('')
  const vks = [...[CTRL, ALT, SHIFT, WIN].filter((v) => mods.includes(v)), ...(main ? [main] : [])]
  return <Group label="Novo atalho">
    <div className="rc-new">
      <div className="rc-new-mods">{[CTRL, ALT, SHIFT, WIN].map((v) => <button key={v} aria-pressed={mods.includes(v)} className={mods.includes(v) ? 'is-on' : ''} onClick={() => setMods(mods.includes(v) ? mods.filter((x) => x !== v) : [...mods, v])}>{keyName(v)}</button>)}</div>
      <div className="rc-new-key">
        <input aria-label="Tecla" placeholder="Tecla" autoCapitalize="characters" maxLength={2} value={main && !SPECIAL.includes(main) ? keyName(main) : ''} onChange={(e) => { const ch = e.target.value.slice(-1); setMain(charToVk(ch)) }}/>
        <Menu icon={<><Keyboard size={16}/>{SPECIAL.includes(main) ? keyName(main) : 'Especial'}</>} label="Tecla especial" items={SPECIAL.map((v) => ({ id: v, label: keyName(v), on: v === main }))} onPick={setMain}/>
      </div>
      <input aria-label="Nome" placeholder="Nome (opcional)" maxLength={18} value={name} onChange={(e) => setName(e.target.value)}/>
      <div className="rc-pair"><button onClick={() => onDone(null)}>Cancelar</button><button className="rc-primary" disabled={!vks.length} onClick={() => onDone({ name: name.trim(), vks })}>Salvar</button></div>
    </div>
  </Group>
}

// ---------------------------------------------------------------- escrever e area de transferencia
export function ClipPanel({ s }) {
  const [text, setText] = useState('')
  const send = (enter) => { if (!text) return; s.act.pasteText(text, enter); setText('') }
  const fromPhone = async () => { const t = await readClipboard(); if (t) setText(t); else s.toast(t === null ? 'Cole no campo' : 'Nada copiado') }
  return <>
    <div className="rc-write">
      <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Escreva, dite ou cole aqui" aria-label="Texto para o PC" rows={4}/>
      <div>
        <button className="rc-act" aria-label="Pegar do celular" data-tip="Pegar do celular" onClick={fromPhone}><ClipboardPaste size={18}/></button>
        <button className="rc-act" aria-label="Pegar do PC" data-tip="Pegar do PC" onClick={() => s.client.sendCtl({ t: 'getclip' })}><ClipboardCopy size={18}/></button>
        <button className="rc-soft" disabled={!text} onClick={() => send(true)}><CornerDownLeft size={16}/>Com Enter</button>
        <button className="rc-soft rc-primary" disabled={!text} onClick={() => send(false)}><Send size={16}/>Colar no PC</button>
      </div>
    </div>
    {s.c.clips?.length > 0 && <Group label="Copiados">{s.c.clips.map((x) => <Row key={x.text} className="is-clip" icon={x.from === 'pc' ? <Monitor size={17}/> : <Hand size={17}/>} title={x.text.trim().slice(0, 160)}
      onClick={async () => { s.toast(await writeClipboard(x.text) ? 'Copiado' : 'Não deu para copiar') }}
      right={<span className="rc-act" role="button" tabIndex={0} aria-label="Colar no PC" onClick={(e) => { e.stopPropagation(); s.act.pasteText(x.text) }}><Send size={15}/></span>}/>)}</Group>}
  </>
}

// ---------------------------------------------------------------- desempenho
const uptime = (sec) => { const h = Math.floor(sec / 3600); return h >= 24 ? Math.floor(h / 24) + ' d ' + h % 24 + ' h' : h ? h + ' h ' + Math.floor(sec % 3600 / 60) + ' min' : Math.floor(sec / 60) + ' min' }
export function PerfPanel({ s }) {
  const { data, error, load } = useDesk(s.client, 'status', null, 2000)
  const places = useDesk(s.client, 'places', null)
  const [by, setBy] = useState('mem')
  if (!data) return error ? <Empty icon={<Gauge size={24}/>}>{error}</Empty> : <Loading/>
  const mem = data.mem.used / data.mem.total * 100
  const procs = [...data.procs].sort((a, b) => b[by] - a[by])
  return <>
    <div className="rc-meters">
      <Meter icon={<Cpu size={16}/>} label="Processador" value={data.cpu ?? 0} text={data.cpu == null ? '…' : data.cpu + '%'}/>
      <Meter icon={<MemoryStick size={16}/>} label="Memória" value={mem} text={fmtSize(data.mem.used) + ' de ' + fmtSize(data.mem.total)}/>
      {places.data?.filter((p) => p.kind === 'drive').map((d) => <Meter key={d.path} icon={<HardDrive size={16}/>} label={d.name} value={(1 - d.free / d.total) * 100} text={fmtSize(d.free) + ' livres'}/>)}
    </div>
    <div className="rc-facts">{data.onBattery ? <BatteryMedium size={14}/> : <BatteryCharging size={14}/>}{data.onBattery ? 'Na bateria' : 'Na tomada'}<i/>Ligado há {uptime(data.uptime)}</div>
    <div className="rc-lines">
      <span className="rc-label rc-label-row">Programas abertos<Menu icon={<ArrowDownUp size={15}/>} label="Ordenar" items={[{ id: 'mem', label: 'Memória', on: by === 'mem' }, { id: 'cpu', label: 'Processador', on: by === 'cpu' }]} onPick={setBy}/></span>
      {procs.slice(0, 25).map((p) => <Row key={p.exe} title={p.name} sub={<span className="mono">{fmtSize(p.mem)} · {String(p.cpu).replace('.', ',')}%{p.count > 1 && ` · ${p.count}`}</span>}
        right={!p.locked && <Confirm className="rc-small" aria-label={'Encerrar ' + p.name} ask="Encerrar" onConfirm={async () => { const ok = await s.client.rpc('kill', { name: p.exe }).catch(() => false); s.toast(ok ? p.name + ' encerrado' : 'O Windows não deixou'); void load() }}><SquareX size={17}/></Confirm>}/>)}
    </div>
  </>
}
const Meter = ({ icon, label, value, text }) => <div className="rc-meter">{icon}<span>{label}</span><small className="mono">{text}</small><i style={{ '--v': Math.min(100, value) / 100 }}/></div>

// ---------------------------------------------------------------- energia
export function PowerPanel({ s }) {
  const [asked, setAsked] = useState(null)
  const run = (op) => {
    if (op === 'lock') s.client.sendCtl({ t: 'lock' })
    else s.client.rpc('power', { op }).then((ok) => { if (!ok) s.toast('O Windows não deixou') }, (e) => s.toast(e.message))
    s.close()
  }
  const items = [
    s.desk && ['screenoff', <MonitorOff size={18}/>, 'Apagar o monitor', 'Volta ao mexer no mouse'],
    ['lock', <Lock size={18}/>, 'Bloquear', s.c.adminOn ? 'Dá para desbloquear por aqui' : 'A senha só entra no PC'],
    s.desk && ['sleep', <Moon size={18}/>, 'Suspender', 'Acorda no PC ou pela mesma rede'],
    s.desk && ['restart', <RotateCcw size={18}/>, 'Reiniciar', 'O acesso volta depois de entrar no Windows'],
    s.desk && ['shutdown', <Power size={18}/>, 'Desligar', 'Fecha tudo sem salvar'],
  ].filter(Boolean)
  return <Group>{items.map(([op, icon, label, note]) => <Row key={op} icon={icon} title={label} sub={asked === op ? note : null} className={asked === op ? 'is-asked' : ''}
    onClick={() => (op === 'screenoff' ? run(op) : setAsked(asked === op ? null : op))}
    right={asked === op && <span className="rc-soft rc-primary" role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); run(op) }}>Confirmar</span>}/>)}</Group>
}

// ---------------------------------------------------------------- ajustes
export function SettingsPanel({ s }) {
  const { client, c } = s
  const q = QUALITIES.find((x) => x.id === (c.info?.quality ?? client.quality)) ?? QUALITIES[1]
  const screens = c.info?.screens ?? []
  const [mode, setMode] = usePref('remoteMode')
  const [speed, setSpeed] = usePref('remoteSpeed')
  const [scroll, setScroll] = usePref('remoteScroll')
  const [auto, setAuto] = usePref('remoteAutoKeys')
  const [sync, setSync] = usePref('remoteSync')
  return <>
    <Group label="Imagem e som">
      <Row icon={<Gauge size={18}/>} title="Qualidade" sub={q.label} go onClick={() => s.open('quality')}/>
      {screens.length > 1 && <Row icon={<Monitor size={18}/>} title="Tela" sub={screens.find((x) => x.sourceId === c.info?.screen)?.name} go onClick={() => s.open('screens')}/>}
      <Row icon={<Volume2 size={18}/>} title="Som do PC aqui" right={<Switch on={!!c.info?.audio} label="Som do PC" onChange={(on) => client.setAudio(on)}/>}/>
    </Group>
    {!s.fine && <Group label="Toque">
      <Row icon={<MousePointer2 size={18}/>} title="Touchpad" sub="O dedo move o cursor" on={mode === 'pad'} onClick={() => setMode('pad')}/>
      <Row icon={<Hand size={18}/>} title="Toque direto" sub="Clica onde o dedo toca" on={mode === 'touch'} onClick={() => setMode('touch')}/>
      <Row icon={<MoveHorizontal size={18}/>} title="Cursor" right={<Slider label="Velocidade do cursor" value={speed} min={0.6} max={3.4} step={0.2} onChange={setSpeed}/>}/>
      <Row icon={<MoveVertical size={18}/>} title="Rolagem" right={<Slider label="Velocidade da rolagem" value={scroll} min={0.4} max={2.6} step={0.2} onChange={setScroll}/>}/>
      <Row icon={<Command size={18}/>} title="Gestos" go onClick={() => s.open('gestures')}/>
    </Group>}
    {s.c.caps?.includes('admin') && <Group label="Acesso total">
      <Row icon={<ShieldCheck size={18}/>} title="Avisos e bloqueio" sub={s.c.adminOn ? 'Ativado neste celular' : 'Responder ao Windows e desbloquear o PC'} go onClick={() => s.open('admin')}/>
    </Group>}
    {s.desk && <Group label="Automático">
      {!s.fine && <Row icon={<Keyboard size={18}/>} title="Teclado ao tocar em texto" right={<Switch on={auto} label="Teclado automático" onChange={(on) => { setAuto(on); client.sendCtl({ t: 'edit', on }) }}/>}/>}
      <Row icon={<Files size={18}/>} title="Copiou no PC, copia aqui" right={<Switch on={sync} label="Área de transferência automática" onChange={(on) => { setSync(on); client.sendCtl({ t: 'sync', on }) }}/>}/>
    </Group>}
  </>
}
// Autorizar este celular a responder a avisos de administrador e a desbloquear o PC. A aprovacao e na tela do PC.
export function AdminPanel({ s }) {
  const [code, setCode] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { s.client.adminCode().then(setCode, () => setCode('')) }, [s.client])
  const { adminOn, adminNote } = s.c
  const on = adminOn && !adminNote
  const start = async () => {
    setBusy(true)
    try { await s.client.setupAdmin(); s.toast('Ativado') } catch (e) { s.toast(e.message) } finally { setBusy(false) }
  }
  return <div className="rc-admin">
    <span className="rc-admin-mark">{busy ? <Seeker size={52}/> : on ? <ShieldCheck size={34} strokeWidth={1.6}/> : <Lock size={32} strokeWidth={1.6}/>}</span>
    <b>{busy ? 'Aprove no PC' : on ? 'Ativado neste celular' : 'Ainda desativado'}</b>
    {busy ? <><b className="rc-code mono">{code}</b><small>O Windows pergunta duas vezes. Confira se o código é o mesmo.</small></>
      : on ? <small>Avisos de administrador e a tela de bloqueio aparecem aqui.</small>
        : <><small>{adminNote ?? 'Você precisa estar no PC para aprovar.'}</small><small>Quem usar este celular desbloqueado terá controle total do computador.</small></>}
    {!busy && (on ? <Confirm className="rc-danger" ask="Desativar mesmo?" onConfirm={() => s.client.forgetAdmin()}>Desativar neste celular</Confirm>
      : <button className="rc-soft rc-primary" disabled={!code} onClick={start}>Ativar</button>)}
  </div>
}
export function QualityPanel({ s }) {
  const now = s.c.info?.quality ?? s.client.quality
  return <Group>{QUALITIES.map((q) => <Row key={q.id} title={q.label} sub={`${q.height}p ${q.fps} fps · até ${fmtGB(estimateMBh(q, s.c.info?.audio))}`} on={q.id === now} onClick={() => s.client.setQuality(q.id)}/>)}</Group>
}
export function ScreensPanel({ s }) {
  return <Group>{(s.c.info?.screens ?? []).map((x) => <Row key={x.sourceId} icon={<Monitor size={18}/>} title={x.name} sub={x.width ? `${x.width}×${x.height}` : null} on={x.sourceId === s.c.info?.screen} onClick={() => { s.client.setScreen(x.sourceId); s.close() }}/>)}</Group>
}
const GESTURES = [
  ['Um dedo', [[<MousePointer2 size={18}/>, 'Toque', 'Clicar'], [<Mouse size={18}/>, 'Segurar', 'Botão direito'], [<Hand size={18}/>, 'Toque duplo e arrastar', 'Arrastar']]],
  ['Dois dedos', [[<MoveVertical size={18}/>, 'Deslizar', 'Rolar'], [<ZoomIn size={18}/>, 'Pinça', 'Zoom'], [<Mouse size={18}/>, 'Toque', 'Botão direito']]],
  ['Três dedos', [[<MoveHorizontal size={18}/>, 'Para os lados', 'Trocar de janela'], [<AppWindow size={18}/>, 'Para cima', 'Todas as janelas'], [<Monitor size={18}/>, 'Para baixo', 'Área de trabalho'], [<Maximize2 size={18}/>, 'Toque', 'Esconder os controles']]],
]
export const GesturesPanel = () => GESTURES.map(([label, list]) => <Group key={label} label={label}>{list.map(([icon, how, what]) => <Row key={how} icon={icon} title={what} sub={how}/>)}</Group>)
