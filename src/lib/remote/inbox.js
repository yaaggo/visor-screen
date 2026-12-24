// "Compartilhar > Visor" no Android: guarda o que chegou ate haver um PC conectado. Pequeno de proposito: o Shell
// carrega isto na partida para abrir a tela do controle remoto.
import { takeShared } from './device.js'

let waiting = null
const fns = new Set()
const check = () => { const got = takeShared(); if (got) { waiting = got; for (const fn of fns) fn() } }
if (window.VisorNative?.sharedList) { window.__visorShared = check; check() }

export const inbox = {
  peek: () => waiting,
  take: () => { const got = waiting; if (got) { waiting = null; for (const fn of fns) fn() } return got },
  subscribe: (fn) => { fns.add(fn); return () => fns.delete(fn) },
}
