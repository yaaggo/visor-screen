// Sinalizacao do controle remoto: canal Realtime privado `remote:<uid>` (RLS: so a propria conta liberada).
//   presenca: o PC publica { role:'host', hostId, name, screens, busy, by (aparelho em sessao), at }; quem controla so le
//   broadcast 'rc' { from, to, type, hostId, sid, ... }; to = instancia do app ou '*' (o hostId filtra)
import { acquireTopic, wakeRealtime } from '../topics.js'
import { endpointId, presencePublisher } from '../presence.js'

export function remoteBus(uid) {
  const handlers = new Set(), syncs = new Set(), statuses = new Set()
  let meta = null, publisher = null, status = null
  const topic = acquireTopic('remote:' + uid, {
    events: ['rc'],
    onStatus: (next) => {
      status = next
      if (next === 'SUBSCRIBED') publisher?.reset()
      for (const fn of [...statuses]) fn(next)
    },
    onSync: (state) => { for (const fn of [...syncs]) fn(state) },
    onBroadcast: (p) => {
      if (p && (p.to === endpointId || p.to === '*') && p.from !== endpointId) for (const fn of [...handlers]) fn(p)
    },
  })
  const joined = () => topic.status === 'SUBSCRIBED'
  return {
    handlers, syncs, statuses,
    get status() { return status },
    send: (to, type, data = {}) => topic.channel?.send({ type: 'broadcast', event: 'rc', payload: { from: endpointId, to, type, ...data } }),
    // Conectar e desconectar em sequencia mudava a presenca rapido demais e o Supabase fechava o canal (5 em 30 s).
    track(next) {
      meta = next
      publisher ??= presencePublisher(() => (joined() && meta ? topic.channel.track(meta) : undefined), {
        snapshot: () => JSON.stringify(meta),
        present: () => (joined() ? endpointId in topic.channel.presenceState() : null),
      })
      publisher.refresh()
    },
    untrack() {
      meta = null
      publisher?.close()
      publisher = null
      if (joined()) topic.channel.untrack()
    },
    state: () => (joined() ? topic.channel.presenceState() : {}),
    wake: () => wakeRealtime(),
    release() { publisher?.close(); topic.release() },
  }
}

// PCs no canal, um por hostId: depois de uma queda a presenca antiga pode durar alguns segundos ao lado da nova.
export function hostsIn(state) {
  const hosts = new Map()
  for (const [key, metas] of Object.entries(state)) {
    const m = metas[metas.length - 1]
    if (m?.role !== 'host') continue
    const known = hosts.get(m.hostId)
    if (!known || (m.at ?? 0) >= (known.at ?? 0)) hosts.set(m.hostId, { key, ...m })
  }
  return [...hosts.values()]
}

// Dois canais ligados em memoria (#/remoto-teste e tests/browser): mesma interface do remoteBus.
export function createLocalBuses({ delay = 15 } = {}) {
  const make = (self) => ({
    self, status: 'SUBSCRIBED', handlers: new Set(), syncs: new Set(), statuses: new Set(), presence: null, peer: null, down: false,
    send(to, type, data = {}) {
      const payload = { from: self, to, type, ...JSON.parse(JSON.stringify(data)) }
      if (this.down) return
      setTimeout(() => { if (to === this.peer.self || to === '*') for (const h of [...this.peer.handlers]) h(payload) }, delay)
    },
    track(meta) { this.presence = meta; setTimeout(() => this.peer.sync(), delay) },
    untrack() { this.presence = null; setTimeout(() => this.peer.sync(), delay) },
    state() { return this.peer.presence ? { [this.peer.self]: [this.peer.presence] } : {} },
    sync() { const st = this.state(); for (const s of this.syncs) s(st) },
    wake() {},
    release() {},
  })
  const a = make('host-lab'), b = make('ctl-lab')
  a.peer = b; b.peer = a
  return { host: a, client: b }
}
