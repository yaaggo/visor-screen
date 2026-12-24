import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
const files = createRequire(import.meta.url)('../electron/files.cjs')

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'visor-files-'))
test.after(() => fs.rm(dir, { recursive: true, force: true }))
const bytes = (s) => new TextEncoder().encode(s)

test('recebe em partes, continua de onde parou e não sobrescreve', async () => {
  await fs.writeFile(path.join(dir, 'nota.txt'), 'original')
  assert.deepEqual(await files.receive({ id: 'a', name: 'nota.txt', size: 10, dir }), { at: 0 })
  assert.equal(await files.write('a', 0, bytes('01234')), 5)
  assert.equal(await files.write('a', 0, bytes('xxxxx')), 5, 'parte repetida é ignorada')
  assert.deepEqual(await files.receive({ id: 'a', name: 'nota.txt', size: 10, dir }), { at: 5 })
  await assert.rejects(files.finish('a'), /incompleto/)
  await files.write('a', 5, bytes('56789'))
  const done = await files.finish('a')
  assert.equal(done.name, 'nota (2).txt')
  assert.equal(await fs.readFile(done.path, 'utf8'), '0123456789')
  assert.equal(await fs.readFile(path.join(dir, 'nota.txt'), 'utf8'), 'original')
})

test('nomes do celular não escapam da pasta nem usam nomes proibidos', async () => {
  for (const [name, saved] of [['../../fora.txt', 'fora.txt'], ['a:b?.txt', 'a_b_.txt'], ['con.txt', '_con.txt'], ['..', '_']]) {
    await files.receive({ id: name, name, size: 0, dir })
    assert.equal((await files.finish(name)).path, path.join(dir, saved))
  }
})

test('cancelar apaga o que foi gravado', async () => {
  await files.receive({ id: 'c', name: 'grande.bin', size: 100, dir })
  await files.write('c', 0, bytes('abc'))
  assert.ok((await fs.readdir(dir)).some((n) => n.startsWith('grande.bin')))
  await files.cancel('c')
  assert.ok(!(await fs.readdir(dir)).some((n) => n.startsWith('grande.bin')))
})

test('lista, busca sem acento, lê em partes e compacta', async () => {
  const sub = path.join(dir, 'Férias')
  await files.mkdir(dir, 'Férias')
  await fs.writeFile(path.join(sub, 'praia.txt'), 'sol e mar')
  await fs.writeFile(path.join(dir, 'desktop.ini'), '')
  const listed = await files.list(dir)
  assert.ok(listed.items.some((i) => i.name === 'Férias' && i.dir) && !listed.items.some((i) => i.name === 'desktop.ini'))
  assert.equal(listed.parent, path.dirname(dir))
  assert.deepEqual((await files.search(dir, 'ferias')).items.map((i) => i.name), ['Férias'])
  assert.equal(String(await files.read(path.join(sub, 'praia.txt'), 4, 100)), 'e mar')
  await assert.rejects(files.list('relativo'))
  const renamed = await files.rename(path.join(sub, 'praia.txt'), 'mar.txt')
  assert.equal(renamed.name, 'mar.txt')
  if (process.platform === 'win32') {
    const zip = await files.zip([sub])
    assert.equal(zip.name, 'Férias.zip')
    assert.equal((await fs.readFile(zip.path)).subarray(0, 2).toString(), 'PK')
    files.cleanZips()
  }
})
