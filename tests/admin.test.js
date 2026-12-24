import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AdminLink, codeOf, linesFor, newIdentity, publicOf, toHex } from '../src/lib/remote/admin.js'

test('comandos da sessão viram linhas do agente', () => {
  assert.deepEqual(linesFor({ t: 'click', b: 0, x: .5, y: .25 }), ['pos 0.5 0.25', 'btn 0 1', 'btn 0 0'])
  assert.deepEqual(linesFor({ t: 'combo', vks: [18, 9] }), ['key 18 1', 'key 9 1', 'key 9 0', 'key 18 0'])
  assert.deepEqual(linesFor({ t: 'text', s: 'se\nnha' }), ['text senha'])
  assert.equal(linesFor({ t: 'quality', q: 'auto' }), null)
})

// O servico de verdade (cargo build), sem administrador: mesmo pipe e mesma cifragem; o agente so olha, nao mexe em nada.
const exe = path.resolve('electron/capture-rs/target/debug/visor-service.exe')
test('celular e serviço se entendem; estranho e mensagem adulterada não entram', { skip: !existsSync(exe) && 'cargo build --bin visor-service' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'visor-admin-')), pipe = '\\\\.\\pipe\\visor-teste-' + process.pid
  const phone = await newIdentity(), stranger = await newIdentity()
  const mine = toHex(await publicOf(phone))
  const child = spawn(exe, ['serve', pipe, path.join(dir, 'keys.txt'), mine], { stdio: 'inherit' })
  let link, onData
  const admin = createRequire(import.meta.url)('../electron/admin.cjs')({ exe: () => exe, pipe, emit: (d) => onData?.(d) })
  const connect = async (identity, pin) => {
    const seen = []
    link = new AdminLink({ identity, pin, exchange: admin.open, send: admin.send, onMessage: (kind, data) => seen.push([kind, data.slice()]), onEnd: () => seen.push(['fim']) })
    onData = (d) => link.receive(d)
    await link.open()
    return seen
  }
  const until = async (ok, what) => { for (let i = 0; i < 150; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 40)) } throw new Error('Tempo excedido: ' + what) }
  try {
    let st
    for (let i = 0; i < 100 && !(st = await admin.status()).on; i++) await new Promise((r) => setTimeout(r, 50))
    assert.deepEqual([st.version, st.phones], [1, [mine]])
    await assert.rejects(connect(stranger), /não está autorizado/)

    const seen = await connect(phone)
    link.command('view 2')
    await until(() => seen.some((m) => m[0] === 1), 'imagem')
    assert.equal(new TextDecoder().decode(seen.find((m) => m[0] === 2)[1]), 'normal')
    const shot = seen.find((m) => m[0] === 1)[1], view = new DataView(shot.buffer, shot.byteOffset)
    assert.ok(view.getUint16(0, true) > 300 && shot[4] === 0xff && shot[5] === 0xd8, 'JPEG com o tamanho na frente')

    // Quem controla o Visor do PC injeta bytes no meio: o servico encerra em vez de aceitar.
    admin.send(new Uint8Array(40).fill(7))
    await until(() => seen.some((m) => m[0] === 'fim'), 'encerrar')

    await assert.rejects(connect(phone, 'outra chave'), /PC mudou/)
    assert.equal(await admin.forget(mine), true)
    await assert.rejects(connect(phone), /não está autorizado/)
    assert.match(await codeOf(await publicOf(phone)), /^\d{4} \d{4}$/)
  } finally {
    admin.close()
    child.kill()
    await rm(dir, { recursive: true, force: true })
  }
})
