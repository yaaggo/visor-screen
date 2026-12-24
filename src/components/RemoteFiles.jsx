import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  ArrowDown, ArrowDownUp, ArrowUp, ChevronRight, ClipboardPaste, Clock, Copy, Download, EllipsisVertical, Eye, File, FileArchive, FileAudio, FileCode, FileImage, FileText, FileVideo, Folder,
  FolderInput, FolderOpen, FolderPlus, HardDrive, Image, ListChecks, Monitor, Music, Pencil, Plus, RotateCw, Share2, Trash2, Upload, Video, X,
} from 'lucide-react'
import { canShare, extOf, openFile, pickFiles, shareFile } from '../lib/remote/device.js'
import { Confirm, Empty, Group, Loading, Menu, Row, fmtSize, fmtWhen, useDesk } from './remoteUi.jsx'
import { More, SearchField } from './RemotePanels.jsx'

// Arquivos do PC no celular: navegar, buscar, baixar, enviar para a pasta aberta e organizar. Ver docs/controle-remoto.md.

const KINDS = [
  [FileImage, 'jpg jpeg png gif webp bmp heic avif svg tif tiff psd ico'], [FileVideo, 'mp4 mkv mov webm avi m4v wmv'], [FileAudio, 'mp3 wav flac ogg m4a aac opus'],
  [FileArchive, 'zip rar 7z tar gz iso'], [FileText, 'pdf doc docx txt md rtf odt xls xlsx csv ppt pptx'], [FileCode, 'js jsx ts tsx json html css py rs c cpp h java cs go sh ps1 xml yml yaml sql'],
]
const kindOf = (name) => { const ext = extOf(name); return KINDS.find(([, list]) => list.split(' ').includes(ext))?.[0] ?? File }
const THUMBED = /\.(jpe?g|png|gif|bmp|webp|heic|avif|tiff?|mp4|mov|mkv|webm|avi|m4v|pdf|psd)$/i
const PLACE = { desktop: Monitor, downloads: Download, documents: FileText, pictures: Image, videos: Video, music: Music, drive: HardDrive }
const join = (dir, name) => (dir.endsWith('\\') ? dir : dir + '\\') + name
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many)

