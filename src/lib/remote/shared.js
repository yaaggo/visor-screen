// Qualidades e identidade dos aparelhos no controle remoto (usado pelo PC e por quem controla).

// Teto de cada qualidade. Abaixo dele a imagem se ajusta sozinha a banda (lib/adapt.js).
// start: ponto de partida da estimativa de banda; sem ele o WebRTC comeca em 300 kbps e os primeiros segundos borram.
export const QUALITIES = [
  { id: 'dados', label: 'Dados', height: 720, fps: 30, bitrate: 1_200_000, start: 800_000, audio: 48_000 },
  { id: 'auto', label: 'Equilibrado', height: 1080, fps: 60, bitrate: 5_000_000, start: 2_500_000, audio: 96_000 },
  { id: 'wifi', label: 'Wi-Fi', height: 1080, fps: 60, bitrate: 15_000_000, start: 8_000_000, audio: 160_000 },
]
export const quality = (id) => QUALITIES.find((q) => q.id === id) ?? QUALITIES[1]
const onCellular = () => navigator.connection?.type === 'cellular' || navigator.connection?.saveData
export const defaultQuality = () => localStorage.getItem('visor.remoteQuality') || (onCellular() ? 'dados' : 'auto')

// Estimativa de dados por hora (MB) para a qualidade: teto de video + audio opcional + ~6% de cabecalhos IP/UDP/RTP.
// Tela parada gasta bem menos que o teto (o encoder so manda o que muda).
export function estimateMBh(q, audio = false) {
  const bps = (q.bitrate + (audio ? q.audio : 0)) * 1.06
  return Math.round(bps * 3600 / 8 / 1e6)
}

export const rid = () => Math.random().toString(36).slice(2, 10)
export const sha256 = async (text) => {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
const randomHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('')

// Identidade deste aparelho como controller (token secreto que o host aprova uma vez).
export function deviceIdentity() {
  let id = localStorage.getItem('visor.remoteDevice')
  let token = localStorage.getItem('visor.remoteToken')
  if (!id || !token) {
    id = randomHex(8); token = randomHex(32)
    localStorage.setItem('visor.remoteDevice', id)
    localStorage.setItem('visor.remoteToken', token)
  }
  return { id, token, name: deviceName() }
}

export function deviceName() {
  const saved = localStorage.getItem('visor.remoteDeviceName')
  if (saved) return saved
  const ua = navigator.userAgent
  const android = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build|\))/)
  if (android?.[1] && !/^(K|wv)$/.test(android[1].trim())) return android[1].trim().slice(0, 32)
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return 'Android'
  if (window.visor?.desktop) return 'Visor PC'
  return /Windows/.test(ua) ? 'Navegador Windows' : /Mac/.test(ua) ? 'Navegador Mac' : 'Navegador'
}

// PCs ja usados por este aparelho: aparecem na lista mesmo desligados (e podem ser ligados pela rede no app Android).
const KNOWN_KEY = 'visor.remoteKnown'
export const knownHosts = () => { try { return JSON.parse(localStorage.getItem(KNOWN_KEY)) || [] } catch { return [] } }
const saveKnown = (list) => localStorage.setItem(KNOWN_KEY, JSON.stringify(list.slice(0, 8)))
export function rememberHost({ hostId, name, macs }) {
  if (hostId) saveKnown([{ hostId, name, macs: macs ?? [], seen: Date.now() }, ...knownHosts().filter((h) => h.hostId !== hostId)])
}
export const forgetHost = (hostId) => saveKnown(knownHosts().filter((h) => h.hostId !== hostId))

// ---- lado do PC
const TRUST_KEY = 'visor.remoteTrusted'
export const readTrusted = () => { try { return JSON.parse(localStorage.getItem(TRUST_KEY)) || [] } catch { return [] } }
export const writeTrusted = (list) => localStorage.setItem(TRUST_KEY, JSON.stringify(list))
export function hostId() {
  let id = localStorage.getItem('visor.remoteHostId')
  if (!id) { id = randomHex(8); localStorage.setItem('visor.remoteHostId', id) }
  return id
}
