// Presets de resolucao/fps. Teto: 1080p 60 fps.
export const PRESETS = [
  { id: '1080p60', res: '1080', fps: 60, width: 1920, height: 1080, bitrate: 25_000_000 },
  { id: '1080p30', res: '1080', fps: 30, width: 1920, height: 1080, bitrate: 8_000_000 },
  { id: '720p60', res: '720', fps: 60, width: 1280, height: 720, bitrate: 6_000_000 },
  { id: '720p30', res: '720', fps: 30, width: 1280, height: 720, bitrate: 4_000_000 },
  { id: '480p30', res: '480', fps: 30, width: 854, height: 480, bitrate: 2_000_000 },
]
export const DEFAULT_PRESET = '1080p60'
export const getPreset = (id) => PRESETS.find((p) => p.id === id) ?? PRESETS[0]

// Degraus de bitrate (Mbps). Teto de 50 Mbps: ver docs/transmissao.md.
export const BITRATES = [2, 3, 4, 6, 8, 10, 12, 16, 20, 25, 30, 40, 50].map((m) => m * 1_000_000)
export const MAX_BITRATE = BITRATES[BITRATES.length - 1]
export const AUDIO_BITRATE = 256_000

export const snapBitrate = (bps) => BITRATES.reduce((best, b) => (b <= bps ? b : best), BITRATES[0])
export const fmtMbps = (bps) => (bps >= 10e6 ? Math.round(bps / 1e6) : Math.round(bps / 1e5) / 10) + 'M'

export function videoConstraints(preset) {
  return {
    width: { ideal: preset.width, max: preset.width },
    height: { ideal: preset.height, max: preset.height },
    frameRate: { ideal: preset.fps, max: preset.fps },
  }
}

// Aplica bitrate/fps maximos e preferencia de degradacao em um sender de video
// tier: degrau da rede de quem recebe (lib/adapt.js); sourceHeight = altura real da captura.
export async function tuneSender(sender, preset, bitrate, tier = null, sourceHeight = preset.height) {
  const params = sender.getParameters()
  if (!params.encodings?.length) params.encodings = [{}]
  const enc = params.encodings[0]
  if (sender.track?.kind === 'audio') {
    enc.maxBitrate = AUDIO_BITRATE
    enc.priority = 'high'
    enc.networkPriority = 'high'
  } else {
    enc.maxBitrate = bitrate
    enc.maxFramerate = tier?.fps ?? preset.fps
    enc.scaleResolutionDownBy = tier ? Math.max(1, sourceHeight / tier.height) : 1
    enc.priority = 'high'
    enc.networkPriority = 'high'
    params.degradationPreference = 'maintain-resolution'
  }
  try {
    await sender.setParameters(params)
  } catch {
    delete params.degradationPreference
    await sender.setParameters(params).catch(() => {})
  }
}

// Camera ao lado da tela: teto baixo, ate 540p e prioridade abaixo da tela, para nao roubar banda do jogo.
// Sozinha, a camera e a fonte principal e usa tuneSender com a qualidade escolhida.
export const SIDE_BITRATE = 1_500_000
export async function tuneSide(sender, track) {
  if (!sender?.track) return
  const params = sender.getParameters()
  if (!params.encodings?.length) params.encodings = [{}]
  const h = track?.getSettings?.().height ?? 0
  Object.assign(params.encodings[0], { maxBitrate: SIDE_BITRATE, maxFramerate: 30, scaleResolutionDownBy: h > 540 ? h / 540 : 1, priority: 'low', networkPriority: 'low' })
  params.degradationPreference = 'balanced'
  try { await sender.setParameters(params) } catch {
    delete params.degradationPreference
    await sender.setParameters(params).catch(() => {})
  }
}

