// Atualizacao do app Android, com a mesma interface do atualizador do desktop (window.visor.checkUpdate/...).
// O manifesto fica no bucket privado (desktop-updates/android/latest.json); a ponte nativa (VisorNative) baixa
// o APK, confere o SHA-256 e abre o instalador do Android. Instalar sempre pede um toque do usuario.
const BASE = (import.meta.env?.VITE_SUPABASE_URL || '') + '/storage/v1/object/authenticated/desktop-updates/android/'
const stable = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/

function newer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  return (x.map((v, i) => v - y[i]).find(n => n !== 0) ?? 0) > 0
}

export function apkUpdater({ win = globalThis.window, fetchFn = (...a) => fetch(...a), base = BASE } = {}) {
  const native = win?.VisorNative
  if (!native?.downloadUpdate || !native.version) return null
  const listeners = new Set()
  let ready = null
  win.__visorApk = (state, version) => {
    if (state !== 'ready') return
    ready = version
    for (const fn of listeners) fn(version)
  }
  return {
    async checkUpdate(auth) {
      const resp = await fetchFn(base + 'latest.json', { cache: 'no-store', headers: { apikey: auth.key, Authorization: 'Bearer ' + auth.token } })
      if (!resp.ok) return null
      const info = await resp.json()
      const current = String(native.version())
      if (!stable.test(info.version) || !stable.test(current) || !/^[a-f0-9]{64}$/.test(info.sha256) ||
          !Number.isSafeInteger(info.size) || info.size <= 0 || !newer(info.version, current)) return null
      if (ready === info.version) return { version: info.version, ready: true }
      native.downloadUpdate(info.version, info.sha256, info.size, auth.key, auth.token)
      return { version: info.version, ready: false }
    },
    // 'opened': instalador aberto (o app fecha quando a nova versao instala; se a pessoa cancelar, o botao volta).
    // 'permission': o Android abriu a tela de permissao; o proximo toque instala.
    async installUpdate() {
      if (!ready) return false
      return native.installUpdate(ready)
    },
    onUpdateReady(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
}
