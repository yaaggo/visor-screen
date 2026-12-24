import { createRoot } from 'react-dom/client'
import RemotePage from '../../src/components/RemotePage.jsx'

// A lista de PCs de verdade, com a sinalizacao em memoria (remote.js importa isto pela URL do Vite).
export function mountRemotePage(bus) {
  const box = document.body.appendChild(document.createElement('div')), root = createRoot(box)
  root.render(<RemotePage profile={{ id: 'qa' }} bus={bus} onBack={() => {}}/>)
  return { box, unmount() { root.unmount(); box.remove() } }
}
