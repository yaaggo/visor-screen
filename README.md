<div align="center">

<img src="electron/icon.png" width="84" alt="Ícone do Visor">

# Visor

**Compartilhe a tela em até 1080p60, converse na mesma sala e controle o seu PC pelo celular.**

Web · Windows · Android

[Abrir no navegador](https://visor-screen.vercel.app) · [Baixar para Windows ou Android](https://github.com/yaaggo/visor-screen/releases/latest) · [Como usar](TUTORIAL.md)

<img src="docs/imagens/sala.webp" alt="Sala do Visor com a transmissão de um jogo no centro, canais à esquerda e chat à direita">

</div>

## O que é

O Visor é um lugar para ver a tela dos amigos enquanto vocês conversam. Cada servidor é uma carta, cada canal é uma mesa, e assistir a alguém é
colocar a carta da pessoa na mesa. O vídeo vai direto de quem transmite para quem assiste.

<div align="center">
<img src="docs/imagens/entrada.webp" width="860" alt="Animação: a carta do servidor abre o tabuleiro, a carta da pessoa entra na mesa e a transmissão aparece">
</div>

- **Imagem fluida**: até 1080p a 60 quadros por segundo, com bitrate ajustável até 50 Mb/s.
- **Várias telas na mesma mesa**: assista a mais de uma transmissão e deixe sua tela e sua câmera no ar juntas.
- **Voz e chat na sala**: o microfone começa sempre desligado e o volume é ajustado por pessoa.
- **Som do que você quiser**: no Windows, tire o Discord ou qualquer outro programa do áudio transmitido.
- **Replay com F9**: salve os últimos 30 segundos ou 1 minuto sem sair do jogo.
- **Controle remoto**: mouse, teclado, janelas e arquivos do PC no celular.

## Conheça

### Escolha um servidor

Os servidores ficam em um leque. O ponto claro mostra onde há alguém ao vivo. Clique em uma carta ou arraste-a para o centro para entrar.

<img src="docs/imagens/deck.webp" alt="Leque de cartas, uma por servidor, com capas de planetas e galáxias">

### Sente-se a uma mesa

Cada mesa é um canal de transmissão. Antes de entrar, você já vê quem está lá e quem está transmitindo.

<img src="docs/imagens/tabuleiro.webp" alt="Tabuleiro do servidor com três mesas, duas delas com transmissões ao vivo">

### Assista a mais de uma pessoa

Coloque quantas cartas quiser na mesa. **Alt + clique** marca um ponto que aparece para todos, como o do rafa na imagem. Arraste a transmissão para fora
da janela e ela vira um miniplayer. O link da sala leva os convidados direto para a mesa.

<img src="docs/imagens/mesa.webp" alt="Duas transmissões na mesma mesa, um jogo e um editor de código, com um ponto marcado sobre o jogo">

### Transmita do seu jeito

No aplicativo para Windows, escolha a tela ou a janela, a qualidade e quais programas ficam sem som. O teste de rede sugere um bitrate que cabe no seu
upload.

<img src="docs/imagens/transmitir.webp" alt="Painel de transmissão com seleção de tela, áudio por aplicativo, replay, resolução e bitrate">

### Guarde as melhores jogadas

Com o **Replay** ligado durante a transmissão, **F9** salva o que acabou de acontecer em `Vídeos\Visor Clips`. Os clipes ficam em um leque, prontos para rever.

<img src="docs/imagens/clipes.webp" alt="Player de clipes com o leque de replays salvos embaixo">

### Leve no bolso

O app Android e o navegador do celular mostram a mesma sala. E, com **Remoto**, o celular vira touchpad e teclado do seu PC.

<div align="center">
<img src="docs/imagens/celular.webp" width="31%" alt="Sala do Visor no celular">
<img src="docs/imagens/remoto-tela.webp" width="31%" alt="Área de trabalho do PC no celular, com touchpad embaixo">
<img src="docs/imagens/remoto-painel.webp" width="31%" alt="Painel do controle remoto com mídia, volume e atalhos">
</div>

<div align="center">
<img src="docs/imagens/remoto-codigo.webp" width="31%" alt="Código de quatro dígitos para aprovar o celular no PC">
<img src="docs/imagens/remoto-janelas.webp" width="31%" alt="Janelas abertas no PC em miniatura">
<img src="docs/imagens/remoto-arquivos.webp" width="31%" alt="Pastas do PC abertas no celular">
</div>

- Na primeira vez, um código igual nas duas telas confirma o aparelho, e a aprovação é feita no PC.
- Troque de janela, abra programas, controle a mídia e o volume, copie e cole entre os dois.
- Envie e baixe arquivos. Se a conexão cair, a transferência continua de onde parou.
- A qualidade acompanha a rede, e o modo **Dados** gasta até cerca de 0,6 GB por hora.

> [!NOTE]
> O controle remoto ainda é restrito a contas liberadas. As demais contas não veem a opção.

<sub>As imagens mostram a interface real do Visor com pessoas, conversas, jogos e arquivos fictícios.</sub>

## O que funciona em cada lugar

| | Web | Windows | Android |
|---|:-:|:-:|:-:|
| Assistir, voz e chat | Sim | Sim | Sim |
| Transmitir a câmera | Sim | Sim | Sim |
| Transmitir a tela | No computador | Sim | Não |
| Escolher quais programas saem no áudio | Não | Sim | Não |
| Replay F9 e clipes | Não | Sim | Não |
| Miniplayer fora da janela | Se o navegador permitir | Sim | Não |
| Controlar um PC * | Sim | Sim | Sim |
| Ser controlado * | Não | Sim | Não |

\* Só para contas liberadas.

## Instalar

| Plataforma | Como |
|---|---|
| **Web** | Abra [visor-screen.vercel.app](https://visor-screen.vercel.app) |
| **Windows** | Baixe `Visor-Setup` na [última versão](https://github.com/yaaggo/visor-screen/releases/latest), ou o `portable` para usar sem instalar |
| **Android 7 ou mais novo** | Baixe o `.apk` na [última versão](https://github.com/yaaggo/visor-screen/releases/latest) |

O instalador não é assinado, então o Windows pode mostrar um aviso do SmartScreen na primeira vez. O áudio por aplicativo pede Windows 11 (ou Windows 10
build 20348+). O aplicativo avisa quando há versão nova.

Depois, crie a conta com usuário, e-mail e senha, e digite o código de 6 dígitos que chega no e-mail. O passo a passo está no [tutorial](TUTORIAL.md).

### Quanto de internet preciso

Quem transmite envia uma cópia do vídeo para cada espectador. Multiplique o valor pelo número de pessoas e deixe uma folga:

| Qualidade | Upload por espectador |
|---|---|
| 1080p60 | 25 Mb/s |
| 1080p30 | 8 Mb/s |
| 720p60 | 6 Mb/s |
| 720p30 | 4 Mb/s |
| 480p30 | 2 Mb/s |

São os valores iniciais, e você pode mudá-los. Espectadores no celular recebem no máximo 10 Mb/s.

## Como funciona

```mermaid
flowchart LR
    A["Quem transmite"] == "vídeo e áudio (WebRTC)" ==> B["Quem assiste"]
    A == "uma conexão por pessoa" ==> C["Quem assiste"]
    A -. "login, chat, presença e sinalização" .- S[("Supabase")]
    B -.- S
    C -.- S
```

- **Um só código React** roda no navegador, no Electron e no Capacitor.
- **Vídeo e voz vão direto entre as pessoas**, criptografados pelo WebRTC. O Supabase cuida de contas, mensagens e do encontro entre os aparelhos.
- **No Windows, a captura é feita em Rust** com Windows Graphics Capture e Direct3D 11. O áudio por aplicativo é um programa pequeno em C++.
- **Sem servidor TURN configurado**, duas redes muito fechadas podem não conseguir se conectar.

| Parte | Tecnologia |
|---|---|
| Interface | React 19, Vite 8, CSS sem biblioteca de componentes |
| Desktop | Electron 45, Rust, C++ |
| Android | Capacitor 8 |
| Contas, banco e tempo real | Supabase |
| Hospedagem e funções | Vercel |

## Desenvolver

Você precisa do Node.js 22.12 ou mais novo e de um projeto no Supabase com as migrações de [`supabase/migrations`](supabase/migrations) aplicadas.

```bash
git clone https://github.com/yaaggo/visor-screen.git
cd visor-screen
npm install
cp .env.example .env.local   # preencha VITE_SUPABASE_URL e VITE_SUPABASE_PUBLISHABLE_KEY
npm run dev                  # http://localhost:5173
```

| Comando | O que faz |
|---|---|
| `npm run dev` | Versão web |
| `npm run desktop:dev` | Aplicativo desktop, com o `npm run dev` aberto em outro terminal |
| `npm run native:capture` | Compila os programas em Rust que o desktop usa (Rust MSVC) |
| `npm test` | Testes unitários e de interface |
| `npm run dist:win` | Instalador e versão portátil para Windows |
| `npm run dist:android` | APK, com JDK 21, Android SDK e chave de assinatura |

Algumas telas abrem sem login durante o desenvolvimento: `#/deck-teste`, `#/mesa-teste`, `#/voz-teste` e `#/remoto-teste`.

### Documentação

| Assunto | Arquivo |
|---|---|
| Uso do aplicativo | [TUTORIAL.md](TUTORIAL.md) |
| Captura, WebRTC, áudio e replay | [docs/transmissao.md](docs/transmissao.md) |
| Controle remoto | [docs/controle-remoto.md](docs/controle-remoto.md) |
| Interface e animações | [docs/interface.md](docs/interface.md) |
| Contas, banco e tempo real | [docs/contas-e-dados.md](docs/contas-e-dados.md) |
| Versões e publicação | [docs/publicacao.md](docs/publicacao.md) |
| Mapa do código e regras do projeto | [AGENTS.md](AGENTS.md) |