// Reescreve a SDP REMOTA que o transmissor aplica (resposta ou oferta de quem recebe). O WebRTC le estes parametros da
// descricao remota: na propria SDP enviada eles nao tem efeito.
// - video: ponto de partida e limites da estimativa de banda (x-google-*, bps)
// - audio: Opus estereo, sem DTX, no teto pedido
export function mungeRemote(sdp, { start, min = 100_000, max = MAX_BITRATE, audio = AUDIO_BITRATE }) {
  const kbps = (bps) => Math.round(bps / 1000)
  const lines = sdp.split('\r\n')
  const opus = new Set()
  const video = new Set()
  let section = ''
  for (const l of lines) {
    if (l.startsWith('m=')) section = l.slice(2, 7)
    const m = l.match(/^a=rtpmap:(\d+) ([\w-]+)\//)
    if (!m) continue
    if (section === 'audio' && m[2].toLowerCase() === 'opus') opus.add(m[1])
    if (section === 'video' && !/rtx|red|ulpfec|flexfec/i.test(m[2])) video.add(m[1])
  }
  const hasConfig = new Set(lines.flatMap(l => l.match(/^a=fmtp:(\d+) /)?.slice(1) ?? []))
  const hints = `x-google-start-bitrate=${kbps(start)};x-google-max-bitrate=${kbps(max)};x-google-min-bitrate=${kbps(min)}`
  return lines.map((l) => {
    const codec = l.match(/^a=rtpmap:(\d+) /)?.[1]
    if (video.has(codec) && !hasConfig.has(codec)) return l + '\r\na=fmtp:' + codec + ' ' + hints
    const m = l.match(/^a=fmtp:(\d+) (.*)$/)
    if (!m) return l
    const [, pt, cfg] = m
    if (opus.has(pt)) {
      const keep = cfg.split(';').filter((p) => !/^(stereo|sprop-stereo|maxaveragebitrate|usedtx|cbr)=/.test(p))
      return `a=fmtp:${pt} ${[...keep, 'stereo=1', 'sprop-stereo=1', `maxaveragebitrate=${audio}`, 'usedtx=0'].join(';')}`
    }
    if (video.has(pt)) {
      const keep = cfg.split(';').filter(p => !/^\s*x-google-(start|min|max)-bitrate=/i.test(p))
      return `a=fmtp:${pt} ${[...keep, hints].join(';')}`
    }
    return l
  }).join('\r\n')
}

// Transmissao da sala. Computador: comeca no bitrate escolhido, com piso para a GPU carregada nao derrubar a imagem.
// Celular: rede movel nao sustenta esse piso (o envio insistiria acima da banda e so acumularia atraso e perda).
export const MOBILE_BITRATE = 10_000_000
// Pelo retransmissor (TURN) o video gasta a cota mensal gratuita: ~2,7 GB por hora e por espectador neste teto.
export const RELAY_BITRATE = 6_000_000
export const viewerBitrate = (bitrate, { adapter, relay }) => Math.min(bitrate, adapter ? MOBILE_BITRATE : Infinity, relay ? RELAY_BITRATE : Infinity)

export function mungeAnswer(sdp, bitrate, mobile = false) {
  if (mobile) return mungeRemote(sdp, { start: Math.min(bitrate, 3_000_000), max: MOBILE_BITRATE })
  const start = Math.min(bitrate, MAX_BITRATE)
  return mungeRemote(sdp, { start, min: Math.max(500_000, Math.min(4_000_000, start * 0.25)) })
}

// H264 primeiro (encoder de hardware: ~45 Mbps em 1080p60; VP8/VP9 por software pararam em ~13 Mbps), depois VP9, AV1, VP8.
const CODECS = ['video/h264', 'video/vp9', 'video/av1', 'video/vp8']
export function preferCodecs(transceiver) {
  const codecs = globalThis.RTCRtpSender?.getCapabilities?.('video')?.codecs
  if (!codecs || !transceiver?.setCodecPreferences) return
  const rank = (c) => { const i = CODECS.indexOf(c.mimeType.toLowerCase()); return i < 0 ? CODECS.length : i }
  try { transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b))) } catch { /* ordem padrao */ }
}
