import test from 'node:test'
import assert from 'node:assert/strict'
import { Adapter } from '../src/lib/adapt.js'

const AUTO = { height: 1080, fps: 60, bitrate: 5_000_000 }
const run = (a, seconds, sample, from = 0) => { for (let i = 1; i <= seconds; i++) a.update(sample, from + i * 1000); return a.tier }

test('banda sobrando mantém a qualidade escolhida', () => {
  const a = new Adapter(AUTO)
  assert.deepEqual([run(a, 30, { available: 9e6, sent: 4.8e6 }).height, a.tier.fps], [1080, 60])
})

test('rede móvel fraca desce direto ao degrau que cabe e volta quando melhora', () => {
  const a = new Adapter(AUTO)
  assert.equal(run(a, 1, { available: 6e5, sent: 5.8e5 }).height, 1080, 'uma amostra ruim não basta')
  const low = run(a, 1, { available: 6e5, sent: 5.8e5 }, 1000)
  assert.deepEqual([low.height, low.fps], [540, 30])
  assert.deepEqual([run(a, 40, { available: 8e6, sent: 4.9e6 }, 20000).height, a.tier.fps], [1080, 60])
})

test('tela parada não derruba a imagem: estimativa baixa sem tráfego não é falta de banda', () => {
  const a = new Adapter(AUTO)
  assert.equal(run(a, 30, { available: 4e5, sent: 2e4 }).height, 1080)
})

test('subida que não se sustenta espera cada vez mais', () => {
  const a = new Adapter(AUTO)
  let changes = 0
  for (let i = 1; i <= 120; i++) {
    // Cabe 720p; em 1080p falta banda.
    const sent = 1.0e6
    if (a.update({ available: a.tier.height === 1080 ? 1.0e6 : 2.2e6, sent: a.tier.height === 1080 ? sent : 1.9e6 }, i * 1000)) changes++
  }
  assert.ok(changes < 16, 'oscilou ' + changes + ' vezes')
})

test('os degraus respeitam o teto da qualidade e o processador', () => {
  const a = new Adapter({ height: 720, fps: 30, bitrate: 1_200_000 })
  assert.ok(a.tiers.every((t) => t.height <= 720 && t.fps <= 30))
  assert.equal(run(a, 4, { available: 9e6, sent: 1e6, limit: 'cpu' }).height, 540)
  assert.equal(a.update({ available: undefined }), null)
})

test('quadros que não saem derrubam o degrau mesmo com envio abaixo da estimativa', () => {
  const a = new Adapter(AUTO)
  run(a, 2, { available: 6e5, sent: 5.8e5 })
  assert.equal(a.tier.fps, 30)
  const low = run(a, 2, { available: 4e5, sent: 1.6e5, capture: 30, fps: 4 }, 2000)
  assert.deepEqual([low.height, low.fps], [540, 15])
  // Tela quase parada: poucos quadros na origem não são falta de fluidez.
  assert.equal(run(a, 6, { available: 4e5, sent: 1e5, capture: 3, fps: 3 }, 4000).fps, 15)
})
