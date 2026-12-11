import { useEffect, useRef, useState } from 'react'
import { Check, Link2, Mail } from 'lucide-react'
import { supabase } from '../lib/supabase.js'
import { Scramble } from './ui.jsx'
import { useRoute } from '../lib/route.js'
import {
  cleanEmail, cleanName, EMAIL, MESSAGES, MIN_PASSWORD, NAME, nameAvailable, nameHint,
  requestReset, resend, signIn, signUp, startCooldown, verifyCode,
} from '../lib/login.js'
import { CodeInput, Field, GoButton, LinkRow, PasswordField, useCooldown } from './authUi.jsx'

// Fases do botao/cartao: idle | busy | done | error (error sacode o cartao e volta a idle).
function usePhase() {
  const [phase, setPhase] = useState('idle')
  const [error, setError] = useState('')
  const lock = useRef(false) // Enter + clique no mesmo instante: uma tentativa so
  const run = async (fn) => {
    if (lock.current) return
    lock.current = true
    setPhase('busy')
    setError('')
    try { return await fn() } finally { lock.current = false }
  }
  const fail = (reason) => {
    setError(MESSAGES[reason] || MESSAGES.retry)
    setPhase('error')
    setTimeout(() => setPhase(p => (p === 'error' ? 'idle' : p)), 500)
  }
  return { phase, setPhase, error, setError, run, fail }
}

export function Brand({ invite }) {
  return (
    <div className="brand">
      <span className="brand-mark" aria-hidden />
      <Scramble text="visor" className="brand-name" />
      {invite && <span className="login-invite" data-tip="Link de sala" aria-label="Link de sala"><Link2 size={13} strokeWidth={2}/>sala</span>}
    </div>
  )
}

// Codigo de 6 digitos enviado por e-mail (cadastro, recuperar senha, vincular e-mail).
export function CodeStep({ type, email, onVerified, onBack, backLabel = 'Voltar', extra }) {
  const [code, setCode] = useState('')
  const { phase, setPhase, error, setError, run, fail } = usePhase()
  const left = useCooldown(type, email)
  const [sent, setSent] = useState(false)

  const verify = (token) => run(async () => {
    const r = await verifyCode(supabase, { email, token, type })
    if (r.status !== 'ok') { setCode(''); return fail(r.reason) }
    setPhase('done')
    setTimeout(() => onVerified(r), 420)
  })
  const again = async () => {
    if (left > 0) return
    startCooldown(type, email)
    setError('')
    const r = await resend(supabase, { email, type })
    if (r.status === 'error') fail(r.reason)
    else { setSent(true); setTimeout(() => setSent(false), 1800) }
  }

  return (
    <form className={`login-card auth-view phase-${phase}`} onSubmit={e => { e.preventDefault(); code.length === 6 && verify(code) }}>
      <Brand />
      <div className="auth-note auth-in" style={{ '--i': 0 }}>
        <span className="auth-note-icon"><Mail size={15}/></span>
        <span className="auth-note-text">
          <b>{error || 'Código enviado'}</b>
          <span title={email}>{email}</span>
        </span>
      </div>
      <CodeInput value={code} onChange={v => { setCode(v); setError('') }} onComplete={verify} error={!!error} busy={phase === 'busy' || phase === 'done'} i={1} />
      <LinkRow i={2}>
        <button type="button" onClick={onBack}>{backLabel}</button>
        {extra}
        <button type="button" onClick={again} disabled={left > 0} className="auth-resend">
          {sent ? <><Check size={13}/> Enviado</> : left > 0 ? `Reenviar ${left}s` : 'Reenviar'}
        </button>
      </LinkRow>
    </form>
  )
}

function LoginView({ invite, onReady, go, prefill }) {
  const [id, setId] = useState(prefill || '')
  const [password, setPassword] = useState('')
  const { phase, setPhase, error, run, fail } = usePhase()
  const passRef = useRef(null)
  const isEmail = id.includes('@')
  const valid = (isEmail ? EMAIL.test(id) : NAME.test(id)) && password.length >= 1

  const submit = (e) => {
    e.preventDefault()
    if (!valid) return
    run(async () => {
      await supabase.auth.signOut({ scope: 'local' })
      const r = await signIn(supabase, id, password)
      if (r.status === 'ok') {
        setPhase('done')
        return setTimeout(() => onReady(r.profile, r.user), 520)
      }
      if (r.reason === 'unconfirmed') return go('code', { type: 'signup', email: r.email, back: 'login' })
      if (r.reason === 'wrong') { setPassword(''); passRef.current?.focus() }
      fail(r.reason)
    })
  }

  return (
    <form className={`login-card auth-view phase-${phase}`} onSubmit={submit}>
      <Brand invite={invite} />
      <Field
        className="auth-wide" i={0} label="e-mail ou usuário" error={error} value={id} autoFocus maxLength={80}
        autoComplete="username" autoCapitalize="none"
        onChange={v => setId(v.includes('@') ? cleanEmail(v) : cleanName(v))}
        onKeyDown={e => e.key === 'Enter' && !password && (e.preventDefault(), passRef.current?.focus())}
      />
      <PasswordField i={1} label="senha" value={password} onChange={setPassword} autoComplete="current-password" inputRef={passRef} />
      <GoButton ready={valid} phase={phase} label="Entrar" i={1} />
      <LinkRow i={2}>
        <button type="button" onClick={() => go('signup')}>Criar conta</button>
        <button type="button" onClick={() => go('forgot', { email: isEmail ? id : '' })}>Esqueci a senha</button>
      </LinkRow>
    </form>
  )
}

