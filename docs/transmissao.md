# Transmissão, áudio e replay

## Fontes (`src/lib/sources.js`)

- **Web**: `getDisplayMedia`. O áudio é o que o navegador oferecer (aba ou sistema inteiro).
- **Desktop, tela ou janela**: grade própria e motor **Rust** por padrão; Chromium continua no seletor.
- **Dispositivo** (câmera, placa de captura): `getUserMedia`, com entrada de áudio opcional sem AEC/AGC/NS.

## Captura Rust

`visor-capture.exe` (Windows Graphics Capture + D3D11) escala na GPU e publica texturas compartilhadas. `capture.cjs` as leva ao
renderer e `nativeCapture.js` as escreve num `MediaStreamTrackGenerator`.

- Até 3 capturas simultâneas (transmissão e controle remoto convivem).
- O helper guarda o quadro mais recente e publica no ritmo do preset. Tela parada: republica a cada 100 ms por 1,5 s, depois a cada 500 ms.
- 8 texturas no pool e no máximo 4 quadros em trânsito no renderer; além disso só o mais novo espera.
- `sendSharedTexture` tem limite fixo de 1 s: uma falha descarta aquele quadro. A sessão só acaba após 8 s sem entregar nada.
- Se o helper cair, a captura reabre na **mesma track** (0,3 / 1,5 / 4 s, até 5 vezes por minuto), sem renegociar.
- `ready` chega antes do primeiro quadro. Janela não espera quadro (jogo minimizado no alt-tab); tela inteira espera.
- O Windows precisa permitir captura sem borda. Tela cheia exclusiva pode não ser capturada: use sem borda.
- Relato de queda: comece por `userData/capture.log`.

## Sala WebRTC (`src/lib/screen.js`)

Malha 1 -> N: quem transmite abre uma conexão por espectador, então o upload é bitrate x espectadores. Supabase e Vercel só
fazem sinalização.

- Canal `screen:<canal>`: presença mais broadcast `signal`; `sid` descarta sinais velhos.
- Quatro transceivers fixos por conexão (vídeo e áudio da tela, vídeo e áudio da câmera). Ligar, trocar ou desligar é `replaceTrack`
  mais o sinal `slots`, sem renegociar. O espectador separa tela e câmera pelo índice do transceiver.
  O áudio da câmera vai sem `MediaStream`: apps até a 1.17 mostram o stream da última trilha e, com um próprio da câmera, ficavam
  conectados e sem imagem. Também não vai no da tela, porque o WebRTC sincroniza um só áudio por stream.
- Quem some da presença só perde a conexão após 15 s (`GONE_MS`); saída pela interface fecha na hora.
- H264 primeiro (encoder de hardware), `maintain-resolution`. Espectador no computador começa no bitrate escolhido, com piso de até
  4 Mb/s; espectador no **celular** tem teto de 10 Mb/s e usa os degraus de `adapt.js`, sem afetar os outros.
- Câmera ao lado da tela: até 540p e 1,5 Mb/s, prioridade baixa. A prévia de quem transmite pausa sem foco.

### Bitrate

Presets: 1080p60 25 Mb/s, 1080p30 8, 720p60 6, 720p30 4, 480p30 2. Teto de 50 Mb/s porque o encoder satura em ~55. O valor
sugerido é 80% do upload medido dividido pelos espectadores.

### Rede

A conexão é direta sempre que dá. O CGNAT do provedor às vezes usa uma porta por destino (NAT simétrico) e às vezes não, sem o IP mudar:
a mesma dupla conecta num dia e falha no outro. Só um retransmissor (TURN) resolve isso; IPv6 dos dois lados também, quando existe.

- `api/turn.js` lê da Vercel `TURN_URLS`, `TURN_USERNAME` e `TURN_CREDENTIAL` (principal) e os mesmos nomes com `TURN2_` (reserva). Sem
  eles, só STUN. Cloudflare continua aceita, mas pede cartão, e o dono não quer cartão em serviço nenhum.
- **A cota é do dono (`yago`)**: ele sempre pode usar; os outros, só numa call em que ele está. O nome está em `RELAY_OWNER` (`lib/relay.js`)
  e em `private.is_relay_owner()`: mude os dois.
  - Servidor: o app do dono chama `relay_here` a cada minuto na sala (vale 150 s, apagado ao sair) e `/api/turn?room=<canal>` pergunta a `relay_allowed`.
  - Cliente: `ScreenRoom.loadIce` descarta o retransmissor sem o dono na presença, e 45 s depois de ele sair as conexões retransmitidas
    caem e tentam a rota direta. As diretas não são tocadas.
  - A credencial do ExpressTURN é fixa: quem a extrair do app pode usá-la por fora. Se o uso subir sem explicação, troque a senha lá e na Vercel.
