// Link do e-mail (?token_hash=...&type=...): confirma no Supabase e limpa o endereco (o hash da rota fica).
// O mesmo e-mail traz o codigo de 6 digitos para quem esta no app desktop/Android.
const TYPES = new Set(['signup', 'email', 'recovery', 'email_change'])

export async function consumeAuthLink(client) {
  const q = new URLSearchParams(location.search)
  const token_hash = q.get('token_hash')
  const type = q.get('type')
  if (!token_hash || !TYPES.has(type)) return null
  history.replaceState(null, '', location.pathname + location.hash)
  try {
    const { error } = await client.auth.verifyOtp({ token_hash, type })
    return { type, ok: !error }
  } catch {
    return { type, ok: false }
  }
}
