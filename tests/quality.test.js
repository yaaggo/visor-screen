import test from 'node:test'
import assert from 'node:assert/strict'
import { mungeAnswer, mungeRemote } from '../src/lib/quality.js'

const sdp = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 97 103', 'a=rtpmap:96 VP8/90000', 'a=rtpmap:97 rtx/90000', 'a=fmtp:97 apt=96',
  'a=rtpmap:103 H264/90000', 'a=fmtp:103 level-asymmetry-allowed=1;packetization-mode=1', ''].join('\r\n')
const min = (s) => Number(s.match(/fmtp:103 .*x-google-min-bitrate=(\d+)/)[1])

test('aplica limites a todos os codecs de vídeo e deixa a retransmissão intacta', () => {
  const out = mungeRemote(sdp, { start: 2_500_000, max: 5_000_000, audio: 160_000 })
  assert.match(out, /a=fmtp:96 x-google-start-bitrate=2500;x-google-max-bitrate=5000;x-google-min-bitrate=100\r\n/)
  assert.match(out, /a=fmtp:103 level-asymmetry-allowed=1;packetization-mode=1;x-google-start-bitrate=2500/)
  assert.match(out, /a=fmtp:97 apt=96\r\n/)
  assert.match(out, /a=fmtp:111 .*stereo=1.*maxaveragebitrate=160000/)
})

test('celular não herda o piso de banda do computador', () => {
  assert.equal(min(mungeAnswer(sdp, 25_000_000)), 4000)
  assert.equal(min(mungeAnswer(sdp, 25_000_000, true)), 100)
  assert.equal(mungeAnswer(mungeAnswer(sdp, 8_000_000), 8_000_000).match(/x-google-start/g).length, 2)
})
