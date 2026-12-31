import test from 'node:test'
import assert from 'node:assert/strict'
import { ABSENT_MS, createCallUsage, createRelayMeter, isRelayOwner, relayAmount, relayLabel, relayTraffic } from '../src/lib/relay.js'

const report = (local, remote, sent, received = 0) => new Map([
  ['T', { id: 'T', type: 'transport', selectedCandidatePairId: 'P' }],
  ['P', { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', bytesSent: sent, bytesReceived: received }],
  ['L', { id: 'L', type: 'local-candidate', candidateType: local }],
  ['R', { id: 'R', type: 'remote-candidate', candidateType: remote }],
])
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) } }
function setup(t, send = async () => true, storage = memory()) {
  const at = { now: 0 }, sent = []
  const meter = createRelayMeter({ send: async (b) => { const ok = await send(b); if (ok) sent.push(b); return ok }, storage, now: () => at.now })
  t.after(meter.stop)
  return { at, sent, meter, storage }
}
const peer = (first) => ({ connectionState: 'connected', report: first, async getStats() { return this.report } })

test('só conta o lado que alugou o endereço no retransmissor', () => {
  assert.deepEqual([...relayTraffic(report('relay', 'srflx', 10, 5)).pairs], [['P', 15]])
  const other = relayTraffic(report('srflx', 'relay', 10, 5))
  assert.equal(other.pairs.size, 0)
  assert.equal(other.relayed, true)
  assert.equal(relayTraffic(report('host', 'srflx', 10)).relayed, false)
})

test('soma só o que cresceu e envia uma vez por minuto', async (t) => {
  const { at, sent, meter } = setup(t)
  const pc = meter.watch(peer(report('relay', 'srflx', 100)))
  await meter.tick()
  assert.deepEqual(sent, [100])
  pc.report = report('relay', 'srflx', 250)
  at.now = 30000
  await meter.tick()
  assert.deepEqual(sent, [100])
  at.now = 60000
  await meter.tick()
  assert.deepEqual(sent, [100, 150])
})

test('conexão encerrada envia o resto na hora', async (t) => {
  const { at, sent, meter } = setup(t)
  const pc = meter.watch(peer(report('relay', 'srflx', 100)))
  await meter.tick()
  at.now = 5000
  pc.report = report('relay', 'srflx', 130)
  pc.connectionState = 'closed'
  await meter.tick()
  assert.deepEqual(sent, [100, 30])
})

test('falha de envio não perde a conta', async (t) => {
  let ok = false
  const { at, sent, meter } = setup(t, async () => ok)
  meter.watch(peer(report('relay', 'srflx', 100)))
  await meter.tick()
  ok = true
  at.now = 60000
  await meter.tick()
  assert.deepEqual(sent, [100])
})

test('o que faltou enviar ao fechar entra na próxima abertura', async (t) => {
  const storage = memory()
  const first = setup(t, async () => false, storage)
  first.meter.watch(peer(report('relay', 'srflx', 70)))
  await first.meter.tick()
  first.meter.save()
  const next = setup(t, undefined, storage)
  next.meter.watch(peer(report('host', 'host', 9)))
  await next.meter.tick()
  assert.deepEqual(next.sent, [70])
  assert.equal(storage.getItem('visor.relayPending'), null)
})

test('sem o dono na call, só a conexão retransmitida cai, depois da folga', async (t) => {
  const { at, meter } = setup(t)
  let here = true
  const cuts = []
  for (const [name, remote] of [['relayed', 'relay'], ['direct', 'srflx']])
    meter.watch(peer(report('srflx', remote, 1)), { allowed: () => here, cut: () => cuts.push(name) })
  await meter.tick()
  here = false
  await meter.tick()
  at.now = ABSENT_MS - 1
  await meter.tick()
  assert.deepEqual(cuts, [])
  here = true // voltou a tempo: a folga recomeca
  await meter.tick()
  here = false
  await meter.tick()
  at.now += ABSENT_MS - 1
  await meter.tick()
  assert.deepEqual(cuts, [])
  at.now += 1
  await meter.tick()
  assert.deepEqual(cuts, ['relayed'])
})

test('gasto da call e ritmo por hora, com o total somado uma vez por minuto', () => {
  const call = createCallUsage()
  const MIN = 60000
  call.add(500e6, 0)
  assert.deepEqual([call.spent, call.perHour], [0, null])
  call.add(540e6, 30000)
  assert.equal(call.perHour, null)
  // 40 MB por minuto = 2,4 GB por hora, lido a cada 30 s
  for (let t = 60000; t <= 10 * MIN; t += 30000) call.add(500e6 + 40e6 * Math.floor((t + 30000) / MIN), t)
  assert.equal(call.spent, 400e6)
  assert.equal(call.perHour, 2.4e9)
  // parou de passar pelo retransmissor: cai e zera
  call.add(900e6, 13 * MIN)
  assert.ok(call.perHour > 0 && call.perHour < 2.4e9)
  call.add(900e6, 15 * MIN)
  assert.equal(call.perHour, 0)
  assert.equal(call.spent, 400e6)
  // virada do mes: recomeca
  call.add(10e6, 16 * MIN)
  assert.deepEqual([call.spent, call.perHour], [0, null])
})

test('rótulo conta entrada e saída e o dono não depende de maiúsculas', () => {
  assert.deepEqual(relayLabel(60e9), { ratio: .12, percent: '12%', text: '120 de 1000 GB' })
  assert.equal(relayLabel(1.25e9).text, '2,5 de 1000 GB')
  assert.deepEqual([0, 120e6, 499.9e6, 1.25e9, -5].map(relayAmount), ['0 MB', '240 MB', '999 MB', '2,5 GB', '0 MB'])
  assert.ok(isRelayOwner('Yago') && !isRelayOwner('yago2') && !isRelayOwner(undefined))
})
