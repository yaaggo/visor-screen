import { Suspense, createElement, lazy, useState } from 'react'

// Componente carregado sob demanda. Ja carregado (ou pre-carregado), renderiza na hora, sem suspender nem
// mostrar o fallback por um quadro. O tipo escolhido fica fixo por instancia: trocar de lazy para o componente
// real depois remontaria a parte (uma sala reconectaria). preload() baixa o arquivo sem montar nada.
export function lazyPart(load, name = 'default') {
  let mod = null, promise = null
  const preload = () => promise ??= load().then(m => (mod = m), e => { promise = null; throw e })
  const Lazy = lazy(() => preload().then(m => ({ default: m[name] })))
  function Part(props) {
    const [Type] = useState(() => mod ? mod[name] : Lazy)
    return createElement(Suspense, { fallback: null }, createElement(Type, props))
  }
  Part.preload = preload
  return Part
}
