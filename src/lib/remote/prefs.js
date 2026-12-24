// Ajustes de quem controla, guardados neste aparelho.
import { useSyncExternalStore } from 'react'

const DEFAULTS = {
  remoteMode: 'pad',          // pad = touchpad; touch = toque direto
  remoteSpeed: 1.6,
  remoteScroll: 1,
  remoteAutoKeys: true,       // abre o teclado quando um campo de texto recebe o foco
  remoteSync: true,           // copiou no PC, copia aqui
  remoteButtons: false,       // botoes do mouse na tela
  remoteKeysMine: [],         // atalhos proprios: [{ name, vks }]
  remotePins: [],             // programas fixados: [{ id, name }]
  remoteHinted: false,
}
const fns = new Set()
const cache = {}
function parse(name, raw) {
  const base = DEFAULTS[name]
  if (raw === null) return base
  if (typeof base === 'boolean') return raw === '1'
  if (typeof base === 'number') return Number(raw) || base
  if (typeof base === 'string') return raw
  try { return JSON.parse(raw) ?? base } catch { return base }
}
export function pref(name) {
  if (!(name in cache)) cache[name] = parse(name, localStorage.getItem('visor.' + name))
  return cache[name]
}
export function setPref(name, value) {
  cache[name] = value
  localStorage.setItem('visor.' + name, typeof value === 'boolean' ? (value ? '1' : '0') : typeof value === 'object' ? JSON.stringify(value) : String(value))
  for (const fn of fns) fn()
}
const subscribe = (fn) => { fns.add(fn); return () => fns.delete(fn) }
export function usePref(name) {
  return [useSyncExternalStore(subscribe, () => pref(name)), (value) => setPref(name, value)]
}