- **Uso do mês** (anel no topo do deck e na barra da sala, só para o dono): o ExpressTURN grátis dá 1000 GB por mês e não informa o consumo. Toda `RTCPeerConnection`
  passa por `watchRelay`, que soma os bytes dos pares com candidato local `relay` e envia a `relay_add` uma vez por minuto (total por dia, sem dizer
  de quem). O anel conta entrada e saída (×2) e zera no dia 1º: é estimativa, e versões até 1.31.0 não entram na soma.
  Na sala, o número é o gasto desde a entrada na call (total do mês agora menos o da entrada, até ~90 s de atraso); o toque mostra o do mês.
  Ao lado vai o ritmo por hora de todos na conta (`createCallUsage`, últimos 5 min); aparece depois de uns 2 a 3 min consumindo.
- Pelo retransmissor cada espectador tem teto de 6 Mb/s (`RELAY_BITRATE`, ~2,7 GB por hora). A rota aparece no diagnóstico como `TURN`.
- Apps até 1.30.1 não mandam o login e seguem só com conexão direta.

### Diagnóstico

O ícone de atividade no palco mostra os números das duas pontas. Compare na mesma cena: fps baixo já na captura = fonte ou GPU; captura
boa e codificação baixa = encoder; envio bom e recepção ruim = rede. `window.__room.sendStats` e `.stats` dão o mesmo em dev.
A prévia do próprio Visor em foco disputa GPU com o jogo, e capturar a tela onde ele aparece cria um espelho.
`scripts/compare-capture.mjs` compara os motores com cena repetível (`scripts/fixtures/capture-1080.cjs`).

## Áudio por aplicativo

`visor-audio.exe list` lista processos com som; `capture <pid> [exclude]` devolve float32 48 kHz estéreo no stdout. Requer Windows 10
build 20348+ ou Windows 11.

- **Mudo**: nada. **Tudo**: um fluxo que exclui o próprio Visor. **Tudo com exclusões**: um fluxo por app permitido, porque a API só
  exclui um processo por fluxo.
- `AppAudioMixer` mistura num AudioWorklet com a fila de `pcmQueue.js`. O helper que cai é religado, até 5 vezes por minuto.
- A fila tem folga de 20 a 60 ms e teto de 120. O que sobra nela por 1 s é atraso puro e sai com uma emenda de 5 ms: antes, uma engasgada
  deixava o som ~120 ms atrás da imagem até o fim da transmissão, e o WebRTC não enxerga esse atraso.
- Quem assiste ouve pelo amplificador (Web Audio), que soma ~50 ms fixos à saída, também fora da sincronia do WebRTC.
- O antivírus pode apagar o helper do portátil: `audio.cjs` confere o arquivo antes de executar.

## Voz (`src/lib/voice.js`)

Opcional, sempre começa desligada. Uma conexão de áudio por par, separada do vídeo, aberta quando alguém liga o microfone. Sinais `voice` no
canal da sala (`hi`, `state`, `need`, `offer`, `answer`, `ice`, `bye`): o id maior pede, o menor oferece. Trocar de microfone é
`replaceTrack`; silenciar é `track.enabled = false`. Quem fala é marcado direto no DOM (`[data-voice]`), sem renderizar a sala.

## Replay F9 (`src/lib/replay.js`)

Um `VideoEncoder` H264 num worker mantém os últimos 30 ou 60 s já codificados; F9 monta um MP4 sem recodificar, em `Videos\Visor Clips`.
Sem WebCodecs, usa dois `MediaRecorder`.

- O `AudioEncoder` só respeita o timestamp do **primeiro** bloco: o worker mantém o mapa de amostra para tempo.
- Não passe `frameRate` ao muxer: ele arredonda os tempos e duplica instantes.
- Transmitindo no Mudo, o clipe ainda grava o som do sistema.

## Não verificado

Partida real entre redes diferentes com três ou mais pessoas, placa de captura física, GPU AMD/Intel no replay e eco da voz com caixas de som.
