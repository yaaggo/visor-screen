import { useRef, useState } from 'react'
import { supabase } from '../lib/supabase.js'
import { Scramble } from './ui.jsx'
import { cleanEmail, EMAIL, linkEmail, MESSAGES, MIN_PASSWORD, setPassword, startCooldown } from '../lib/login.js'
import { Field, GoButton, LinkRow, PasswordField } from './authUi.jsx'
import { Brand, CodeStep } from './Login.jsx'

function usePasswordPair() {
  const [password, setPw] = useState('')
  const [confirm, setConfirm] = useState('')
  const short = password && confirm && password.length < MIN_PASSWORD ? `Mínimo ${MIN_PASSWORD} caracteres` : ''
  const differ = confirm && password && confirm.length >= password.length && confirm !== password ? 'Senhas diferentes' : ''
  const ok = password.length >= MIN_PASSWORD && confirm === password
  return { password, setPw, confirm, setConfirm, short, differ, ok }
}

function usePhase() {
  const [phase, setPhase] = useState('idle')
  const [error, setError] = useState('')
  const lock = useRef(false)
  const run = async (fn) => {
    if (lock.current) return
    lock.current = true
    setPhase('busy'); setError('')
    try { return await fn() } finally { lock.current = false }
  }
  const fail = (reason) => {
    setError(MESSAGES[reason] || MESSAGES.retry)
    setPhase('error')
    setTimeout(() => setPhase(p => (p === 'error' ? 'idle' : p)), 500)
  }
  return { phase, setPhase, error, run, fail }
}

// Conta antiga (nome + PIN): uma vez so, senha nova e e-mail. A senha vale na hora; o e-mail fica pendente
// ate o codigo. Com a senha ja trocada da para seguir ("Depois") e o pedido do codigo volta no proximo login.
export function Welcome({ profile, user, onDone }) {
  const passwordSet = !!user?.user_metadata?.password_set
  const pending = user?.new_email || ''
  const [step, setStep] = useState(pending ? { name: 'code', email: pending } : { name: 'form' })
  const [email, setEmail] = useState(pending)
  const pair = usePasswordPair()
  const [pwDone, setPwDone] = useState(passwordSet)
  const { phase, setPhase, error, run, fail } = usePhase()

  const needPw = !pwDone
  const emailErr = (error === MESSAGES.emailTaken || error === MESSAGES.emailInvalid ? error : '') || (email && pair.password && !EMAIL.test(email) ? MESSAGES.emailInvalid : '')
  const other = error && error !== MESSAGES.emailTaken && error !== MESSAGES.emailInvalid ? error : ''
  const valid = EMAIL.test(email) && (!needPw || pair.ok)

  const submit = (e) => {
    e.preventDefault()
    if (!valid) return
    run(async () => {
      if (needPw) {
        const p = await setPassword(supabase, pair.password)
        if (p.status !== 'ok') return fail(p.reason)
        setPwDone(true)
      }
      const r = await linkEmail(supabase, email)
      if (r.status !== 'sent') return fail(r.reason)
      startCooldown('email_change', email)
      setPhase('idle')
      setStep({ name: 'code', email })
    })
  }

  if (step.name === 'code') return (
    <main className="login">
      <div className="auth-stage" key="code">
        <CodeStep
          type="email_change"
          email={step.email}
          backLabel="Trocar e-mail"
          onBack={() => setStep({ name: 'form' })}
          onVerified={() => onDone(true)}
          extra={<button type="button" onClick={() => onDone(false)}>Depois</button>}
        />
      </div>
    </main>
  )

  return (
    <main className="login">
      <div className="auth-stage" key="form">
        <form className={`login-card auth-view phase-${phase}`} onSubmit={submit}>
          <Brand />
          <div className="auth-hello auth-in" style={{ '--i': 0 }}>
            <Scramble text={`olá, ${profile.username}`} className="auth-hello-name" />
            <span>{needPw ? 'Agora com e-mail e senha' : 'Falta vincular o e-mail'}</span>
          </div>
          <Field className={needPw ? 'auth-wide' : ''} i={1} label="e-mail" error={emailErr || (!needPw ? other : '')} value={email} type="email" autoFocus maxLength={120}
            autoComplete="email" autoCapitalize="none" inputMode="email" onChange={v => setEmail(cleanEmail(v))} />
          {needPw && <>
            <PasswordField className="auth-wide" i={2} label="senha nova" error={pair.short || (error === MESSAGES.weak ? error : '')} value={pair.password} onChange={pair.setPw} autoComplete="new-password" strength />
            <PasswordField i={3} label="confirmar senha" error={pair.differ || (error !== MESSAGES.weak ? other : '')} value={pair.confirm} onChange={pair.setConfirm} autoComplete="new-password" />
          </>}
          <GoButton ready={valid} phase={phase} label="Salvar" i={needPw ? 3 : 1} />
          {!needPw && <LinkRow i={2}><button type="button" onClick={() => onDone(false)}>Depois</button></LinkRow>}
        </form>
      </div>
    </main>
  )
}

// Veio do codigo de "Esqueci a senha" (ou do link do e-mail): sessao de recuperacao, so falta a senha nova.
export function NewPassword({ onDone }) {
  const pair = usePasswordPair()
  const { phase, setPhase, error, run, fail } = usePhase()
  const submit = (e) => {
    e.preventDefault()
    if (!pair.ok) return
    run(async () => {
      const r = await setPassword(supabase, pair.password)
      if (r.status !== 'ok') return fail(r.reason)
      setPhase('done')
      setTimeout(onDone, 520)
    })
  }
  return (
    <main className="login">
      <div className="auth-stage">
        <form className={`login-card auth-view phase-${phase}`} onSubmit={submit}>
          <Brand />
          <PasswordField className="auth-wide" i={0} label="senha nova" error={pair.short || error} value={pair.password} onChange={pair.setPw} autoComplete="new-password" autoFocus strength />
          <PasswordField i={1} label="confirmar senha" error={pair.differ} value={pair.confirm} onChange={pair.setConfirm} autoComplete="new-password" />
          <GoButton ready={pair.ok} phase={phase} label="Salvar senha" i={1} />
        </form>
      </div>
    </main>
  )
}
