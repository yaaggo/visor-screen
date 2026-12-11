import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, Eye, EyeOff, LoaderCircle } from 'lucide-react'
import { cooldownLeft, passwordScore } from '../lib/login.js'

// Campo com rotulo flutuante; erro ou dica tomam o lugar do rotulo (padrao do login desde a 1.0).
export function Field({ label, error, value, onChange, className = '', end, i = 0, inputRef, ...rest }) {
  return (
    <label className={`field auth-in ${value ? 'has-value' : ''} ${error ? 'has-error' : ''} ${className}`} style={{ '--i': i }}>
      <span className="field-label" aria-live="polite">{error || label}</span>
      <input ref={inputRef} value={value} onChange={e => onChange(e.target.value)} spellCheck={false} aria-label={label} {...rest} />
      {end}
    </label>
  )
}

export function PasswordField({ strength = false, ...props }) {
  const [show, setShow] = useState(false)
  const score = strength ? passwordScore(props.value) : 0
  return (
    <Field
      {...props}
      type={show ? 'text' : 'password'}
      className={`field-password ${strength ? 'has-strength' : ''} ${props.className || ''}`}
      end={<>
        <button type="button" className="field-eye" tabIndex={-1} onClick={() => setShow(v => !v)}
          aria-label={show ? 'Esconder senha' : 'Mostrar senha'} data-tip={show ? 'Esconder' : 'Mostrar'}>
          {show ? <EyeOff size={16}/> : <Eye size={16}/>}
        </button>
        {strength && <span className="field-strength" data-score={score} aria-hidden>
          {[1, 2, 3, 4].map(n => <i key={n} className={n <= score ? 'on' : ''}/>)}
        </span>}
      </>}
    />
  )
}

export function GoButton({ ready, phase, label, i = 0 }) {
  return (
    <button className={`go-btn auth-in ${ready ? 'is-ready' : ''}`} disabled={!ready || phase === 'busy'} aria-label={label} style={{ '--i': i }}>
      <span className="go-icon" data-show={phase === 'idle' || phase === 'error'}><ArrowRight size={18} /></span>
      <span className="go-icon spin" data-show={phase === 'busy'}><LoaderCircle size={18} /></span>
      <span className="go-icon" data-show={phase === 'done'}><Check size={18} /></span>
    </button>
  )
}

// Codigo de 6 digitos do e-mail, em caixas (conceito "OTP code"). Completo = envia sozinho.
export function CodeInput({ value, onChange, onComplete, error, busy, i = 0, length = 6 }) {
  const ref = useRef(null)
  useEffect(() => { ref.current?.focus() }, [])
  return (
    <label className={`pin pin-code auth-in ${error ? 'has-error' : ''} ${busy ? 'is-busy' : ''}`} aria-label="Código do e-mail" style={{ '--i': i, '--n': length }}>
      <input
        ref={ref}
        className="pin-input"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={value}
        maxLength={length}
        disabled={busy}
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, '').slice(0, length)
          onChange(v)
          if (v.length === length) onComplete?.(v)
        }}
      />
      {Array.from({ length }, (_, k) => (
        <span key={k} className={`pin-cell ${k < value.length ? 'is-filled' : ''} ${k === value.length ? 'is-caret' : ''}`}>
          {k < value.length ? <span className="pin-digit">{value[k]}</span> : <span className="pin-dot" />}
        </span>
      ))}
    </label>
  )
}

// Contagem para poder reenviar o e-mail (o servidor tambem recusa antes de 60 s).
export function useCooldown(type, email) {
  const [left, setLeft] = useState(() => cooldownLeft(type, email))
  useEffect(() => {
    setLeft(cooldownLeft(type, email))
    const t = setInterval(() => setLeft(cooldownLeft(type, email)), 500)
    return () => clearInterval(t)
  }, [type, email])
  return left
}

export function LinkRow({ children, i = 0 }) {
  return <div className="auth-links auth-in" style={{ '--i': i }}>{children}</div>
}
