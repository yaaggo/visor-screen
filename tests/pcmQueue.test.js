import test from 'node:test'
import assert from 'node:assert/strict'
import { PcmQueue } from '../src/lib/pcmQueue.js'

const RATE = 48000, PACKET = 480, BLOCK = 128
const ms = frames => frames / (RATE / 1000)

// Simula o helper (um pacote a cada 10 ms, em tempo real) e a placa de som (blocos de 128 quadros).
// stalled(t): o renderer esta ocupado; os pacotes chegam juntos quando ele volta.
function play(queue, seconds, { stalled = () => false, from = 0 } = {}) {
  const out = [], L = new Float32Array(BLOCK), R = new Float32Array(BLOCK)
  let made = from * RATE
  for (let at = from * RATE; at < (from + seconds) * RATE; at += BLOCK) {
    if (!stalled(at / RATE)) while (made + PACKET <= at) {
      const chunk = new Float32Array(PACKET * 2)
      for (let i = 0; i < PACKET; i++) chunk[2 * i] = chunk[2 * i + 1] = Math.sin((made + i) * 2 * Math.PI * 200 / RATE) * .5
      queue.push(chunk)
      made += PACKET
    }
    queue.read(L, R)
    out.push(...L)
  }
  return out
}

test('uma engasgada nao deixa o som atrasado para sempre', () => {
  const queue = new PcmQueue(RATE)
  play(queue, 2)
  play(queue, 1, { from: 2, stalled: t => t < 2.4 })
  play(queue, 4, { from: 3 })
  assert.ok(ms(queue.pending) < 40, `fila em ${ms(queue.pending)} ms`)
})

test('a fila nunca passa do teto', () => {
  const queue = new PcmQueue(RATE)
  for (let i = 0; i < 100; i++) queue.push(new Float32Array(PACKET * 2))
  assert.ok(ms(queue.pending) <= 120)
})

test('encurtar a fila nao gera estalo nem silencio', () => {
  const queue = new PcmQueue(RATE)
  for (let i = 0; i < 10; i++) queue.push(new Float32Array(PACKET * 2).fill(0))
  const out = play(queue, 6).slice(RATE * .2)
  let jump = 0
  for (let i = 1; i < out.length; i++) jump = Math.max(jump, Math.abs(out[i] - out[i - 1]))
  assert.ok(ms(queue.pending) < 40)
  assert.ok(jump < .03, `degrau de ${jump}`) // o proprio seno anda ate 0,013 por amostra
})

test('engasgadas curtas e repetidas aumentam a folga em vez de cortar o som toda vez', () => {
  const queue = new PcmQueue(RATE)
  const stalled = t => t % 1.5 < .045
  play(queue, 20, { stalled })
  const out = play(queue, 10, { from: 20, stalled })
  let silent = 0
  for (let i = 2; i < out.length; i++) if (!out[i] && !out[i - 1] && !out[i - 2]) silent++
  assert.ok(ms(silent) < 60, `${ms(silent)} ms de silencio em 10 s`)
  assert.ok(ms(queue.pending) < 90)
})

test('sem som chegando a saida e silencio', () => {
  const queue = new PcmQueue(RATE), L = new Float32Array(BLOCK).fill(1), R = new Float32Array(BLOCK).fill(1)
  queue.read(L, R)
  assert.ok(L.every(x => x === 0) && R.every(x => x === 0))
})
