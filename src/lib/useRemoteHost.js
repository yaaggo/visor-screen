import { useEffect, useRef, useState } from 'react'
import { supabase } from './supabase.js'
import { remoteAllowed } from './remoteUsers.js'

// Este PC recebendo controle remoto (desktop, conta liberada, "Permitir" ligado). Vive no App, acima do Shell:
// continua com a janela escondida na bandeja (modo so-host, sem o app inteiro) e ao abrir/fechar a janela.
// Ligado, o processo principal deixa o Visor em segundo plano (background.cjs): inicia com o Windows, bandeja,
// fechar so esconde e o PC nao suspende.
export function useRemoteHost(profile) {
  const can = !!window.visor?.remote && !!profile && remoteAllowed(profile)
  const [available, setAvailable] = useState(false)
  const [enabled, setEnabled] = useState(() => localStorage.getItem('visor.remoteHost') === '1')
  const [snap, setSnap] = useState(null)
  const ref = useRef(null)
  useEffect(() => {
    if (!can) return
    let alive = true
    window.visor.remote.available().then(v => alive && setAvailable(!!v)).catch(() => {})
    return () => { alive = false }
  }, [can])
  // Mantem o processo principal em dia (o arquivo dele pode ter ficado para tras, ex.: outra conta ou helper ausente).
  useEffect(() => {
    if (!can || !available) return
    window.visor.remote.background?.(enabled)
  }, [can, available, enabled])
  useEffect(() => {
    if (!can || !available || !enabled) { setSnap(null); return }
    let host = null, alive = true
    import('./remote.js').then(({ RemoteHost }) => {
      if (!alive) return
      host = ref.current = new RemoteHost({ supabase, uid: profile.id, onChange: setSnap })
      host.start()
    })
    return () => { alive = false; host?.stop(); ref.current = null }
  }, [can, available, enabled, profile?.id])
  return {
    can, available, enabled, snap,
    setEnabled: v => { localStorage.setItem('visor.remoteHost', v ? '1' : '0'); setEnabled(v) },
    approve: () => ref.current?.approve(),
    deny: () => ref.current?.deny(),
    forget: device => ref.current?.forget(device),
    end: () => ref.current?.end('bye'),
  }
}
