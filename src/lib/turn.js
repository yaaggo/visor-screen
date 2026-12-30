// Servidores ICE para todas as conexoes (sala, voz e controle remoto). O login vai junto: /api/turn so entrega o
// retransmissor a quem esta logado.
import { API_BASE } from './env.js'
import { createIceLoader } from './ice.js'
import { supabase } from './supabase.js'

export const loadIce = createIceLoader(`${API_BASE}/api/turn`, async () => (await supabase.auth.getSession()).data.session?.access_token)
