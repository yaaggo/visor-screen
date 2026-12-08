import test from 'node:test'
import assert from 'node:assert/strict'
import { apkUpdater } from '../src/lib/apkUpdate.js'

const sha = 'a'.repeat(64)
function setup(installed, manifest, { ok = true } = {}) {
  const calls = []
  const win = { VisorNative: {
    version: () => installed,
    downloadUpdate: (...a) => calls.push(['download', ...a]),
    installUpdate: v => { calls.push(['install', v]); return 'opened' },
  } }
  const requests = []
  const fetchFn = async (url, init) => { requests.push([url, init]); return { ok, json: async () => manifest } }
  return { calls, requests, win, api: apkUpdater({ win, fetchFn, base: 'https://x/android/' }) }
}
const auth = { key: 'k', token: 't' }

test('sem ponte nativa nao ha atualizador', () => {
  assert.equal(apkUpdater({ win: {} }), null)
})

test('versao maior: baixa, avisa pronta e instala a versao baixada', async () => {
  const { api, calls, requests, win } = setup('1.24.0', { version: '1.25.0', sha256: sha, size: 3_600_000 })
  assert.deepEqual(await api.checkUpdate(auth), { version: '1.25.0', ready: false })
  assert.equal(requests[0][0], 'https://x/android/latest.json')
  assert.equal(requests[0][1].headers.Authorization, 'Bearer t')
  assert.deepEqual(calls[0], ['download', '1.25.0', sha, 3_600_000, 'k', 't'])
  assert.equal(await api.installUpdate(), false) // ainda nao baixou
  let ready = null
  api.onUpdateReady(v => { ready = v })
  win.__visorApk('error', '1.25.0')
  assert.equal(ready, null)
  win.__visorApk('ready', '1.25.0')
  assert.equal(ready, '1.25.0')
  assert.deepEqual(await api.checkUpdate(auth), { version: '1.25.0', ready: true })
  assert.equal(await api.installUpdate(), 'opened')
  assert.deepEqual(calls.at(-1), ['install', '1.25.0'])
})

test('mesma versao, versao menor ou manifesto invalido: nada a fazer', async () => {
  for (const [installed, manifest] of [
    ['1.25.0', { version: '1.25.0', sha256: sha, size: 10 }],
    ['1.25.0', { version: '1.24.9', sha256: sha, size: 10 }],
    ['1.9.0', { version: '1.10.0', sha256: 'xyz', size: 10 }],
    ['1.9.0', { version: '1.10', sha256: sha, size: 10 }],
    ['1.9.0', { version: '1.10.0', sha256: sha, size: -1 }],
  ]) {
    const { api, calls } = setup(installed, manifest)
    assert.equal(await api.checkUpdate(auth), null)
    assert.equal(calls.length, 0)
  }
  const { api } = setup('1.9.0', { version: '1.10.0', sha256: sha, size: 10 })
  assert.deepEqual(await api.checkUpdate(auth), { version: '1.10.0', ready: false }) // 10 > 9, nao comparacao de texto
  const fail = setup('1.0.0', null, { ok: false })
  assert.equal(await fail.api.checkUpdate(auth), null)
})
