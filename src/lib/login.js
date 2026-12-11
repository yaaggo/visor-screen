// Contas (1.27.0): e-mail real confirmado + senha de 8+ caracteres. O nome continua sendo a identidade no app
// e serve para entrar (o RPC login_email devolve o e-mail da conta so para quem acertou a senha).
// Contas antigas: e-mail sintetico <nome>@visor-screen.vercel.app com senha "visor-pin:<pin>" (o Supabase
// exige 6+). Entram pelo nome + PIN e o app pede e-mail e senha nova (tela de boas-vindas).

export const NAME = /^[a-zA-Z0-9_.-]{2,20}$/
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const MIN_PASSWORD = 8
export const LEGACY_DOMAIN = '@visor-screen.vercel.app'
export const passwordFor = (pin) => `visor-pin:${pin}`
export const isLegacy = (user) => !!user?.email?.toLowerCase().endsWith(LEGACY_DOMAIN)

// Acentos viram a letra simples (joão -> joao); espacos saem. O resto fica para a dica mostrar.
export const cleanName = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s/g, '')
export const cleanEmail = (value) => value.replace(/\s/g, '').toLowerCase()

// Dica curta no lugar do rotulo enquanto o nome nao e aceito.
export function nameHint(name, typingNext = false) {
  if (!name || NAME.test(name)) return ''
  if (/[^a-zA-Z0-9_.-]/.test(name)) return 'Só letras, números, _ . -'
  return typingNext ? 'Mínimo 2 letras' : ''
}

// Forca da senha em 0-4 (barra sob o campo). Abaixo de 8 caracteres nunca passa de 1.
export function passwordScore(pw) {
  if (!pw) return 0
  if (pw.length < MIN_PASSWORD) return 1
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter(r => r.test(pw)).length
  let s = 2
  if (pw.length >= 12 || kinds >= 3) s++
  if (pw.length >= 16 || (pw.length >= 12 && kinds >= 3)) s++
  return s
}

// Para onde os links do e-mail voltam. No desktop (file://) e no Android, a versao web.
const WEB = 'https://visor-screen.vercel.app/'
export function authRedirect() {
  if (typeof location === 'undefined') return WEB
  const native = typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.()
  return location.protocol.startsWith('http') && !native ? location.origin + '/' : WEB
}

export const MESSAGES = {
  wrong: 'Dados incorretos',
  busy: 'Muitas tentativas, aguarde',
  offline: 'Sem conexão',
  retry: 'Tente de novo',
  taken: 'Nome em uso',
  emailTaken: 'E-mail já em uso',
  emailInvalid: 'E-mail inválido',
  weak: 'Senha fraca',
  code: 'Código inválido ou vencido',
  wait: 'Aguarde para reenviar',
  closed: 'Cadastro fechado',
}

const status = (e) => e?.status
const code = (e) => e?.code || ''
const msg = (e) => e?.message || ''
const rateLimited = (e) => status(e) === 429 || /rate.?limit/i.test(code(e)) || /rate limit|P0429|rate_limited/i.test(msg(e)) || code(e) === 'P0429'
const offline = (e) => e?.name === 'AuthRetryableFetchError' || status(e) === 0 || e instanceof TypeError
const badCredentials = (e) => code(e) === 'invalid_credentials' || (status(e) === 400 && /invalid login credentials/i.test(msg(e)))

export function reasonFor(e) {
  if (!e) return 'retry'
  if (code(e) === 'over_email_send_rate_limit' || /email rate limit|security purposes.*seconds/i.test(msg(e))) return 'wait'
  if (rateLimited(e)) return 'busy'
  if (offline(e)) return 'offline'
  if (badCredentials(e)) return 'wrong'
  if (code(e) === 'email_not_confirmed') return 'unconfirmed'
  if (code(e) === 'weak_password') return 'weak'
  if (code(e) === 'email_exists' || code(e) === 'user_already_exists') return 'emailTaken'
  if (code(e) === 'email_address_invalid' || code(e) === 'validation_failed') return 'emailInvalid'
  if (code(e) === 'otp_expired' || code(e) === 'otp_disabled' || /token has expired or is invalid/i.test(msg(e))) return 'code'
  if (code(e) === 'signup_disabled') return 'closed'
  // o trigger do cadastro (nome em uso) chega como "Database error saving new user"
  if (/database error saving new user|username_taken/i.test(msg(e))) return 'taken'
  return 'retry'
}
const fail = (e) => ({ status: 'error', reason: reasonFor(e) })