function SignupView({ invite, go, onReady }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [free, setFree] = useState(null) // null = nao sabe ainda
  const { phase, error, run, fail } = usePhase()

  useEffect(() => {
    setFree(null)
    if (!NAME.test(name)) return
    let on = true
    const t = setTimeout(async () => { const ok = await nameAvailable(supabase, name); if (on) setFree(ok) }, 350)
    return () => { on = false; clearTimeout(t) }
  }, [name])

  const nameErr = (error === MESSAGES.taken ? error : '') || nameHint(name, !!email) || (free === false ? MESSAGES.taken : '')
  const emailErr = (error === MESSAGES.emailTaken || error === MESSAGES.emailInvalid ? error : '') || (email && password && !EMAIL.test(email) ? MESSAGES.emailInvalid : '')
  const passErr = password && confirm && password.length < MIN_PASSWORD ? `Mínimo ${MIN_PASSWORD} caracteres` : (error === MESSAGES.weak ? error : '')
  const confirmErr = confirm && password && confirm.length >= password.length && confirm !== password ? 'Senhas diferentes' : ''
  const otherErr = error && ![MESSAGES.taken, MESSAGES.emailTaken, MESSAGES.emailInvalid, MESSAGES.weak].includes(error) ? error : ''
  const valid = NAME.test(name) && free !== false && EMAIL.test(email) && password.length >= MIN_PASSWORD && confirm === password

  const submit = (e) => {
    e.preventDefault()
    if (!valid) return
    run(async () => {
      await supabase.auth.signOut({ scope: 'local' })
      const r = await signUp(supabase, { name, email, password })
      if (r.status === 'sent') { startCooldown('signup', email); return go('code', { type: 'signup', email, back: 'signup' }) }
      if (r.status === 'ok') return onReady(r.profile, r.user)
      if (r.reason === 'taken') setFree(false)
      fail(r.reason)
    })
  }

  return (
    <form className={`login-card auth-view phase-${phase}`} onSubmit={submit}>
      <Brand invite={invite} />
      <Field className="auth-wide" i={0} label="usuário" error={nameErr} value={name} autoFocus maxLength={20}
        autoComplete="username" autoCapitalize="none" onChange={v => setName(cleanName(v))}
        end={<span className="field-count" aria-hidden>{free && NAME.test(name) ? <Check size={14}/> : name.length ? `${name.length}/20` : ''}</span>} />
      <Field className="auth-wide" i={1} label="e-mail" error={emailErr} value={email} type="email" maxLength={120}
        autoComplete="email" autoCapitalize="none" inputMode="email" onChange={v => setEmail(cleanEmail(v))} />
      <PasswordField className="auth-wide" i={2} label="senha" error={passErr} value={password} onChange={setPassword} autoComplete="new-password" strength />
      <PasswordField i={3} label="confirmar senha" error={confirmErr || otherErr} value={confirm} onChange={setConfirm} autoComplete="new-password" />
      <GoButton ready={valid} phase={phase} label="Criar conta" i={3} />
      <LinkRow i={4}>
        <button type="button" onClick={() => go('login')}>Já tenho conta</button>
      </LinkRow>
    </form>
  )
}

function ForgotView({ go, prefill }) {
  const [email, setEmail] = useState(prefill || '')
  const { phase, error, run, fail } = usePhase()
  const valid = EMAIL.test(email)
  const submit = (e) => {
    e.preventDefault()
    if (!valid) return
    run(async () => {
      const r = await requestReset(supabase, email)
      if (r.status === 'error') return fail(r.reason)
      startCooldown('recovery', email)
      go('code', { type: 'recovery', email, back: 'forgot' })
    })
  }
  return (
    <form className={`login-card auth-view phase-${phase}`} onSubmit={submit}>
      <Brand />
      <Field i={0} label="e-mail da conta" error={error} value={email} type="email" autoFocus maxLength={120}
        autoComplete="email" autoCapitalize="none" inputMode="email" onChange={v => setEmail(cleanEmail(v))} />
      <GoButton ready={valid} phase={phase} label="Enviar código" i={0} />
      <LinkRow i={1}>
        <button type="button" onClick={() => go('login')}>Voltar</button>
      </LinkRow>
    </form>
  )
}

// Tela inicial: Entrar (padrao) -> Criar conta / Esqueci a senha -> codigo do e-mail.
// onReady(profile, user) entra no app; onRecovered() abre a tela de senha nova (sessao de recuperacao).
export default function Login({ onReady, onRecovered, notice }) {
  const { join: invite } = useRoute()
  const [view, setView] = useState({ name: 'login', n: 0 })
  const go = (name, data = {}) => setView(v => ({ name, n: v.n + 1, ...data }))

  return (
    <main className="login">
      {notice && <div className="auth-toast" role="status">{notice}</div>}
      <div key={view.n} className="auth-stage">
        {view.name === 'login' && <LoginView invite={invite} onReady={onReady} go={go} prefill={view.email} />}
        {view.name === 'signup' && <SignupView invite={invite} go={go} onReady={onReady} />}
        {view.name === 'forgot' && <ForgotView go={go} prefill={view.email} />}
        {view.name === 'code' && <CodeStep
          type={view.type}
          email={view.email}
          onBack={() => go(view.back || 'login', { email: view.email })}
          onVerified={(r) => view.type === 'recovery' ? onRecovered() : onReady(r.profile, r.user)}
        />}
      </div>
    </main>
  )
}
