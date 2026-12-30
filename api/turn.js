// Vercel Function: servidores ICE. STUN para todos; os retransmissores (TURN) so para o dono da cota ou para quem esta
// numa call (?room=<canal>) com ele. O banco decide: public.relay_allowed.
//   TURN_URLS, TURN_USERNAME, TURN_CREDENTIAL     retransmissor principal (URLs separadas por virgula)
//   TURN2_URLS, TURN2_USERNAME, TURN2_CREDENTIAL  reserva opcional, de outro servico
//   CLOUDFLARE_TURN_KEY_ID, CLOUDFLARE_TURN_API_TOKEN  alternativa com credenciais temporarias
const STUN = { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }
const TTL = 86400
const HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Max-Age': '86400',
}
const reply = (body) => new Response(JSON.stringify(body), { headers: HEADERS })

const UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
async function allowed(request) {
  const authorization = request.headers.get('authorization')
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: apikey } = process.env
  if (!/^Bearer \S+$/.test(authorization ?? '') || !url || !apikey) return false
  try {
    const room = new URL(request.url).searchParams.get('room')
    const r = await fetch(`${url}/rest/v1/rpc/relay_allowed`, {
      method: 'POST',
      headers: { apikey, Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_room: UUID.test(room ?? '') ? room : null }),
      signal: AbortSignal.timeout(3000),
    })
    return r.ok && await r.json() === true
  } catch { return false }
}

function fixed(prefix) {
  const urls = (process.env[`${prefix}_URLS`] ?? '').split(',').map((u) => u.trim()).filter((u) => /^turns?:/i.test(u))
  const username = process.env[`${prefix}_USERNAME`]?.trim()
  const credential = process.env[`${prefix}_CREDENTIAL`]?.trim()
  return urls.length && username && credential ? [{ urls, username, credential }] : []
}

async function cloudflare() {
  const { CLOUDFLARE_TURN_KEY_ID: id, CLOUDFLARE_TURN_API_TOKEN: token } = process.env
  if (!id || !token) return []
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TTL }),
      signal: AbortSignal.timeout(3000),
    })
    return r.ok ? [(await r.json()).iceServers].flat() : []
  } catch { return [] }
}

export function OPTIONS() { return new Response(null, { status: 204, headers: HEADERS }) }

export async function GET(request) {
  if (!await allowed(request)) return reply({ iceServers: [STUN] })
  return reply({ iceServers: [STUN, ...fixed('TURN'), ...fixed('TURN2'), ...await cloudflare()], ttl: TTL })
}
