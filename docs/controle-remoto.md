# Controle remoto

O dono da conta controla o próprio PC pelo celular, pelo navegador ou por outro PC. Liberado só para as contas em
`src/lib/remoteUsers.js` **e** na RLS do tópico (`private.remote_topic_allowed()`, migração `20261208120000`): mude os dois.

| Onde | O quê |
|---|---|
| `src/lib/remote/host.js`, `desk.js` | PC: sessão, captura; pedidos e arquivos do canal `data` |
| `src/lib/remote/client.js`, `transfers.js` | quem controla: conexão, `rpc()`, fila de arquivos |
| `transfer.js` | quadros, janela de envio (`Flow`) e mensagens em pedaços; lógica pura, testada |
| `gestures.js`, `prefs.js`, `device.js`, `inbox.js` | gestos, ajustes do aparelho, ponte Android/navegador, "Compartilhar com o Visor" |
| `src/components/RemoteSession.jsx` | tela da sessão: imagem, zoom, teclado, barra, avisos |
| `RemotePanels.jsx`, `RemoteFiles.jsx`, `remoteUi.jsx` | painéis, arquivos e peças comuns (folha, linhas, menu) |
| `electron/remote.cjs` | validação, helper, lista `CALLS` do que o celular pode pedir |
| `electron/pc.cjs`, `files.cjs`, `background.cjs` | janelas/programas/energia; arquivos; bandeja e "Enviar para" |
| `src/lib/remote/admin.js`, `electron/admin.cjs`, `capture-rs/src/bin/visor-service.rs`, `secure.rs`, `agent.rs` | avisos de administrador e tela de bloqueio |
| `electron/capture-rs/src/bin/visor-input.rs`, `pc.rs`, `border.rs` | entrada; consultas ao Windows; borda e tela privada |

## Fluxo

1. O PC publica presença `{ role: 'host', hostId, name, screens, busy, at }` no canal privado `remote:<uid>`.
2. Quem controla manda `hello` com `sid` (a tentativa), aparelho e token. Repete a cada 2,5 s, até 4 vezes: a primeira
   mensagem pode sair por um socket ainda reconectando. O PC trata a repetição sem criar outra sessão.
3. Aparelho novo: `pending` com um código de 4 dígitos igual nas duas telas, e o PC espera aprovação por 60 s. O PC guarda só o
   SHA-256 do token (256 bits); "Este PC" lista e remove aparelhos.
4. `ok` -> `offer` (quem controla) -> `answer` (PC), com `ice` nos dois sentidos. **Os candidatos que chegam antes da descrição
   remota ficam em fila nos dois lados.** Sem a fila, todos os candidatos do celular se perdiam enquanto o PC listava as telas.
5. `bye` leva o motivo: `timeout` e `error` permitem reconectar; `user` e `off` encerram.

Três DataChannels: `ctl` (confiável: cliques, teclas, texto, ajustes), `move` (sem ordem nem retransmissão: posições e, na
volta, o cursor do PC) e `data` (pedidos ao PC e arquivos). O PC anuncia `caps` no `info`; sem `desk` (versão antiga) a interface
esconde o que depende dele, porque a web atualiza antes do PC. Posições são numeradas (`i`) e as atrasadas são descartadas. O clique leva a própria posição.

## Reconexão

- Uma queda depois de `live` vira `reconnecting`: a última imagem fica na tela e um novo pedido, com outro `sid`, é feito por até
  90 s com a página visível. O PC reaproveita captura, som, tela e qualidade do mesmo aparelho.
- Celular em segundo plano: manda `pause`, o PC para o vídeo e guarda a sessão por 10 min. Ao voltar, `wakeRealtime()` testa o
  socket na hora (o batimento normal levaria até 60 s) e a sessão continua ou reconecta.
- Troca de rede (`online`, `connection change`) dispara a mesma verificação.
- PC: 12 s sem sinal encerra. App fechado (pausado **e** com a conexão caída): 30 s; a página avisa ao fechar (`pagehide`) quando dá tempo.
- O aparelho da sessão sempre pode entrar de novo: a lista nunca desativa um PC por estar "em uso", quem decide é o PC. Outro aparelho
  aprovado entra direto se a sessão atual tiver caído ou estiver pausada; senão, vê "Usar aqui" (`take`) e assume.

## Pedidos ao PC

`client.rpc(nome, args)` -> `Desk.answer` -> `window.visor.remote.pc` -> `CALLS` em `remote.cjs`. Um pedido novo entra em `CALLS` **e** no conjunto
`CALLS` de `desk.js`. Só valem com sessão aberta; o erro volta como texto curto em pt-BR, pronto para mostrar.

