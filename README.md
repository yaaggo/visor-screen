# Visor

Compartilhamento de tela até 1080p60 com chat, voz e controle remoto do próprio PC.

- **Web**: https://visor-screen.vercel.app
- **Windows**: áudio por aplicativo, placa de captura, replay F9, miniplayer
- **Android**: assistir e controlar o PC

```
npm install
npm run dev          # web
npm run desktop:dev  # desktop, com o `npm run dev` aberto em outro terminal
npm test
```

Copie `.env.example` para `.env.local` e preencha `VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY`. O desktop também precisa dos
helpers Rust: `npm run native:capture`.

Como usar: [TUTORIAL.md](TUTORIAL.md). Desenvolvimento: [AGENTS.md](AGENTS.md) e [docs/](docs/).
