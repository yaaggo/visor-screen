// Ambiente: desktop (Electron, window.visor), app Android (Capacitor) ou navegador.
export const desktop = typeof window !== 'undefined' && !!window.visor?.desktop
// App Android: o Capacitor serve o build em https://localhost, entao /api precisa do endereco absoluto.
export const native = typeof window !== 'undefined' && !!window.Capacitor?.isNativePlatform?.()
export const API_BASE = location.protocol === 'file:' || native ? 'https://visor-screen.vercel.app' : ''
if (desktop) document.documentElement.classList.add('is-desktop')
if (native) document.documentElement.classList.add('is-native')