O helper responde consultas (`q ID CMD` -> `r ID JSON`) em threads próprias: uma resposta lenta não atrasa o mouse. Ele também avisa sozinho:
`s ok|admin|secure` (janela de administrador ou UAC/bloqueio), `b` (área de transferência mudou; programas de senha que pedem
sigilo são ignorados) e `e` (campo de texto em foco e onde está o cursor de texto).

- Miniaturas de janela usam `PrintWindow`. O `desktopCapturer` esperava até 5 s por janela que não estava desenhando.
- Ícones de programas são extraídos sob demanda: todos de uma vez levaram 37 s.
- Trazer uma janela para a frente exige que o último evento de entrada seja do próprio processo: por isso o `SendInput` vazio.

## Arquivos

- Quadro: `[id u32][posição f64][bytes]`. Quem recebe grava e responde `ack` com o total gravado. A mesma `id` continua de onde parou depois de
  uma queda; o PC guarda a parte por 10 min após o fim da sessão.
- `Flow` limita o que está no ar pelo atraso das respostas. Com imagem na tela, tolera 90 ms a mais; com a folha de arquivos inteira o PC para
  o vídeo e a banda fica para o envio. A confirmação (`ACK_EVERY`) precisa ser bem menor que a menor janela, senão os dois lados travam
  esperando um pelo outro (aconteceu num emulador lento).
- No PC, o arquivo cresce como `.visor-parte` e só ganha o nome no fim; nada é sobrescrito e apagar vai para a Lixeira. Destino padrão:
  `Downloads\Visor`. Pastas saem como `.zip` (tar do Windows).
- PC -> celular sem pedir: arrastar para o Visor, botão "Enviar ao celular" ou **Enviar para > Celular (Visor)** no Explorador. Sem
  sessão, espera na memória até o celular conectar.
- Android: grava por `MediaStore` em `Download/Visor`, em partes. `TransferService` mantém o app vivo com outro na frente.
  "Compartilhar > Visor" abre o controle remoto e envia ao PC escolhido (link abre no navegador do PC).
- Medido: ~6 MB/s com as duas pontas no mesmo processo, que é o teto do DataChannel do Chromium nessa condição.

## Avisos de administrador e tela de bloqueio (`visor-service`)

Serviço opcional do Windows, instalado de **Ajustes > Avisos e bloqueio** no celular. Roda como SYSTEM, então vale uma regra: **nenhum programa
do usuário pode comandá-lo, nem o próprio Visor**. Senão, qualquer malware aprovaria o próprio aviso de administrador.

- Instalar exige o UAC e um segundo aviso com um código de 8 dígitos (SHA-256 da chave do celular), igual ao do celular.
- Programa e chaves ficam em `Arquivos de Programas\Visor Control`; `keys.txt` só abre para SYSTEM e administradores.
- Comandos, senha e imagens vão cifrados entre o celular e o serviço (`secure.rs` descreve o protocolo: ECDH P-256 com chave fixa e
  temporária, HKDF, AES-256-GCM com o número da mensagem como nonce). O Visor só carrega bytes. A chave privada do celular não é exportável, e ele
  guarda a do serviço: se mudar, recusa.
- O agente (`agent.rs`) só existe com a tela protegida ou uma janela de administrador na frente, e até 20 s depois. Ele segue a área de trabalho que
  tem a entrada (`Winlogon` no UAC e no bloqueio) e manda JPEG só quando a imagem muda e o celular desenhou a anterior.
- Senha digitada em "Escrever e colar" vira teclas: não passa pela área de transferência nem pelo histórico.
- Remover: no celular, só esquece; no PC, "Remover" tira aquele aparelho e "Desativar acesso total" desinstala o serviço. Desinstalar o Visor também.
- Atualizar o Visor **não** troca o serviço instalado. Se o protocolo mudar, suba `VERSION` e peça uma nova ativação.
- `cargo build --bin visor-service` habilita `tests/admin.test.js`, que fala com o serviço de verdade sem administrador. UAC e bloqueio reais só dão para
  testar à mão.

## Imagem

- Captura Rust com `nocursor`; reserva Chromium, com o cursor dentro do vídeo. O `visor-input.exe` relata o cursor a cada 4 ms, o PC
  envia no máximo 60 vezes por segundo (30 em Dados) e quem controla o desenha e prevê a posição localmente.
