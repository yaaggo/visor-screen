# Publicação

GitHub `yaaggo/visor-screen` (privado). Push em `main` publica a web na Vercel (projeto `visor-screen`); outra branch gera prévia.

## Versão nova

1. Se o C++ mudou, `npm run native`. Rode `npm test` (as partes de UI podem rodar em paralelo, ver AGENTS.md).
2. `npm version X.Y.Z --no-git-tag-version`
3. Migração pendente: `npx supabase db push --remote --dry-run`, depois `--yes`, **antes** do push do app que depende dela.
4. Commit e push em `main`; confira o deploy.
5. `npm run dist:win` (instalador e portátil em `release/`) e `npm run dist:android`.
6. `gh release create vX.Y.Z --target <SHA completo>` com o instalador, o portátil e o APK.
7. `pwsh scripts/publish-update.ps1`: envia ao canal de atualização e apaga versões antigas.
8. Atualize o app instalado: `release/Visor-Setup-X.Y.Z.exe /S`. Isso fecha o Visor; se houver sessão remota ou transmissão ativa, espere ou pergunte.

## Desktop

O app consulta `desktop-updates/latest.json` a cada 15 min, baixa em partes de 24 MB, confere o SHA-256 e mostra o ícone. O clique instala
com `/S --force-run`. Os executáveis não são assinados: o SmartScreen avisa na primeira instalação.

O bucket divide 1 GB com o resto do projeto e cada versão ocupa ~116 MB. O script de publicação remove as antigas antes e depois; não envie versões à mão.

## Android

- Requer JDK 21 e Android SDK (platform 36). `versionCode` = major*10000 + minor*100 + patch. Capacitor 8 (o 9 exige Node 24).
- Assinatura em `~/.visor-android/` (`visor-release.jks` e `keystore.properties`), fora do repositório. **Perder a chave impede qualquer atualização.**
- `apkUpdate.js` lê `android/latest.json`, e a `MainActivity` baixa, confere e abre o instalador. O Android sempre pede um toque para instalar.
- Emulador: AVD `visor_qa`. Para apontar ao Vite, use um build debug temporário com `server.url` e `adb reverse`, e restaure o config depois.

## Vercel

Functions em `gru1`; corpo de requisição até 4,5 MB (por isso o teste de upload usa 4 MB). `ELECTRON_SKIP_BINARY_DOWNLOAD=1` evita baixar o
Electron no build. Sem CLI global: use `npx vercel` e `npx supabase`. Electron sem binário: `node node_modules/electron/install.js`.
