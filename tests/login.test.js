import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cleanEmail, cleanName, cooldownLeft, isLegacy, nameHint, passwordScore, reasonFor,
  requestReset, signIn, signUp, startCooldown, verifyCode,
} from '../src/lib/login.js'

const user = { id: 'u1', email: 'ana@x.com', user_metadata: {} }
const session = { user }
const invalid = { status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' }

function client({ rpc, signIn: si = async () => ({ data: { session }, error: null }), signUp: su, profile = { id: 'u1', username: 'ana' }, verifyOtp, reset, resend } = {}) {
  const calls = { signIn: [], rpc: [], insert: 0 }
  return {
    calls,
    rpc: async (name, args) => { calls.rpc.push([name, args]); return rpc ? rpc(name, args) : { data: [], error: null } },
    auth: {
      signInWithPassword: async (a) => { calls.signIn.push(a); return si(a) },
      signUp: su,
      verifyOtp,
      resetPasswordForEmail: reset,
      resend,
    },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profile, error: null }) }) }),
      insert: (row) => ({ select: () => ({ single: async () => { calls.insert++; return { data: row, error: null } } }) }),
    }),
  }
}

test('entrar com e-mail vai direto ao Supabase', async () => {
  const c = client()
  const r = await signIn(c, 'Ana@X.com ', 'segredo123')
  assert.equal(r.status, 'ok')
  assert.deepEqual(c.calls.signIn[0], { email: 'ana@x.com', password: 'segredo123' })
  assert.equal(c.calls.rpc.length, 0)
})

test('entrar pelo nome usa o e-mail que o RPC devolve', async () => {
  const c = client({ rpc: async () => ({ data: [{ email: 'ana@x.com', legacy: false }], error: null }) })
  const r = await signIn(c, 'ana', 'segredo123')
  assert.equal(r.status, 'ok')
  assert.deepEqual(c.calls.signIn[0], { email: 'ana@x.com', password: 'segredo123' })
})

test('conta antiga: nome + PIN entra com a senha derivada', async () => {
  const c = client({ rpc: async () => ({ data: [{ email: 'ana@visor-screen.vercel.app', legacy: true }], error: null }) })
  await signIn(c, 'ana', '12')
  assert.deepEqual(c.calls.signIn[0], { email: 'ana@visor-screen.vercel.app', password: 'visor-pin:12' })
})

test('nome ou senha errados: RPC vazio, nem tenta o Auth', async () => {
  const c = client()
  assert.deepEqual(await signIn(c, 'ana', 'x'), { status: 'error', reason: 'wrong' })
  assert.equal(c.calls.signIn.length, 0)
})

test('nome bloqueado por tentativas', async () => {
  const c = client({ rpc: async () => ({ data: null, error: { code: 'P0429', message: 'rate_limited' } }) })
  assert.deepEqual(await signIn(c, 'ana', 'x'), { status: 'error', reason: 'busy' })
})

test('e-mail sem confirmar devolve o e-mail para pedir o codigo', async () => {
  const c = client({ signIn: async () => ({ data: {}, error: { status: 400, code: 'email_not_confirmed', message: 'Email not confirmed' } }) })
  assert.deepEqual(await signIn(c, 'ana@x.com', 'segredo123'), { status: 'error', reason: 'unconfirmed', email: 'ana@x.com' })
})

test('rede caida e senha errada no e-mail', async () => {
  assert.deepEqual(await signIn(client({ signIn: async () => { throw new TypeError('Failed to fetch') } }), 'a@x.com', 'x'), { status: 'error', reason: 'offline' })
  assert.deepEqual(await signIn(client({ signIn: async () => ({ data: {}, error: invalid }) }), 'a@x.com', 'x'), { status: 'error', reason: 'wrong' })
})

