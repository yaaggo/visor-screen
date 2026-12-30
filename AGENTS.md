# Visor (repositório gta-screen)

Compartilhamento de tela até 1080p60 com chat, voz e controle remoto do próprio PC. Um só código React roda em três lugares:

- **Web**: https://visor-screen.vercel.app
- **Desktop Windows** (Electron): seletor próprio de tela/janela, captura Rust, áudio por aplicativo, replay F9, miniplayer, controle remoto
- **Android** (Capacitor): o mesmo bundle num WebView, com atualização pelo próprio app

Este arquivo entra no contexto de toda sessão: mantenha-o curto e só com o que vale hoje. O histórico está no git e nas
GitHub Releases. Detalhe de cada área fica em `docs/`; leia o arquivo da área antes de mexer nela.

| Vai mexer em | Leia |
|---|---|
| captura, WebRTC da sala, áudio, voz, replay, bitrate | [docs/transmissao.md](docs/transmissao.md) |
| controle remoto (PC, celular, entrada, segundo plano) | [docs/controle-remoto.md](docs/controle-remoto.md) |
| deck, tabuleiro, mesa, miniplayer, clipes, celular, motion | [docs/interface.md](docs/interface.md) |
| banco, login, e-mail, Realtime, presença, sessão | [docs/contas-e-dados.md](docs/contas-e-dados.md) |
| versão, instalador, APK, canal de atualização, Vercel | [docs/publicacao.md](docs/publicacao.md) |

Guia para quem usa o app: [TUTORIAL.md](TUTORIAL.md).

## Regras

- Interface em pt-BR, preto/branco/cinza, sem cor de destaque, sem emoji, sem textos longos: ícones (lucide), tooltips
  curtos (`data-tip`, `aria-label`) e motion. Escolha entre várias opções abre em lista vertical, não em fileira de chips.
  Respeite `prefers-reduced-motion`.
- Tudo gratuito. Não estoure as cotas do Supabase e da Vercel (Storage: 1 GB, já houve incidente).
- JavaScript sem TypeScript. Dependências só em `devDependencies` (o bundle embute tudo; o instalador não leva `node_modules`).
- Nunca commite `.env.local`, chaves, nem `server.url` em `capacitor.config.json`. O SMTP e a senha de app só existem no painel do Supabase.
- Teste local com duas contas: transmita no **Mudo** ou deixe o espectador sem som. O Visor capturando o próprio
  espectador já criou eco em loop no Discord do usuário.
- O usuário pode estar usando o Visor instalado, até pelo celular. Encerre só processos que você abriu, pelo PID.
- Ao terminar um trabalho, publique conforme [docs/publicacao.md](docs/publicacao.md) e atualize o documento da área se o
  comportamento mudou. Diga o que não foi verificado.

## Comandos

```
npm run dev                  # web em http://localhost:5173 (lê .env.local)
npm run desktop:dev          # Electron no Vite dev (deixe o `npm run dev` aberto); perfil separado, convive com o app instalado
npm run native               # recompila visor-audio.exe (VS 2022 + Windows SDK 10.0.20348+); o .exe é versionado
npm run native:capture       # recompila visor-capture, visor-input e visor-service (Rust MSVC); não são versionados
npm run test:unit            # node --test, segundos
npm run test:ui              # Electron invisível + backend simulado
node tests/browser/run.mjs peers   # uma parte: app | chat | touch | peers | remote (podem rodar em paralelo)
npx vite build
```

Páginas de teste (só em dev, sem login): `#/remoto-teste` (`?real` no Electron usa captura e entrada de verdade),
`#/mesa-teste`, `#/deck-teste` (`?call`, `?live`), `#/voz-teste`, `#/clips-teste`; `#/sons` existe também em produção.
Em dev, `window.__room`, `__remote`, `__remoteHost`, `__topics` e `__fields` expõem os objetos vivos. Para automatizar o
Electron, abra com `-- --remote-debugging-port=9333` e use CDP.

