# Controle remoto

O dono da conta controla o próprio PC pelo celular, pelo navegador ou por outro PC. Liberado só para as contas em
`src/lib/remoteUsers.js` **e** na RLS do tópico (`private.remote_topic_allowed()`, migração `20261208120000`): mude os dois.

Código: `src/lib/remote/` (host = PC, client = quem controla), `src/components/Remote*.jsx`, `electron/remote.cjs`,
`electron/background.cjs`, `electron/capture-rs/src/bin/visor-input.rs`.

## Fluxo

1. O PC publica presença `{ role: 'host', hostId, name, screens, busy, at }` no canal privado `remote:<uid>`.
2. Quem controla manda `hello` com `sid` (a tentativa), aparelho e token. Repete a cada 2,5 s, até 4 vezes: a primeira
   mensagem pode sair por um socket ainda reconectando. O PC trata a repetição sem criar outra sessão.
3. Aparelho novo: `pending` com um código de 4 dígitos igual nas duas telas, e o PC espera aprovação por 60 s. O PC guarda só o
   SHA-256 do token (256 bits); "Este PC" lista e remove aparelhos.
4. `ok` -> `offer` (quem controla) -> `answer` (PC), com `ice` nos dois sentidos. **Os candidatos que chegam antes da descrição
   remota ficam em fila nos dois lados.** Sem a fila, todos os candidatos do celular se perdiam enquanto o PC listava as telas.
5. `bye` leva o motivo: `timeout` e `error` permitem reconectar; `user` e `off` encerram.

Dois DataChannels: `ctl` (confiável: cliques, teclas, texto, ajustes) e `move` (sem ordem nem retransmissão: posições e, na
volta, o cursor do PC). Posições são numeradas (`i`) e as atrasadas são descartadas. O clique leva a própria posição.

## Reconexão

- Uma queda depois de `live` vira `reconnecting`: a última imagem fica na tela e um novo pedido, com outro `sid`, é feito por até
  90 s com a página visível. O PC reaproveita captura, som, tela e qualidade do mesmo aparelho.
- Celular em segundo plano: manda `pause`, o PC para o vídeo e guarda a sessão por 10 min. Ao voltar, `wakeRealtime()` testa o
  socket na hora (o batimento normal levaria até 60 s) e a sessão continua ou reconecta.
- Troca de rede (`online`, `connection change`) dispara a mesma verificação.
- PC: 12 s sem sinal encerra. Outro aparelho só assume se a sessão atual tiver caído ou estiver pausada.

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

Gestos no celular: mover como touchpad ou toque direto; toque = clique; toque duplo e segurar = arrastar; segurar ou dois dedos =
botão direito; dois dedos = rolagem com inércia; pinça = zoom; três dedos = mostrar ou esconder os controles. Fechar o
teclado solta os modificadores.

**Borda no PC**: quatro janelas Win32 finas (`border.rs`), atravessadas pelo clique e com `WDA_EXCLUDEFROMCAPTURE`, então não aparecem
para quem controla. Não volte a usar uma janela transparente do Chromium: ela cobria a tela inteira e travava a captura.

## Segundo plano no PC

Com "Permitir controle" ligado, o Visor inicia com o Windows (`--hidden`), fica na bandeja e fechar a janela só a esconde.
Escondido, o App monta apenas login e host. A suspensão automática é bloqueada; durante a sessão, o monitor também não apaga.

## Limites conhecidos

- UAC, tela de bloqueio e janelas de administrador não recebem entrada (UIPI do Windows).
- Sem TURN: duas redes com CGNAT podem não conectar (ver [transmissao.md](transmissao.md#rede)).
- Suspender o PC à mão ou fechar a tampa derruba o acesso.

## Como testar

`#/remoto-teste` simula o PC num canvas. No Electron, `#/remoto-teste?real` usa captura e entrada reais: não mande mouse nem
teclado se o usuário estiver no computador. `node tests/browser/run.mjs remote` cobre pareamento, reconexão e canal caído.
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
