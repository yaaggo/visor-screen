# Contas, banco e Realtime

Supabase `visor-screen`, ref `gyqnzjjvugrfpbnfjbrf`, `sa-east-1`, plano gratuito. O esquema vigente é a soma de
`supabase/migrations/`; consulte lá em vez de confiar em resumo.

- Tabelas em `public`, todas com RLS: `profiles`, `servers`, `server_members`, `channels`, `messages`. Ler servidor, canal ou mensagem
  exige ser dono ou membro. O dono administra; cada um apaga as próprias mensagens.
- Mensagens novas pertencem ao canal da call. Canais antigos de texto existem no banco, fora da interface.
- Storage: `avatars` (público, WebP de 256 px até 64 KiB, escrita só do dono) e `desktop-updates` (leitura autenticada).
- `npx supabase db push --remote --yes` (sem `--remote` ele procura um Docker local). `config push` altera só o que está em `config.toml`.

## Contas

E-mail confirmado e senha de 8+ caracteres. O nome também serve para entrar.

- **Cadastro**: o trigger `on_auth_user_created` reserva o nome; sem confirmar em 24 h, o nome é liberado.
- **Entrar pelo nome**: a RPC `login_email(nome, senha)` confere a senha antes de devolver o e-mail; 8 erros em 15 min bloqueiam o nome.
- **Conta antiga** (e-mail sintético `<nome>@visor-screen.vercel.app`, senha `visor-pin:<pin>`): entra com o PIN e vincula e-mail e senha uma vez.
- **Códigos**: 6 dígitos digitados no app, porque desktop e Android não recebem links. O botão do e-mail serve na web (`authLink.js`).
- "Esqueci a senha" sempre responde "enviado", para não revelar quais e-mails têm conta.
- **Envio**: Gmail do app (`visor.app.contas@gmail.com`) por SMTP, configurado só no painel (Auth > Emails). A senha de app nunca vai ao repositório.

## Realtime

- Canais privados por tópico: `calls:<servidor>` (diretório, tabuleiro, radar), `screen:<canal>` (sala) e `remote:<uid>`.
- A chave de presença é a instância do app (`endpointId`), não o usuário: a mesma conta pode estar no PC e no celular.
- `presencePublisher` agrupa mudanças e respeita no máximo 4 publicações em 30 s. Efeito: em rajadas, a presença chega aos outros com até 30 s de atraso.
  O pedido de vídeo não depende dela.
- `acquireTopic` mantém um canal por tópico, reabre após queda e o fecha 1,5 s após o último uso. Quem publica faz `untrack` ao sair.
- `liveRows.js` reconcilia o SELECT com os eventos que chegaram durante a consulta.

## Sessão

O supabase-js para de renovar o token com a página oculta. `keepSession.js` cobre isso com uma checagem a cada 30 s. Falha de rede na abertura
mostra "Reconectando" e conserva a sessão; só sessão revogada volta ao login.