const thumbCache = new Map()
function useThumbs(client, paths) {
  const [, redraw] = useState(0)
  const want = paths.filter((p) => THUMBED.test(p) && !thumbCache.has(p)).slice(0, 16)
  const key = want.join('\n')
  useEffect(() => {
    if (!key) return
    let on = true
    client.rpc('thumbs', { paths: want }).then((r) => {
      if (thumbCache.size > 1500) thumbCache.clear()
      for (const p of want) thumbCache.set(p, r[p] ?? null)
      if (on) redraw((n) => n + 1)
    }).catch(() => {})
    return () => { on = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return thumbCache
}

export function FilesPanel({ s }) {
  const { client } = s
  const [at, setAt] = useState(() => s.memory.files ?? { path: null }) // path null = lugares; 'recent' = recentes
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState('') // busca enviada (espera parar de digitar)
  const [sort, setSort] = useState('at')
  const [item, setItem] = useState(null)     // arquivo aberto (acoes)
  const [picked, setPicked] = useState(null) // Set de caminhos na selecao multipla
  const [naming, setNaming] = useState(null) // { folder: true } | { path, name }
  const go = (path) => { setAt({ path }); s.memory.files = { path }; setQ(''); setAsked(''); setPicked(null); setItem(null) }
  useEffect(() => { const t = setTimeout(() => setAsked(q.trim().length > 1 ? q.trim() : ''), 350); return () => clearTimeout(t) }, [q])

  const root = at.path === null, recent = at.path === 'recent'
  const places = useDesk(client, 'places', null)
  const folder = useDesk(client, asked ? 'search' : recent ? 'recent' : root ? 'places' : 'list', asked ? { path: root || recent ? null : at.path, text: asked } : root || recent ? null : { path: at.path })
  const { data, error, load } = folder
  const items = useMemo(() => {
    const list = (Array.isArray(data) ? [] : data?.items ?? []).map((i) => ({ ...i, path: i.path ?? join(at.path ?? '', i.name) }))
    if (recent && !asked) return list
    const by = { at: (a, b) => b.at - a.at, name: (a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }), size: (a, b) => b.size - a.size }[sort]
    return list.sort((a, b) => b.dir - a.dir || (a.dir && sort === 'size' ? a.name.localeCompare(b.name, 'pt-BR') : by(a, b)))
  }, [data, sort, at.path, recent, asked])
  const [limit, setLimit] = useState(60)
  useEffect(() => setLimit(60), [at.path, asked, sort])
  const shown = items.slice(0, limit)
  const thumbs = useThumbs(client, [...(item ? [item.path] : []), ...shown.map((i) => i.path)])

  // Voltar do Android e a seta: fecha a acao, a selecao, a busca e depois sobe a pasta.
  const back = () => {
    if (naming) return setNaming(null), true
    if (item) return setItem(null), true
    if (picked) return setPicked(null), true
    if (q) return setQ(''), true
    if (!root) { go(recent ? null : data?.parent && !places.data?.some((p) => p.path === at.path) ? data.parent : null); return true }
    return false
  }
  s.back.current = back
  useEffect(() => () => { s.back.current = null }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const attempt = async (work, ok) => { try { const r = await work(); if (ok) s.toast(ok); return r } catch (e) { s.toast(e.message) } }
  const download = async (list) => {
    setItem(null); setPicked(null)
    const files = list.filter((i) => !i.dir), dirs = list.filter((i) => i.dir)
    if (dirs.length) s.toast('Compactando')
    // Pasta vai como .zip; muitos arquivos soltos vao um a um.
    for (const d of dirs) { const zip = await attempt(() => client.rpc('zip', { paths: [d.path] })); if (zip) files.push(zip) }
    if (files.length) { void client.transfers.download(files); s.toast(plural(files.length, 'arquivo baixando', 'arquivos baixando'), { label: 'Ver', run: () => s.open('transfers') }) }
  }
  const upload = async (accept) => {
    const files = await pickFiles(accept)
    if (!files.length) return
    s.toast(plural(files.length, 'arquivo enviando', 'arquivos enviando'))
    await client.transfers.upload(files, root || recent ? null : at.path)
    void load()
  }
  const copyOnPc = (paths) => attempt(() => client.rpc('clipfiles', { paths }), 'Copiado no PC').then(() => { setItem(null); setPicked(null) })
  const remove = (paths) => attempt(() => client.rpc('trash', { paths }), 'Na Lixeira').then(() => { setItem(null); setPicked(null); void load() })
  const toggle = (path) => setPicked((p) => { const next = new Set(p); if (!next.delete(path)) next.add(path); return next })

  const place = places.data?.find((p) => p.path === at.path)
  const title = asked ? 'Busca' : recent ? 'Recentes' : place?.name ?? (at.path ?? '').split('\\').filter(Boolean).pop()

  if (naming) return <NameForm naming={naming} onCancel={() => setNaming(null)} onSave={async (name) => {
    const done = naming.folder ? await attempt(() => client.rpc('mkdir', { path: at.path, name })) : await attempt(() => client.rpc('rename', { path: naming.path, name }))
    if (done) { setNaming(null); setItem(null); void load() }
  }}/>
  if (item) return <FileActions item={item} thumb={thumbs.get(item.path)} onBack={() => setItem(null)} actions={[
    [<Download size={18}/>, item.dir ? 'Baixar como .zip' : 'Baixar no celular', () => download([item])],
    item.dir && [<FolderOpen size={18}/>, 'Abrir pasta', () => go(item.path)],
    [<Monitor size={18}/>, 'Abrir no PC', () => attempt(() => client.rpc('openfile', { path: item.path }), 'Aberto no PC').then(() => s.close())],
    [<FolderInput size={18}/>, 'Mostrar na pasta', () => attempt(() => client.rpc('reveal', { path: item.path })).then(() => s.close())],
    [<Copy size={18}/>, 'Copiar no PC', () => copyOnPc([item.path])],
    [<Pencil size={18}/>, 'Renomear', () => setNaming({ path: item.path, name: item.name })],
  ].filter(Boolean)} onTrash={() => remove([item.path])}/>

  return <>
    <div className="rc-files-bar">
      <SearchField value={q} onChange={setQ} placeholder={root || recent ? 'Buscar no PC' : 'Buscar nesta pasta'}/>
      {!root && <Menu icon={<ArrowDownUp size={18}/>} label="Ordenar" items={[['at', 'Mais novos'], ['name', 'Nome'], ['size', 'Tamanho']].map(([id, label]) => ({ id, label, on: id === sort }))} onPick={setSort}/>}
      <Menu icon={<Plus size={19}/>} label="Adicionar" items={[{ id: 'media', label: 'Fotos e vídeos', icon: <Image size={16}/> }, { id: 'any', label: 'Arquivos', icon: <Upload size={16}/> },
        ...(!root && !recent ? [{ id: 'folder', label: 'Nova pasta', icon: <FolderPlus size={16}/> }] : [])]} onPick={(id) => (id === 'folder' ? setNaming({ folder: true, name: '' }) : upload(id === 'media' ? 'image/*,video/*' : ''))}/>
    </div>
    <TransferStrip s={s}/>
    {!root || asked ? <div className="rc-crumb">
      <button onClick={back} aria-label="Voltar"><ChevronRight size={16} className="is-back"/><b>{title}</b></button>
      {data?.items && <small className="mono">{items.length + (data.more ?? 0)}</small>}
      {items.length > 0 && <button className="rc-act" aria-label="Selecionar" data-tip="Selecionar" aria-pressed={!!picked} onClick={() => setPicked(picked ? null : new Set())}><ListChecks size={17}/></button>}
    </div> : null}

    {root && !asked ? <Places places={places} go={go} s={s} upload={upload}/>
      : !data ? error ? <Empty icon={<Folder size={24}/>}>{error}</Empty> : <Loading/>
        : !items.length ? <Empty icon={<FolderOpen size={24}/>}>{asked ? 'Nada encontrado' : 'Pasta vazia'}</Empty>
          : <ul className="rc-files">{shown.map((i) => <FileRow key={i.path} i={i} thumb={thumbs.get(i.path)} where={asked ? i.path.split('\\').slice(-3, -1).join(' › ') : null} picked={picked?.has(i.path)} picking={!!picked}
            onOpen={() => (picked ? toggle(i.path) : i.dir ? go(i.path) : setItem(i))} onMore={() => (picked ? toggle(i.path) : setItem(i))} onHold={() => { if (!picked) setPicked(new Set([i.path])) }}/>)}
          {items.length > limit && <More onSeen={() => setLimit(limit + 60)}/>}</ul>}

    {picked && <div className="rc-pickbar">
      <span className="mono">{picked.size}</span>
      <button disabled={!picked.size} onClick={() => download(items.filter((i) => picked.has(i.path)))}><Download size={18}/>Baixar</button>
      <button disabled={!picked.size} onClick={() => copyOnPc([...picked])}><Copy size={18}/>Copiar</button>
      <Confirm disabled={!picked.size} ask="Apagar?" onConfirm={() => remove([...picked])}><Trash2 size={18}/>Apagar</Confirm>
      <button aria-label="Cancelar seleção" onClick={() => setPicked(null)}><X size={18}/></button>
    </div>}
  </>
}

function Places({ places, go, s, upload }) {
  const { data, error } = places
  if (!data) return error ? <Empty icon={<HardDrive size={24}/>}>{error}</Empty> : <Loading/>
  return <>
    <div className="rc-pair">
      <button onClick={() => upload('image/*,video/*')}><Image size={17}/>Enviar fotos</button>
      <button onClick={() => upload('')}><Upload size={17}/>Enviar arquivos</button>
    </div>
    <Group label="Lugares">
      <Row icon={<Clock size={18}/>} title="Recentes" go onClick={() => go('recent')}/>
      <Row icon={<ClipboardPaste size={18}/>} title="Selecionados no PC" sub="Copia o que está marcado na tela" go onClick={() => s.act.grab()}/>
      {data.filter((p) => p.kind !== 'drive').map((p) => { const Icon = PLACE[p.kind]; return <Row key={p.path} icon={<Icon size={18}/>} title={p.name} go onClick={() => go(p.path)}/> })}
    </Group>
    <Group label="Discos">{data.filter((p) => p.kind === 'drive').map((p) => <Row key={p.path} icon={<HardDrive size={18}/>} title={p.name} sub={fmtSize(p.free) + ' livres de ' + fmtSize(p.total)} go onClick={() => go(p.path)}/>)}</Group>
  </>
}

function FileRow({ i, thumb, where, picked, picking, onOpen, onMore, onHold }) {
  const Icon = i.dir ? Folder : kindOf(i.name)
  const hold = useRef(0), held = useRef(false), from = useRef(null)
  const stop = () => clearTimeout(hold.current)
  return <li className={'rc-file' + (picked ? ' is-picked' : '')}>
    <button className="rc-file-main" onClick={() => { if (held.current) { held.current = false; return } onOpen() }}
      onPointerDown={(e) => { held.current = false; from.current = e.clientY; stop(); hold.current = setTimeout(() => { held.current = true; navigator.vibrate?.(12); onHold() }, 420) }}
      onPointerMove={(e) => { if (Math.abs(e.clientY - from.current) > 8) stop() }} onPointerUp={stop} onPointerCancel={stop} onContextMenu={(e) => e.preventDefault()}>
      <span className="rc-file-icon">{thumb ? <img src={thumb} alt=""/> : <Icon size={20} strokeWidth={1.6}/>}{picking && <i/>}</span>
      <span className="rc-line-text"><b>{i.name}</b><small className="mono">{where ?? (i.dir ? fmtWhen(i.at) : fmtSize(i.size) + ' · ' + fmtWhen(i.at))}</small></span>
    </button>
    {!picking && <button className="rc-act" aria-label={'Opções de ' + i.name} onClick={onMore}><EllipsisVertical size={17}/></button>}
  </li>
}

function FileActions({ item, thumb, actions, onTrash, onBack }) {
  const Icon = item.dir ? Folder : kindOf(item.name)
  return <div className="rc-file-page">
    <button className="rc-crumb-back" onClick={onBack} aria-label="Voltar"><ChevronRight size={16} className="is-back"/>Voltar</button>
    <div className="rc-file-head">
      <span>{thumb ? <img src={thumb} alt=""/> : <Icon size={34} strokeWidth={1.4}/>}</span>
      <b>{item.name}</b>
      <small className="mono">{item.dir ? fmtWhen(item.at) : fmtSize(item.size) + ' · ' + fmtWhen(item.at)}</small>
    </div>
    <Group>{actions.map(([icon, label, run]) => <Row key={label} icon={icon} title={label} onClick={run}/>)}</Group>
    <Confirm className="rc-danger" ask="Mover para a Lixeira?" onConfirm={onTrash}><Trash2 size={17}/>Apagar</Confirm>
  </div>
}

function NameForm({ naming, onSave, onCancel }) {
  const [name, setName] = useState(naming.name)
  const input = useRef(null)
  useEffect(() => {
    const el = input.current, dot = naming.name.lastIndexOf('.')
    el.focus()
    el.setSelectionRange(0, dot > 0 ? dot : naming.name.length) // so o nome, sem a extensao
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return <form className="rc-new" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()) }}>
    <span className="rc-label">{naming.folder ? 'Nova pasta' : 'Renomear'}</span>
    <input ref={input} value={name} onChange={(e) => setName(e.target.value)} aria-label="Nome" enterKeyHint="done" autoCapitalize="sentences"/>
    <div className="rc-pair"><button type="button" onClick={onCancel}>Cancelar</button><button className="rc-primary" disabled={!name.trim()}>Salvar</button></div>
  </form>
}

// ---------------------------------------------------------------- transferencias
export const useTransfers = (client) => useSyncExternalStore(client.transfers.subscribe, client.transfers.snapshot)
export function transferSum(list) {
  const live = list.filter((t) => t.state === 'run' || t.state === 'wait')
  const size = live.reduce((n, t) => n + t.size, 0)
  return { count: live.length, part: size ? live.reduce((n, t) => n + t.at, 0) / size : 0, speed: live.reduce((n, t) => n + t.speed, 0), left: size - live.reduce((n, t) => n + t.at, 0) }
}

function TransferStrip({ s }) {
  const { count, part, speed } = transferSum(useTransfers(s.client))
  if (!count) return null
  return <button className="rc-strip" style={{ '--v': part }} onClick={() => s.open('transfers')}>
    <b>{plural(count, 'arquivo', 'arquivos')}</b><small className="mono">{Math.round(part * 100)}%{speed > 0 && ' · ' + fmtSize(speed) + '/s'}</small><ChevronRight size={16}/>
  </button>
}

export function TransfersPanel({ s }) {
  const list = useTransfers(s.client), { transfers } = s.client
  if (!list.length) return <Empty icon={<ArrowDownUp size={24}/>}>Nenhum arquivo ainda</Empty>
  return <>
    <ul className="rc-files">{[...list].reverse().map((t) => {
      const live = t.state === 'run' || t.state === 'wait', done = t.state === 'done'
      const left = t.speed > 0 ? Math.ceil((t.size - t.at) / t.speed) : 0
      return <li key={t.id} className={'rc-file rc-transfer is-' + t.state} style={{ '--v': t.size ? t.at / t.size : done ? 1 : 0 }}>
        <span className="rc-file-icon">{t.kind === 'up' ? <ArrowUp size={18}/> : <ArrowDown size={18}/>}</span>
        <span className="rc-line-text"><b>{t.name}</b><small className="mono">{t.state === 'error' ? t.error : done ? fmtSize(t.size) + (t.kind === 'up' ? ' · no PC' : ' · no celular') : t.state === 'wait' ? 'na fila'
          : `${fmtSize(t.at)} de ${fmtSize(t.size)}${t.speed ? ` · ${fmtSize(t.speed)}/s` : ''}${left ? ` · ${left > 90 ? Math.round(left / 60) + ' min' : left + ' s'}` : ''}`}</small></span>
        {done && t.kind === 'up' && t.remote && <button className="rc-act" aria-label="Colar no PC" data-tip="Colar no PC" onClick={() => s.act.pasteFiles([t.remote.path])}><ClipboardPaste size={17}/></button>}
        {done && t.kind === 'down' && t.result && <button className="rc-act" aria-label="Abrir" data-tip="Abrir" onClick={() => openFile(t.result, t.name)}><Eye size={17}/></button>}
        {done && canShare(t.result) && <button className="rc-act" aria-label="Compartilhar" data-tip="Compartilhar" onClick={() => shareFile(t.result, t.name)}><Share2 size={17}/></button>}
        {t.state === 'error' && <button className="rc-act" aria-label="Tentar de novo" onClick={() => transfers.retry(t.id)}><RotateCw size={17}/></button>}
        {!done && <button className="rc-act" aria-label={live ? 'Cancelar' : 'Tirar da lista'} onClick={() => transfers.cancel(t.id)}><X size={17}/></button>}
      </li>
    })}</ul>
    {list.some((t) => t.state === 'done' || t.state === 'error') && <button className="rc-soft rc-center" onClick={() => transfers.clear()}>Limpar concluídos</button>}
  </>
}
