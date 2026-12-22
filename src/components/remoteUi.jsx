// Pecas comuns da lista e da sessao do controle remoto.
export const fmtGB = (mb) => (mb >= 1000 ? (mb / 1000).toFixed(1).replace('.', ',') + ' GB/h' : mb + ' MB/h')

export function Switch({ on, label, onChange, disabled }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
    className={'rc-switch' + (on ? ' is-on' : '')} onClick={() => onChange(!on)}><i/></button>
}
