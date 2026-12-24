// Ponte minima e segura entre o app web e o processo principal.
const { contextBridge, ipcRenderer, sharedTexture, webUtils } = require('electron')

const canReceiveTexture = typeof sharedTexture?.setSharedTextureReceiver === 'function'
if (canReceiveTexture) {
  sharedTexture.setSharedTextureReceiver(async ({ importedSharedTexture }, id) => {
    let frame
    try {
      frame = importedSharedTexture.getVideoFrame()
      window.postMessage({ type: 'visor:capture:frame', id, frame }, '*', [frame])
    } catch (error) {
      console.warn('[visor-capture]', error)
    } finally {
      frame?.close()
      importedSharedTexture.release()
    }
  })
}

function subscribe(channel, callback) {
  const listener = (_event, ...args) => callback(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.off(channel, listener)
}

contextBridge.exposeInMainWorld('visor', {
  desktop: true,
  checkUpdate: auth => ipcRenderer.invoke('update:check', auth),
  installUpdate: auth => ipcRenderer.invoke('update:install', auth),
  onUpdateProgress: callback => subscribe('update:progress',callback),
  onUpdateReady: callback => subscribe('update:ready',callback),
  attention: () => ipcRenderer.send('attention'),
  // Janela visivel? Escondida = modo so-host do controle remoto (sem o app inteiro carregado).
  windowVisible: () => ipcRenderer.sendSync('window:visible?'),
  onWindowVisible: callback => subscribe('window:visible', callback),
  platform: process.platform,
  sources: () => ipcRenderer.invoke('sources'),
  audioApps: () => ipcRenderer.invoke('audio:apps'),
  audioSupported: () => ipcRenderer.invoke('audio:supported'),
  selfPid: () => ipcRenderer.invoke('self-pid'),
  boost: (on) => ipcRenderer.invoke('boost', on),
  captureAvailable: () => canReceiveTexture ? ipcRenderer.invoke('capture:available') : Promise.resolve(false),
  captureStart: (id, source, preset) => ipcRenderer.invoke('capture:start', id, source, preset),
  capturePreset: (id, preset) => ipcRenderer.invoke('capture:preset', id, preset),
  captureStop: (id) => ipcRenderer.invoke('capture:stop', id),
  onCaptureEnd: (callback) => subscribe('capture:ended', callback),
  onCaptureStats: (callback) => subscribe('capture:stats', callback),
  audioStart: (id, pid, exclude) => ipcRenderer.invoke('audio:start', id, pid, exclude),
  audioStop: (id) => ipcRenderer.invoke('audio:stop', id),
  onAudio: (callback) => subscribe('audio:data', callback),
  onAudioEnd: (callback) => subscribe('audio:end', callback),
  // Clipes de replay (Videos\Visor Clips) e F9 global enquanto o replay esta armado
  clips: {
    save: (clip) => ipcRenderer.invoke('clips:save', clip),
    list: () => ipcRenderer.invoke('clips:list'),
    read: (name) => ipcRenderer.invoke('clips:read', name),
    folder: () => ipcRenderer.invoke('clips:folder'),
    reveal: (name) => ipcRenderer.invoke('clips:reveal', name),
    remove: (name) => ipcRenderer.invoke('clips:remove', name),
  },
  replayArm: (on) => ipcRenderer.invoke('replay:arm', on),
  // Miniplayer (mini.cjs): posicao, seguir o cursor, tamanho animado
  mini: {
    show: () => ipcRenderer.send('mini:show'),
    hide: () => ipcRenderer.send('mini:hide'),
    place: (rect) => ipcRenderer.send('mini:place', rect),
    follow: (opts) => ipcRenderer.send('mini:follow', opts),
    unfollow: () => ipcRenderer.invoke('mini:unfollow'),
    resize: (opts) => ipcRenderer.send('mini:resize', opts),
    onCursor: (callback) => subscribe('mini:cursor', callback),
  },
  onReplaySave: (callback) => subscribe('replay:save', callback),
  // Controle remoto deste PC (remote.cjs + visor-input.exe)
  remote: {
    available: () => ipcRenderer.invoke('remote:available'),
    hostname: () => ipcRenderer.invoke('remote:hostname'),
    displays: () => ipcRenderer.invoke('remote:displays'),
    session: (opts) => ipcRenderer.invoke('remote:session', opts),
    display: (id) => ipcRenderer.invoke('remote:display', id),
    clipboard: (text) => ipcRenderer.invoke('remote:clipboard', text),
    cursor: () => ipcRenderer.invoke('remote:cursor'),
    onCursor: (callback) => subscribe('remote:cursor-move', callback),
    input: (m) => ipcRenderer.send('remote:input', m),
    // Janelas, programas, arquivos, som e energia (pc.cjs, files.cjs): { value } ou { error: 'texto curto' }.
    pc: (name, args) => ipcRenderer.invoke('remote:pc', name, args),
    adminSend: (data) => ipcRenderer.send('remote:admin-send', data),
    onAdminData: (callback) => subscribe('remote:admin-data', callback),
    macs: () => ipcRenderer.invoke('remote:macs'),
    edit: (on) => ipcRenderer.send('remote:edit', !!on),
    privacy: (on) => ipcRenderer.send('remote:privacy', !!on),
    onEvent: (callback) => subscribe('remote:event', callback),
    // Arquivos escolhidos aqui para o celular: janela de escolha, arrastados para o Visor ou "Enviar para" do Windows.
    pick: () => ipcRenderer.invoke('remote:pick'),
    describe: (files) => ipcRenderer.invoke('remote:describe', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
    onSend: (callback) => subscribe('remote:send', callback),
    // Segundo plano (background.cjs): inicia com o Windows, bandeja, fechar so esconde, PC sem suspender.
    background: (on) => ipcRenderer.send('remote:background', !!on),
    attention: () => ipcRenderer.send('remote:attention'),
  },
})