- Qualidades em `shared.js` são **tetos**: Dados 720p30 1,2 Mb/s, Equilibrado 1080p60 5 Mb/s, Wi-Fi 1080p60 15 Mb/s.
- `lib/adapt.js` desce e sobe degraus (1080p60, 1080p30, 720p30, 540p30, 540p15, 360p15) a cada amostra de 1 s, por três sinais:
  estimativa de banda, CPU e quadros que a captura produz mas não saem. O terceiro é necessário porque, após uma queda brusca, o
  encoder envia bem menos que a estimativa.
- `render.js` desenha num canvas a partir do `MediaStreamTrackProcessor`; sem suporte, `<video>`. `desynchronized` fica desligado
  no Android.

## Entrada

`remote.cjs` valida tudo (lista branca de VKs, coordenadas de 0 a 1 convertidas para o retângulo físico da tela) e escreve no
stdin do `visor-input.exe`. O helper vive só durante a sessão; fechar o stdin solta teclas e botões e encerra o processo.
Comandos: `pos rel btn wheel key text lock release watch border wake`.

Gestos no celular: um dedo move (touchpad) ou clica onde toca (toque direto); toque duplo e segurar arrasta; segurar ou dois dedos
= botão direito; dois dedos rolam com inércia; pinça = zoom. Três dedos como no touchpad do Windows: lados = Alt+Tab (o Alt fica
apertado até soltar), cima = visão de tarefas, baixo = área de trabalho; toque = esconder os controles.

Modificadores: um toque vale para a próxima tecla ou clique, dois travam. Fechar o teclado solta tudo. O teclado abre sozinho quando um
toque dá foco a um campo de texto, aproxima a imagem do campo e fecha quando o foco sai.

**Tela privada**: uma janela preta por cima de todos os monitores, com a mesma receita da borda, então quem controla continua vendo. Some
quando a sessão acaba (o helper encerra).

**Borda no PC**: quatro janelas Win32 finas (`border.rs`), atravessadas pelo clique e com `WDA_EXCLUDEFROMCAPTURE`, então não aparecem
para quem controla. Não volte a usar uma janela transparente do Chromium: ela cobria a tela inteira e travava a captura.

## Segundo plano no PC

Com "Permitir controle" ligado, o Visor inicia com o Windows (`--hidden`), fica na bandeja e fechar a janela só a esconde.
Escondido, o App monta apenas login e host. A suspensão automática é bloqueada; durante a sessão, o monitor também não apaga.

## Limites conhecidos

- UAC, tela de bloqueio e janelas de administrador ignoram o controle comum (UIPI do Windows). Com o acesso total ativado no celular, quem
  responde é o `visor-service`; sem ele, o celular mostra um aviso.
- Reiniciar pelo celular: o Visor só volta depois de alguém entrar no Windows.
- Ligar pela rede (Wake-on-LAN) só no app Android, na mesma rede e com o recurso ativo na placa e na BIOS.
- Terminais e alguns programas não publicam o cursor de texto: ali o teclado é aberto à mão.
- Sem TURN configurado na Vercel: duas redes com CGNAT podem não conectar (ver [transmissao.md](transmissao.md#rede)). O retransmissor só atende a conta dona da cota.
- Suspender o PC à mão ou fechar a tampa derruba o acesso.

## Como testar

`#/remoto-teste` simula o PC num canvas (em tamanho de celular, mostra a interface de toque). No Electron, `#/remoto-teste?real` usa captura e entrada reais: não mande mouse nem
teclado se o usuário estiver no computador. `node tests/browser/run.mjs remote` cobre pareamento, reconexão, canal caído, arquivos com queda no meio e gestos. O PC falso
dos testes é `fakePc.js`. `VISOR_QA_LOG=1` mostra o console da página.
O limite de rede do DevTools **não** afeta WebRTC; para simular banda, passe o tráfego por um relay UDP local que limite a taxa.

Medido em 2026-12-22 no mesmo PC (loopback, tela real em movimento, 1080p60):

| | 1.27.1 | 1.28.0 |
|---|---|---|
| fps recebidos | 28 a 30 | 54 a 61 com CPU livre |
| conexão com o app já aberto | 7,6 s | 0,3 a 0,4 s; primeiro quadro em ~2 s |
| ciclos conectar/desconectar com imagem | 2 de 3 | 12 de 12 |
| tela parada | 0 quadros/s | 2 a 9 quadros/s |

O primeiro acesso depois de abrir o app leva de 6 a 8 s até a imagem. Com a rede limitada a 700 kb/s, a imagem congela por cerca de
3 s, estabiliza em 540p a ~10 fps e volta a 1080p60 uns 12 s depois de a rede melhorar.
