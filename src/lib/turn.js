// Servidores ICE para todas as conexoes (sala, voz e controle remoto). O login e a sala vao junto: /api/turn so entrega
// o retransmissor ao dono da cota ou a quem esta numa call com ele.
import { API_BASE } from './env.js'
import { createIceLoader } from './ice.js'
import { createRelayMeter } from './relay.js'
import { supabase } from './supabase.js'

const token = async () => (await supabase.auth.getSession()).data.session?.access_token
const url = `${API_BASE}/api/turn`
export const loadIce = createIceLoader(url, token)
export const roomIce = (room) => createIceLoader(`${url}?room=${encodeURIComponent(room)}`, token)

const meter = createRelayMeter({
  storage: globalThis.localStorage,
  send: async (bytes) => !(await supabase.rpc('relay_add', { p_bytes: Math.round(bytes) })).error,
})
export const watchRelay = meter.watch
addEventListener('pagehide', meter.save)

// Uso do mes em bytes; nulo para quem nao e o dono da cota.
export async function relayMonth() {
  const { data, error } = await supabase.rpc('relay_month')
  return error || data == null ? null : Number(data)
}
