// Converte src/assets/celestial/*.svg em .webp (512x512), que e o que o app usa como capa.
// Os SVG tem filtros (turbulencia, desfoque) que o navegador refaz a cada mudanca de tamanho: na animacao de entrar
// no servidor isso travava o celular. Rodar depois de scripts/celestial.mjs: npx electron scripts/celestial-webp.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const dir = path.join(__dirname, '..', 'src', 'assets', 'celestial')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'visor-celestial-')))
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('about:blank')
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.svg'))) {
    const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(fs.readFileSync(path.join(dir, file), 'utf8'))
    const webp = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image(); img.src = ${JSON.stringify(url)}; await img.decode()
      const c = document.createElement('canvas'); c.width = c.height = 512
      c.getContext('2d').drawImage(img, 0, 0, 512, 512)
      return c.toDataURL('image/webp', .88)
    })()`)
    if (!webp.startsWith('data:image/webp')) throw new Error('Sem WebP: ' + file)
    fs.writeFileSync(path.join(dir, file.replace('.svg', '.webp')), Buffer.from(webp.split(',')[1], 'base64'))
  }
  app.exit(0)
}).catch(e => { console.error(e); app.exit(1) })
