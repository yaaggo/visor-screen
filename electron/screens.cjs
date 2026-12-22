// Telas capturaveis (id do desktopCapturer + display do Electron). Listar custa ate ~2,6 s em alguns PCs, entao a lista
// fica guardada e so e refeita quando os monitores mudam. Usado pela captura nativa e pelo controle remoto.
const { desktopCapturer, screen } = require('electron')

let cached = null
let watching = false

function screenSources() {
  if (!watching) {
    watching = true
    const refresh = () => { cached = null }
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, refresh)
  }
  if (!cached) {
    const load = desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
    cached = load
    // Falha ou lista vazia (monitores religando) nao fica guardada.
    load.then((list) => { if (!list.length && cached === load) cached = null }, () => { if (cached === load) cached = null })
  }
  return cached
}

module.exports = { screenSources }
