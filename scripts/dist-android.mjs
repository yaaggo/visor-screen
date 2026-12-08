// Gera o APK assinado do Visor Android: build web -> cap sync -> gradle assembleRelease -> release/Visor-<versao>.apk
// Requer JDK 21 e Android SDK (platform 36). Chave em ~/.visor-android/keystore.properties (ver AGENTS.md > "Android").
import { execSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const env = { ...process.env }
const home = os.homedir()
env.ANDROID_HOME ??= path.join(home, 'AppData', 'Local', 'Android', 'Sdk')
if (!env.JAVA_HOME) {
  const adoptium = 'C:/Program Files/Eclipse Adoptium'
  const jdk = existsSync(adoptium) && execSync(`dir /b "${adoptium}"`, { shell: 'cmd.exe' }).toString().split(/\r?\n/).find((d) => d.startsWith('jdk-21'))
  if (jdk) env.JAVA_HOME = path.join(adoptium, jdk)
}
if (!existsSync(path.join(home, '.visor-android', 'keystore.properties')) && !env.VISOR_KEYSTORE)
  console.warn('[android] sem keystore: o APK sai sem assinatura')

const run = (cmd, cwd = root) => execSync(cmd, { cwd, env, stdio: 'inherit' })
run('npx vite build')
run('npx cap sync android')
const gradlew = path.join(root, 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')
run(`"${gradlew}" assembleRelease`, path.join(root, 'android'))

const apk = path.join(root, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
if (!existsSync(apk)) throw new Error('APK assinado nao encontrado: ' + apk)
mkdirSync(path.join(root, 'release'), { recursive: true })
const out = path.join(root, 'release', `Visor-${version}.apk`)
copyFileSync(apk, out)
console.log('[android]', out)