test('cadastro: codigo enviado, nome no metadata', async () => {
  let args
  const c = client({ signUp: async (a) => { args = a; return { data: { user: { identities: [{}] }, session: null }, error: null } } })
  const r = await signUp(c, { name: 'Ana', email: 'ana@x.com', password: 'segredo123' })
  assert.deepEqual(r, { status: 'sent', email: 'ana@x.com' })
  assert.equal(args.options.data.username, 'Ana')
})

test('cadastro: nome em uso (trigger) e e-mail ja confirmado', async () => {
  const taken = client({ signUp: async () => ({ data: {}, error: { status: 500, code: 'unexpected_failure', message: 'Database error saving new user' } }) })
  assert.deepEqual(await signUp(taken, { name: 'a', email: 'a@x.com', password: '12345678' }), { status: 'error', reason: 'taken' })
  const dup = client({ signUp: async () => ({ data: { user: { identities: [] }, session: null }, error: null }) })
  assert.deepEqual(await signUp(dup, { name: 'a', email: 'a@x.com', password: '12345678' }), { status: 'error', reason: 'emailTaken' })
})

test('codigo: cadastro entra com perfil; codigo vencido', async () => {
  const ok = client({ verifyOtp: async () => ({ data: { session, user }, error: null }) })
  const r = await verifyCode(ok, { email: 'ana@x.com', token: '123456', type: 'signup' })
  assert.equal(r.status, 'ok')
  assert.equal(r.profile.username, 'ana')
  const bad = client({ verifyOtp: async () => ({ data: {}, error: { status: 403, code: 'otp_expired', message: 'Token has expired or is invalid' } }) })
  assert.deepEqual(await verifyCode(bad, { email: 'a@x.com', token: '000000', type: 'signup' }), { status: 'error', reason: 'code' })
})

test('recuperar senha nao revela se o e-mail existe, mas mostra o limite', async () => {
  const any = client({ reset: async () => ({ error: { status: 400, code: 'user_not_found', message: 'x' } }) })
  assert.deepEqual(await requestReset(any, 'a@x.com'), { status: 'sent', email: 'a@x.com' })
  const lim = client({ reset: async () => ({ error: { status: 429, code: 'over_email_send_rate_limit', message: 'email rate limit exceeded' } }) })
  assert.deepEqual(await requestReset(lim, 'a@x.com'), { status: 'error', reason: 'wait' })
})

test('espera entre reenvios', () => {
  const store = new Map()
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }
  assert.equal(cooldownLeft('signup', 'a@x.com', 1000), 0)
  startCooldown('signup', 'a@x.com', 1000)
  assert.equal(cooldownLeft('signup', 'a@x.com', 1000), 60)
  assert.equal(cooldownLeft('signup', 'a@x.com', 31000), 30)
  assert.equal(cooldownLeft('recovery', 'a@x.com', 31000), 0)
  assert.equal(cooldownLeft('signup', 'a@x.com', 61000), 0)
})

test('forca da senha, conta antiga e limpeza dos campos', () => {
  assert.equal(passwordScore(''), 0)
  assert.equal(passwordScore('abc1234'), 1)
  assert.equal(passwordScore('abcdefgh'), 2)
  assert.equal(passwordScore('abcdefgh1A'), 3)
  assert.equal(passwordScore('abcdefgh1A!xyz'), 4)
  assert.equal(isLegacy({ email: 'ana@visor-screen.vercel.app' }), true)
  assert.equal(isLegacy({ email: 'ana@gmail.com' }), false)
  assert.equal(cleanEmail(' Ana@Gmail.COM '), 'ana@gmail.com')
  assert.equal(cleanName('João Pé'), 'JoaoPe')
  assert.equal(nameHint('a', true), 'Mínimo 2 letras')
  assert.equal(nameHint('ana!'), 'Só letras, números, _ . -')
  assert.equal(reasonFor({ code: 'weak_password' }), 'weak')
  assert.equal(reasonFor({ code: 'email_exists' }), 'emailTaken')
})
