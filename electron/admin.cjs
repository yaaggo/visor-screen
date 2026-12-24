// Ponte com o visor-service (avisos de administrador e tela de bloqueio; ver docs/controle-remoto.md).
// Aqui so passam bytes cifrados entre o celular e o servico: este processo nao consegue ler nem inventar comandos.
const { spawn } = require('node:child_process')
const { existsSync } = require('node:fs')
const net = require('node:net')
const { fail } = require('./files.cjs')

const PIPE = '\\\\.\\pipe\\visor-control'
const MAX = 512 * 1024
const CANCELLED = 1223

// Mensagens com tamanho (u32) na frente, nos dois sentidos.
function connect(pipe, onMessage, onClose) {
  const socket = net.connect(pipe)
  let rest = Buffer.alloc(0)
  socket.on('data', (data) => {
    rest = rest.length ? Buffer.concat([rest, data]) : data
    while (rest.length >= 4) {
      const size = rest.readUInt32LE(0)
      if (size > MAX) return socket.destroy()
      if (rest.length < 4 + size) return
      onMessage(rest.subarray(4, 4 + size))
      rest = rest.subarray(4 + size)
    }
  })
  socket.on('error', () => {})
  socket.on('close', onClose)
  return {
    send(data) {
      const head = Buffer.alloc(4)
      head.writeUInt32LE(data.length)
      socket.write(Buffer.concat([head, data]))
    },
    close: () => socket.destroy(),
  }
}

// Uma pergunta, uma resposta. Servico ausente = null.
function ask(pipe, data) {
  return new Promise((resolve) => {
    const link = connect(pipe, (answer) => { resolve(Buffer.from(answer)); link.close() }, () => resolve(null))
    setTimeout(() => link.close(), 3000)
    link.send(data)
  })
}

const publicKey = (hex) => {
  if (typeof hex !== 'string' || !/^04[0-9a-f]{128}$/.test(hex)) throw fail('Não deu certo')
  return hex
}

module.exports = function createAdmin({ exe, emit, pipe = PIPE }) {
  let link = null
  let busy = null // instalacao em andamento: um aviso de administrador por vez

  const available = () => process.platform === 'win32' && existsSync(exe())

  async function status() {
    const answer = await ask(pipe, Buffer.from('S'))
    const [version, ...phones] = String(answer ?? '').split(' ')
    return { available: available(), on: !!answer, version: Number(version) || 0, phones }
  }

  // Abre o aviso do Windows: quem esta no PC precisa aprovar duas vezes (o UAC e o codigo do aparelho).
  function elevate(args) {
    if (busy) return Promise.reject(fail('Já há um pedido na tela do PC'))
    if (!available()) return Promise.reject(fail('Indisponível neste PC'))
    busy = new Promise((resolve, reject) => {
      const child = spawn(exe(), ['elevate', ...args], { windowsHide: true, stdio: 'ignore' })
      child.on('error', () => reject(fail('Não deu certo')))
      child.on('exit', (code) => (code === 0 ? resolve(true) : reject(fail(code === CANCELLED ? 'Recusado no PC' : 'O Windows não deixou'))))
    }).finally(() => { busy = null })
    return busy
  }
  const setup = (key, name) => elevate(['install', publicKey(key), Buffer.from(String(name).slice(0, 40) || 'Celular').toString('hex')])
  const remove = async () => { close(); return elevate(['uninstall']) }
  const forget = async (key) => String(await ask(pipe, Buffer.concat([Buffer.from('F'), Buffer.from(publicKey(key), 'hex')]))) === 'ok'

  // hello do celular -> resposta do servico; dai em diante, bytes cifrados por emit() e send().
  function open(hello) {
    close()
    return new Promise((resolve, reject) => {
      let ready = false
      const me = link = connect(pipe, (data) => {
        if (ready) return link === me && emit(new Uint8Array(data))
        if (data[0] !== 72 /* H */) { reject(fail('Este celular não está autorizado')); return me.close() }
        ready = true
        resolve(new Uint8Array(data.subarray(1)))
      }, () => {
        if (!ready) reject(fail('Desativado no PC'))
        else if (link === me) { link = null; emit(null) }
      })
      me.send(Buffer.concat([Buffer.from('H'), Buffer.from(hello)]))
    })
  }
  const send = (data) => { if (link && data instanceof Uint8Array && data.length && data.length <= 8192) link.send(Buffer.from(data)) }
  function close() { const old = link; link = null; old?.close() }

  return { available, status, setup, remove, forget, open, send, close }
}
