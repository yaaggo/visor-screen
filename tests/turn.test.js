import test from 'node:test'
import assert from 'node:assert/strict'
import { GET, OPTIONS } from '../api/turn.js'
import { createIceLoader } from '../src/lib/ice.js'
import { RELAY_BITRATE, viewerBitrate } from '../src/lib/quality.js'

const ENV = {
  VITE_SUPABASE_URL: 'https://auth.test', VITE_SUPABASE_PUBLISHABLE_KEY: 'pk',
  TURN_URLS: 'turn:a.test:3478, turn:a.test:3478?transport=tcp', TURN_USERNAME: 'ua', TURN_CREDENTIAL: 'ca',
  TURN2_URLS: 'turns:b.test:443?transport=tcp', TURN2_USERNAME: 'ub', TURN2_CREDENTIAL: 'cb',
}
function setup(t, env = ENV, auth = async () => Response.json(true)) {
  const old = { ...process.env }
  for (const key of Object.keys(process.env)) if (/^(TURN|CLOUDFLARE_TURN|VITE_SUPABASE)/.test(key)) delete process.env[key]
  Object.assign(process.env, env)
  t.after(() => { for (const key of Object.keys(ENV)) delete process.env[key]; Object.assign(process.env, old) })
  return t.mock.method(globalThis, 'fetch', auth).mock
}
const ask = async (token, query = '') => (await GET(new Request('https://visor.test/api/turn' + query, { headers: token ? { Authorization: `Bearer ${token}` } : {} }))).json()
const hasTurn = ({ iceServers }) => iceServers.some((s) => [s.urls].flat().some((u) => /^turns?:/.test(u)))

test('quem o banco libera recebe todos os retransmissores configurados', async (t) => {
  const fetches = setup(t)
  const { iceServers, ttl } = await ask('ok')
  assert.deepEqual(iceServers.slice(1), [
    { urls: ['turn:a.test:3478', 'turn:a.test:3478?transport=tcp'], username: 'ua', credential: 'ca' },
    { urls: ['turns:b.test:443?transport=tcp'], username: 'ub', credential: 'cb' },
  ])
  assert.ok(ttl > 0)
  assert.equal(fetches.calls[0].arguments[1].headers.Authorization, 'Bearer ok')
})

test('o banco decide pela call: sem o dono nela, só STUN', async (t) => {
  const fetches = setup(t, ENV, async () => Response.json(false))
  const room = '0b1c2d3e-0000-4000-8000-000000000001'
  assert.equal(hasTurn(await ask('ok', '?room=' + room)), false)
  assert.equal(hasTurn(await ask('ok', '?room=qualquer')), false)
  assert.deepEqual(fetches.calls.map((c) => JSON.parse(c.arguments[1].body).p_room), [room, null])
})

test('sem login, com login recusado ou Auth fora do ar, só STUN', async (t) => {
  setup(t, ENV, async () => new Response(null, { status: 401 }))
  assert.equal(hasTurn(await ask()), false)
  assert.equal(hasTurn(await ask('falso')), false)
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  assert.equal(hasTurn(await ask('ok')), false)
})

test('retransmissor incompleto é ignorado', async (t) => {
  setup(t, { ...ENV, TURN_CREDENTIAL: '' })
  assert.deepEqual((await ask('ok')).iceServers.slice(1).map((s) => s.username), ['ub'])
})

test('o app de computador pode mandar o login (preflight)', () => {
  const r = OPTIONS()
  assert.match(r.headers.get('Access-Control-Allow-Headers'), /authorization/i)
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), '*')
})

test('o carregador manda o token e segue sem ele se a sessão falhar', async (t) => {
  const sent = []
  t.mock.method(globalThis, 'fetch', async (_, o) => { sent.push(o.headers?.Authorization); return Response.json({ iceServers: [] }) })
  await createIceLoader('/api/turn', async () => 'abc')()
  await createIceLoader('/api/turn', async () => { throw new Error('sem sessão') })()
  assert.deepEqual(sent, ['Bearer abc', undefined])
})

test('pelo retransmissor o bitrate tem teto; na conexão direta não muda', () => {
  assert.equal(viewerBitrate(25_000_000, {}), 25_000_000)
  assert.equal(viewerBitrate(25_000_000, { relay: true }), RELAY_BITRATE)
  assert.equal(viewerBitrate(4_000_000, { relay: true }), 4_000_000)
  assert.equal(viewerBitrate(25_000_000, { adapter: {} }), 10_000_000)
  assert.equal(viewerBitrate(25_000_000, { adapter: {}, relay: true }), RELAY_BITRATE)
})
