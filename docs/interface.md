# Interface

Motion em CSS (molas `linear()`) com pouco JavaScript, sem biblioteca. Referência: https://designbookmark.com/motion

## Telas

- **Deck** (`ServerHub`): servidores em leque de cartas. Arrastar ao centro ou clicar entra; a carta + cria ou entra por convite; segurar
  uma carta mostra a lixeira (apaga o próprio servidor, sai do alheio). 3, 5 ou 7 cartas por página conforme a largura.
- **Tabuleiro** (`ServerBoard`): cada canal de transmissão é uma mesa; jogar a própria carta entra na call.
- **Sala** (`ScreenChannel` + `CardTable`): transmissões na mesa, pessoas disponíveis e as cartas Tela e Câmera na mão. Chaves: `<pessoa>` =
  tela, `<pessoa>:cam` = câmera; `off` guarda o que foi devolvido à mão.
- **Miniplayer**: arrastar uma transmissão para fora da janela. Desktop: janela própria (`mini.cjs`). Web: Document PiP ou cartão flutuante.
- **Clipes** (`#/clips`, só desktop): leque de clipes e player no centro.
- **Link da sala**: `#/j/<convite>/<canal>/<perfil>` entra no servidor, abre a sala e assiste quem mandou o link.
- **Ping**: Alt+clique num ponto da transmissão aparece para todos.

A call continua ao navegar: o `Shell` mantém a `ScreenChannel` montada.

## Detalhes que quebram fácil

- **Cartas** (`fanPhysics.js`): uma carta nunca atravessa outra; o z-index só muda quando nenhuma sobreposta troca de lado. O foco só troca após o
  ponteiro andar 10 px, porque as cartas se movem sob o mouse parado. A área de hover se estende abaixo da carta erguida.
- **Nada é selecionável nem arrastável nativamente** fora de campos e mensagens (`main.jsx` cancela `dragstart`).
- **Campo ASCII** (`asciiField.js`): atualiza só as células que mudam e para sem foco, com a aba oculta e durante a própria transmissão.
- **Tooltips** usam popover na camada superior e não abrem pelo foco vindo de um toque.
- **Zoom no desktop** é tratado em `before-input-event` (o atalho padrão não funciona no teclado ABNT2).
- **Miniplayer**: `window.open('about:blank')` nunca dispara `load`; espere só o `readyState`.

## Carregamento

`ServerBoard`, `ScreenChannel`, `ClipsPage` e o controle remoto entram sob demanda por `lazyPart` e são pré-carregados quando o deck fica ocioso. O
CSS deles está em `partStyles.js`, na ordem certa.

## Celular

- Tela cheia (`fullscreen.js`): palco -> player nativo do `<video>` (iPhone) -> `video.requestFullscreen`.
- Um toque mostra os controles, dois abrem a tela cheia. `:hover` só dentro de `(hover: hover)`.
- Até 860 px a lateral vira gaveta; até 600 px o chat vira painel inferior. Campos com 16 px (o iOS dá zoom abaixo disso).
- **Entrada no servidor**: nada pesado durante a animação. No toque, o campo do deck pausa (fica só a onda em CSS) e o do tabuleiro acende após
  720 ms (`delay`); o contexto de áudio nasce ocioso, antes do primeiro toque (`sound.js`). As capas são WebP
  (`scripts/celestial-webp.cjs`): em SVG, os filtros eram refeitos a cada quadro.
- Sem `getDisplayMedia`, só a câmera pode ser transmitida.
