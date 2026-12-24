import test from 'node:test'
import assert from 'node:assert/strict'
import { ACK_EVERY, Flow, Pump, frame, jsonReader, parseFrame, sendJson } from '../src/lib/remote/transfer.js'

test('a janela cresce com a rede livre e encolhe quando a resposta atrasa', () => {
  const f = new Flow()
  f.start(0)
  let at = 0, now = 0
  const step = (rtt, gentle) => { at += 60_000; f.sent(at, now); now += rtt; f.ack(at, now, gentle) }
  for (let i = 0; i < 20; i++) step(20, true)
  const open = f.window
  assert.ok(open > 1_000_000)
  for (let i = 0; i < 12; i++) step(400, true)
  assert.ok(f.window < open / 4, 'atraso com imagem na tela reduz: ' + f.window)
  const small = f.window
  for (let i = 0; i < 5; i++) step(400, false)
  assert.ok(f.window > small, 'sem imagem o mesmo atraso e aceito')
})

test('envia tudo em ordem, respeita a janela e continua de uma posição', async () => {
  const size = 3_000_000, data = Uint8Array.from({ length: size }, (_, i) => i * 7)
  const got = new Uint8Array(size)
  let end = 1_000_000, most = 0
  const pump = new Pump({
    id: 7, size, at: end, read: async (at, n) => data.subarray(at, at + n),
    send: (raw) => {
      const { id, at, bytes } = parseFrame(raw.buffer)
      assert.deepEqual([id, at], [7, end])
      got.set(bytes, at)
      end += bytes.length
      const total = end
      most = Math.max(most, pump?.flow.inflight ?? 0)
      setTimeout(() => pump.ack(total), 1)
    },
  })
  await pump.done
  assert.equal(end, size)
  assert.deepEqual(got.subarray(1_000_000), data.subarray(1_000_000))
  assert.ok(most <= 4 * 1024 * 1024 + 60 * 1024)
})

test('parar um envio e um arquivo encurtado terminam com erro', async () => {
  const stuck = new Pump({ id: 1, size: 9e6, read: async (_, n) => new Uint8Array(n), send() {} })
  setTimeout(() => stuck.stop(), 5)
  await assert.rejects(stuck.done, /Cancelado/)
  await assert.rejects(new Pump({ id: 1, size: 10, read: async () => new Uint8Array(0), send() {} }).done, /mudou/)
  await new Pump({ id: 1, size: 0, read: async () => null, send() {} }).done
})

test('mensagens grandes vão em pedaços e voltam inteiras', () => {
  const sent = [], big = { t: 'res', v: 'ação😀"\\'.repeat(20_000) }
  sendJson({ readyState: 'open', send: (s) => sent.push(s) }, big)
  assert.ok(sent.length > 1 && sent.every((s) => new TextEncoder().encode(s).length < 250_000))
  let back
  const read = jsonReader((m) => { back = m })
  sent.forEach(read)
  assert.deepEqual(back, big)
  assert.equal(new DataView(frame(5, 2 ** 40, new Uint8Array(1)).buffer).getFloat64(4), 2 ** 40)
})

test('rede péssima: a janela encolhe ao mínimo e o envio não trava esperando confirmação', async () => {
  let clock = 0, received = 0, acked = 0, delay = 10
  const size = 8_000_000
  const pump = new Pump({
    id: 1, size, gentle: () => true, now: () => clock, read: async (_, n) => new Uint8Array(n),
    send: (raw) => {
      received += raw.length - 12
      if (received - acked < ACK_EVERY && received < size) return
      acked = received
      const at = received
      delay = Math.min(5000, delay * 1.5)
      setImmediate(() => { clock += delay; pump.ack(at) })
    },
  })
  const timer = setTimeout(() => pump.stop('travou em ' + received), 3000)
  await pump.done
  clearTimeout(timer)
  assert.equal(received, size)
})
