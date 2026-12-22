// Desenha cada quadro recebido num canvas assim que decodifica. O <video> do Chromium segura 1-2 quadros para suavizar
// (medido: ~30 ms a mais); aqui so o mais novo e desenhado (maxBufferSize 1). Sem MediaStreamTrackProcessor devolve
// null e a pagina usa o <video>. onSize avisa o tamanho a cada mudanca, a comecar pelo primeiro quadro.
export function renderLowLatency(stream, canvas, onSize) {
  const track = stream?.getVideoTracks()[0]
  if (!track || typeof MediaStreamTrackProcessor === 'undefined') return null
  let reader
  try { reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader() } catch { return null }
  // 'desynchronized' escreve direto no buffer em exibicao: no computador economiza um quadro; no Android pode mostrar
  // o desenho pela metade, entao fica de fora.
  const ctx = canvas.getContext('2d', { desynchronized: !/Android/i.test(navigator.userAgent), alpha: false })
  let stopped = false, size = ''
  ;(async () => {
    while (!stopped) {
      const { value: frame, done } = await reader.read().catch(() => ({ done: true }))
      if (done) break
      try {
        if (stopped) continue
        const { displayWidth: w, displayHeight: h } = frame
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
        ctx.drawImage(frame, 0, 0)
        if (size !== w + 'x' + h) { size = w + 'x' + h; onSize?.(w, h) }
      } catch { /* quadro perdido (contexto grafico reiniciando): segue no proximo */ } finally { frame.close() }
    }
  })()
  return () => { stopped = true; reader.cancel().catch(() => {}) }
}
