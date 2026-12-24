// Modo em segundo plano do controle remoto (so a conta liberada; ver docs/controle-remoto.md).
// Com "Permitir controle" ligado: o Visor inicia com o Windows escondido, fica no icone da bandeja, fechar a
// janela so esconde (o renderer volta ao modo so-host e solta a sala) e o Windows nao suspende o PC.
// O estado fica em userData/background.json para o processo principal saber na partida, antes do renderer.
const { app, ipcMain, Menu, nativeImage, powerSaveBlocker, shell, Tray } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const HIDDEN_ARG = '--hidden'
const SEND_ARG = '--send'

// Arquivos de "Enviar para > Celular": o Windows chama o Visor com os caminhos. O Chromium mistura os proprios
// argumentos e muda a ordem, entao vale o que for caminho de verdade.
const sentPaths = (argv) => (argv.includes(SEND_ARG) ? argv.slice(1).filter((a) => path.isAbsolute(a) && fs.existsSync(a)) : [])

function setupBackground({ getWindow, iconPath, isDev }) {
  const file = path.join(app.getPath('userData'), 'background.json')
  let enabled = false
  try { enabled = JSON.parse(fs.readFileSync(file, 'utf8')).enabled === true } catch { /* primeira vez */ }
  let quitting = false
  let tray = null
  let blocker = null

  const fromMain = (e) => e.sender === getWindow()?.webContents && e.senderFrame === e.sender.mainFrame
  const startHidden = enabled && process.argv.includes(HIDDEN_ARG)

  function show() {
    const win = getWindow()
    if (!win) return
    if (win.isMinimized()) win.restore()
    const wasHidden = !win.isVisible()
    win.show()
    win.focus()
    if (wasHidden) win.webContents.send('window:visible', true)
  }

  function hide() {
    const win = getWindow()
    if (!win || !win.isVisible()) return
    win.hide()
    win.webContents.send('window:visible', false)
  }

  function loginItem(on) {
    if (isDev || !app.isPackaged) return
    // O portatil roda de uma pasta temporaria: registra o .exe portatil de verdade.
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
    try { app.setLoginItemSettings({ openAtLogin: on, path: exe, args: [HIDDEN_ARG] }) } catch (err) { console.warn('[visor] login item:', err.message) }
  }

  // Atalho no menu "Enviar para" do Explorador.
  function sendTo(on) {
    if (isDev || !app.isPackaged) return
    const link = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'SendTo', 'Celular (Visor).lnk')
    const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath
    try {
      if (on) shell.writeShortcutLink(link, 'create', { target: exe, args: SEND_ARG, description: 'Enviar para o celular', icon: exe, iconIndex: 0 })
      else fs.rmSync(link, { force: true })
    } catch (err) { console.warn('[visor] enviar para:', err.message) }
  }

  function apply() {
    loginItem(enabled)
    sendTo(enabled)
    if (enabled && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension')
    if (!enabled && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null }
    if (enabled && !tray) {
      tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }))
      tray.setToolTip('Visor · controle remoto')
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Abrir Visor', click: show },
        { type: 'separator' },
        { label: 'Sair', click: () => { quitting = true; app.quit() } },
      ]))
      tray.on('click', show)
    }
    if (!enabled && tray) { tray.destroy(); tray = null }
  }

  ipcMain.on('remote:background', (e, on) => {
    if (!fromMain(e) || typeof on !== 'boolean' || on === enabled) return
    enabled = on
    try { fs.writeFileSync(file, JSON.stringify({ enabled })) } catch { /* sem disco: vale ate fechar */ }
    apply()
    if (!enabled && !getWindow()?.isVisible()) show()
  })
  // Lido de forma sincrona na partida do renderer (decide entre so-host e o app inteiro).
  ipcMain.on('window:visible?', (e) => { e.returnValue = !!getWindow()?.isVisible() || !startHidden })
  // Aparelho novo pedindo acesso: a aprovacao e na tela do PC, entao a janela aparece.
  ipcMain.on('remote:attention', (e) => { if (fromMain(e)) show() })

  app.on('before-quit', () => { quitting = true })

  apply()

  return {
    startHidden,
    show,
    // Ligado ao 'close' da janela: com o modo ligado, fechar so esconde.
    onClose(event) {
      if (!enabled || quitting) return
      event.preventDefault()
      hide()
    },
  }
}

module.exports = { setupBackground, sentPaths }
