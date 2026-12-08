import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { LoaderCircle, RotateCw } from 'lucide-react'
import { supabase } from '../lib/supabase.js'
import { apkUpdater } from '../lib/apkUpdate.js'

async function credentials() {
  const {data:{session}} = await supabase.auth.getSession()
  if (!session) throw Error('Sessão encerrada')
  return {token:session.access_token,key:import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}
}

// Desktop: o main do Electron. Android: a ponte nativa (apkUpdate.js). Criado uma vez por pagina.
let apk
const updater = () => window.visor ?? (apk === undefined ? (apk = apkUpdater()) : apk)

// O main baixa a atualização em segundo plano assim que encontra uma versão nova.
// O ícone só aparece com o instalador pronto; o clique instala e reabre o Visor.
// No Android o clique abre o instalador do sistema (um toque em Instalar); away esconde o ícone fora do deck,
// onde o canto de cima tem os controles da sala.
export default function UpdateButton({ away = false }) {
  const [version,setVersion] = useState(null)
  const [installing,setInstalling] = useState(false)
  const [failed,setFailed] = useState(false)
  useEffect(()=>{
    const api=updater()
    if (!api?.checkUpdate) return
    let alive=true, checking=false
    async function check() {
      if(checking)return
      checking=true
      try { const r=await api.checkUpdate(await credentials()); if(alive)setVersion(r?.ready ? r.version : null) }
      catch {} finally {checking=false}
    }
    check()
    const interval=setInterval(check,15*60*1000)
    window.addEventListener('online',check)
    const off=api.onUpdateReady?.(v=>{ if(alive)setVersion(v) })
    return ()=>{alive=false;clearInterval(interval);window.removeEventListener('online',check);off?.()}
  },[])
  if(!version || away && !window.visor)return null
  const label=installing ? 'Instalando atualização' : failed ? 'Tentar atualizar novamente' : 'Atualizar para '+version
  // Portal no fim do body: o Electron aplica -webkit-app-region na ordem do documento, e as
  // barras de arrastar renderizadas depois do botao engoliam o clique (viravam 'arrastar janela').
  return createPortal(<button className={'desktop-update'+(window.visor?'':' is-mobile')} data-tip={label} aria-label={label} disabled={installing} onClick={async()=>{
    setInstalling(true); setFailed(false)
    try {
      const r=await updater().installUpdate(await credentials())
      if(!r || r==='missing') { setVersion(null); setInstalling(false) }
      else if(typeof r==='string') setInstalling(false) // Android: instalador ou permissao abertos; o app segue aberto
    }
    catch { setFailed(true); setInstalling(false) }
  }}>{installing?<LoaderCircle size={16} className="spin"/>:<RotateCw size={16}/>}</button>, document.body)
}