// Perfil da conta; quem cadastrou pelo app novo ja tem (trigger). Reserva: cria pelo nome do cadastro.
export async function ensureProfile(client, user) {
  const found = await client.from('profiles').select('id, username').eq('id', user.id).maybeSingle()
  if (found.error) return { error: found.error }
  if (found.data) return { profile: found.data }
  const name = user.user_metadata?.username
  if (!name) return { profile: null }
  const ins = await client.from('profiles').insert({ id: user.id, username: name }).select('id, username').single()
  if (ins.error) return { error: ins.error.code === '23505' ? { message: 'username_taken' } : ins.error }
  return { profile: ins.data }
}

async function finish(client, session) {
  const { profile, error } = await ensureProfile(client, session.user)
  if (error) return fail(error)
  if (!profile) return { status: 'error', reason: 'retry' }
  return { status: 'ok', session, user: session.user, profile }
}

// Entrar com e-mail ou nome + senha. Pelo nome tambem entra quem ainda usa o PIN antigo.
export async function signIn(client, identifier, password) {
  try {
    let email = identifier.trim().toLowerCase()
    let pass = password
    if (!email.includes('@')) {
      const { data, error } = await client.rpc('login_email', { p_name: identifier.trim(), p_password: password })
      if (error) return fail(error)
      const row = Array.isArray(data) ? data[0] : data
      if (!row?.email) return { status: 'error', reason: 'wrong' }
      email = row.email
      if (row.legacy) pass = passwordFor(password)
    }
    const { data, error } = await client.auth.signInWithPassword({ email, password: pass })
    if (error) {
      const r = fail(error)
      return r.reason === 'unconfirmed' ? { ...r, email } : r
    }
    return finish(client, data.session)
  } catch (e) {
    return fail(e)
  }
}

export async function nameAvailable(client, name) {
  try {
    const { data, error } = await client.rpc('username_available', { p_name: name })
    return error ? null : !!data
  } catch {
    return null
  }
}

// Cadastro: o Supabase manda o codigo de 6 digitos (e o link) para o e-mail; a conta so entra depois.
export async function signUp(client, { name, email, password }) {
  try {
    const { data, error } = await client.auth.signUp({
      email, password, options: { data: { username: name }, emailRedirectTo: authRedirect() },
    })
    if (error) return fail(error)
    // E-mail ja confirmado em outra conta: o Supabase responde "ok" sem identidades (nao manda nada).
    if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) return { status: 'error', reason: 'emailTaken' }
    if (data?.session) return finish(client, data.session)
    return { status: 'sent', email }
  } catch (e) {
    return fail(e)
  }
}

// Codigo do e-mail -> sessao. type: signup | recovery | email_change.
export async function verifyCode(client, { email, token, type }) {
  try {
    const { data, error } = await client.auth.verifyOtp({ email, token, type })
    if (error) return fail(error)
    if (type === 'recovery' || !data?.session) return { status: 'ok', session: data?.session, user: data?.user }
    return finish(client, data.session)
  } catch (e) {
    return fail(e)
  }
}

export async function resend(client, { email, type }) {
  try {
    const { error } = type === 'recovery'
      ? await client.auth.resetPasswordForEmail(email, { redirectTo: authRedirect() })
      : await client.auth.resend({ type, email, options: { emailRedirectTo: authRedirect() } })
    return error ? fail(error) : { status: 'sent' }
  } catch (e) {
    return fail(e)
  }
}

// Recuperar senha: sempre "enviado" para nao revelar se o e-mail tem conta (so o limite aparece).
export async function requestReset(client, email) {
  const r = await resend(client, { email, type: 'recovery' })
  return r.status === 'error' && (r.reason === 'wait' || r.reason === 'busy' || r.reason === 'offline') ? r : { status: 'sent', email }
}

export async function setPassword(client, password) {
  try {
    const { data, error } = await client.auth.updateUser({ password, data: { password_set: true } })
    return error ? fail(error) : { status: 'ok', user: data.user }
  } catch (e) {
    return fail(e)
  }
}

// Conta antiga: senha nova na hora, e-mail fica pendente ate o codigo.
export async function linkEmail(client, email) {
  try {
    const { error } = await client.auth.updateUser({ email }, { emailRedirectTo: authRedirect() })
    return error ? fail(error) : { status: 'sent', email }
  } catch (e) {
    return fail(e)
  }
}

// Espera entre reenvios, guardada por e-mail+tipo (sobrevive a recarregar a pagina).
const COOLDOWN_MS = 60_000
const coolKey = (type, email) => `visor.mailCooldown.${type}.${email}`
export function cooldownLeft(type, email, now = Date.now()) {
  try {
    const at = Number(localStorage.getItem(coolKey(type, email)) || 0)
    if (!at) return 0
    return Math.max(0, Math.ceil((at + COOLDOWN_MS - now) / 1000))
  } catch {
    return 0
  }
}
export function startCooldown(type, email, now = Date.now()) {
  try { localStorage.setItem(coolKey(type, email), String(now)) } catch { /* sem storage */ }
}
