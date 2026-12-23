// Capa dos servidores sem foto: um de 8 corpos celestes (scripts/celestial.mjs e celestial-webp.cjs), escolhido pelo id do servidor,
// entao cada servidor tem sempre o mesmo. Data URL (e nao arquivo): funciona em file:// no Electron e o canvas
// da foto em ASCII consegue ler os pixels. WebP e nao SVG: os filtros do SVG eram refeitos a cada quadro da animacao.
import saturn from '../assets/celestial/saturn.webp?inline'
import jupiter from '../assets/celestial/jupiter.webp?inline'
import moon from '../assets/celestial/moon.webp?inline'
import sun from '../assets/celestial/sun.webp?inline'
import blackhole from '../assets/celestial/blackhole.webp?inline'
import galaxy from '../assets/celestial/galaxy.webp?inline'
import comet from '../assets/celestial/comet.webp?inline'
import planet from '../assets/celestial/planet.webp?inline'

const BODIES = [saturn, jupiter, moon, sun, blackhole, galaxy, comet, planet]

export function celestialFor(id) {
  let h = 2166136261
  for (const ch of String(id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return BODIES[(h >>> 0) % BODIES.length]
}

export const isCelestial = url => BODIES.includes(url)