## Mapa

```
api/                 functions da Vercel (gru1): turn.js (ICE), speed.js (teste de upload)
electron/
  main.cjs           janela, permissões, IPC; preload.cjs expõe window.visor
  capture.cjs        sessões do visor-capture.exe e texturas compartilhadas; screens.cjs = cache das telas
  audio.cjs          processos do visor-audio.exe
  remote.cjs         controle remoto: visor-input.exe e pedidos do celular; pc.cjs = janelas, programas, energia; files.cjs = arquivos
  admin.cjs          ponte com o visor-service (UAC e tela de bloqueio): só bytes cifrados; installer.nsh = desinstalação
  background.cjs     bandeja, início com o Windows e "Enviar para"
  clips.cjs, mini.cjs, updates.cjs
  capture-rs/        Rust: captura (capture.rs, gpu.rs), entrada (bin/visor-input.rs), consultas ao Windows (pc.rs), borda e tela privada (border.rs),
                     serviço de administrador (bin/visor-service.rs, secure.rs, agent.rs)
  native/            C++: visor-audio.cpp
src/lib/
  screen.js          ScreenRoom: presença, sinalização e conexões da sala; voice.js = malha de voz
  quality.js         presets, bitrates, SDP, codecs; adapt.js = degraus por banda; screenStats.js = getStats()
  sources.js, nativeCapture.js, appAudio.js, replay.js (+ replayWorker.js)
  remote/            controle remoto: host.js e desk.js (PC), client.js e transfers.js (quem controla), gestures.js, device.js (ponte Android)
  ice.js, turn.js, relay.js   servidores ICE, retransmissor (só com o dono na call) e contagem da cota
  topics.js, presence.js, keepSession.js, session.js, liveRows.js   Realtime e sessão
  login.js, authLink.js, route.js, apkUpdate.js, net.js
src/components/
  Shell.jsx          navegação e call ativa; carrega as partes sob demanda (lib/lazyPart.js)
  ServerHub (deck), ServerBoard (tabuleiro), ScreenChannel + CardTable (mesa), SharePanel, Voice, MiniPlayer, ClipsPage
  RemotePage (lista e aprovação), RemoteSession (tela de controle), RemotePanels, RemoteFiles, Login + AccountSetup + authUi
  *Lab.jsx           páginas de teste
supabase/            migrações, config.toml mínimo (só auth), modelos de e-mail
android/             projeto Capacitor; MainActivity tem a ponte VisorNative
scripts/             publish-update.ps1, dist-android.mjs, compare-capture.mjs, celestial.mjs
```

## Armadilhas que já custaram caro

- **Presença do Supabase**: 5 eventos por canal a cada 30 s; o 6º fecha o canal e a pessoa some da sala. Publique só por
  `presencePublisher`, nunca com `track()` direto.
- **Mesmo tópico, mesmo canal**: o realtime-js devolve o canal existente. Tópicos com mais de um uso passam por `acquireTopic`.
- **SDP**: o WebRTC lê `x-google-*` e os parâmetros do Opus da descrição **remota**. Quem envia vídeo reescreve o que recebeu.
- **Captura parada**: o WGC não entrega quadros de tela imóvel nem de janela minimizada. O helper repete o último quadro.
- **`MediaStreamTrackGenerator` não tem contrapressão**: limite os quadros em trânsito, senão a imagem atrasa segundos.
- **Regiões de arrastar no Electron** valem na ordem do DOM: um botão precisa vir depois da barra `drag`, senão não recebe clique.
- **CSS das partes sob demanda** entra só por `partStyles.js`; importado no componente, a ordem da cascata muda no build.
- **`visor-service` roda como SYSTEM**: nada no PC pode comandá-lo, só o celular autorizado, cifrado. Não crie atalho pelo Visor.
- **Medir fps**: confira o uso de CPU antes. Com a máquina a 100% por outro programa, os números não valem.
