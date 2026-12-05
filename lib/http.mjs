import { createHash } from 'node:crypto'
import { fresh } from './supervisor.mjs'
import { refreshStats, timeline } from './metrics.mjs'
import { operations, record, RequestError } from './operations.mjs'

export function cookieName(authority) {
  return 'dsh-auth-' + createHash('sha256').update(authority).digest('base64url')
}

export function pruneCookies(req, res, web, committed) {
  const origin = new URL(web.getOrigin())
  if (origin.hostname !== '127.0.0.1' || req.headers.host !== origin.host || req.socket.localPort !== web.port) return
  const current = cookieName(origin.protocol === 'https:' ? origin.origin : origin.host)
  const names = new Map()
  for (const part of (req.headers.cookie || '').split(';')) {
    const equals = part.indexOf('=')
    if (equals < 0) continue
    const name = part.slice(0, equals).trim()
    if (/^dsh-auth-[A-Za-z0-9_-]{43}$/.test(name) && !names.has(name)) names.set(name, part.slice(equals + 1).trim())
  }
  if (names.size <= 3 || !names.has(current)) return
  const session = names.get(current)
  names.delete(current)
  // Limit outgoing header size too. The next request clears the next batch.
  const stale = [...names].slice(0, 12)
  const expires = stale.map(([name]) => name + '=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax')
  const original = res.writeHead
  res.writeHead = function (...args) {
    res.writeHead = original
    // Node gives explicit writeHead headers precedence over setHeader.
    const index = typeof args[1] === 'string' ? 2 : 1
    const headers = args[index]
    if (Array.isArray(headers)) {
      if (headers.some((value, i) => i % 2 === 0 && String(value).toLowerCase() === 'set-cookie')) {
        args[index] = [...headers, ...expires.flatMap(value => ['Set-Cookie', value])]
      } else res.appendHeader('Set-Cookie', expires)
    } else {
      const key = Object.keys(headers || {}).find(k => k.toLowerCase() === 'set-cookie')
      if (key) args[index] = { ...headers, [key]: [headers[key]].flat().concat(expires) }
      else res.appendHeader('Set-Cookie', expires)
    }
    const result = original.apply(this, args)
    if (committed) res.once('finish', () => committed(stale, session))
    return result
  }
}

export async function status(db, alive, now, config = {}) {
  const host = db.read('host-state.json'), guardian = db.read('guardian.json')
  const circuit = db.read('circuit-breaker.json', { open: false, attempts: [] })
  const supervisor = db.read('supervisor.json')
  const live = guardian ? { ...guardian, alive: alive(guardian.pid), fresh: fresh(guardian.heartbeatAt, now) } : null
  const history = db.recent('recovery-history.jsonl', 20)
  const quarantined = Object.entries(db.read('session-recovery.json')?.sessions || {}).filter(([,v]) => v.quarantined).map(([id]) => id)
  const { _sources, ...stats } = await refreshStats(db)
  const uptime = start => Number.isFinite(start) ? Math.max(0, now - start) : 0
  let state = 'watching'
  if (config.enabled === false || host?.enabled === false) state = 'paused'
  else if (circuit.open) state = 'circuit-open'
  else if (!live?.alive || !live.fresh) state = 'guardian-unavailable'
  else if (supervisor && supervisor.generation === host?.generation) state = host.autoRestart ? supervisor.phase : 'restart-disabled'
  else if (host?.gracefulShutdown) state = 'handoff'
  const plan = db.read('restart-request.json')
  return {
    state, instanceId: host?.instanceId, webPort: host?.webPort, gracefulShutdown: host?.gracefulShutdown,
    guardian: live, host, uptimeMs: uptime(host?.hostStartedAt), guardianUptimeMs: live?.alive ? uptime(live.startedAt) : 0,
    circuit, circuitBreaker: circuit, supervisor, pending: db.read('recovery-pending.json')?.id ?? null,
    history, recentRecoveries: history, recentEvents: timeline(db), quarantined, quarantinedSessions: quarantined,
    restartPending: Boolean(plan && host && plan.generation === host.generation &&
      (supervisor?.id === plan.id ? ['detected', 'waiting', 'launched'].includes(supervisor.phase) : plan.expiresAt >= now)),
    stats, config
  }
}

async function jsonBody(req) {
  const limit = 32768
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Expected application/json')
  }
  if (Number(req.headers['content-length']) > limit) { req.resume(); throw new RequestError(413, 'Request body is too large') }
  const chunks = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > limit) { req.resume(); throw new RequestError(413, 'Request body is too large') }
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new RequestError(400, 'Invalid JSON body') }
}

export function registerHttp(ctx, db, alive, config = {}, respawnGuardian, now = Date.now) {
  const web = ctx.webServer
  const controls = operations(ctx, db, config, alive, now, respawnGuardian)
  const getStatus = () => status(db, alive, now(), controls.config())
  const warn = err => ctx.logger?.warn('desktop-watchdog: ' + err.message)
  const counted = new Set()
  const listener = (req, res) => {
    if (config.enabled === false) return
    try {
      pruneCookies(req, res, web, (stale, session) => {
        try {
          if (ctx.connection.requestRejection(req)) return
          const unique = stale.map(entry => createHash('sha256').update(JSON.stringify([session, ...entry])).digest('base64url'))
            .filter(key => !counted.has(key))
          if (!unique.length) return
          db.log('cookies-pruned', { count: unique.length }, now())
          for (const key of unique) {
            if (counted.size >= 4096) counted.delete(counted.values().next().value)
            counted.add(key)
          }
        } catch (err) { warn(err) }
      })
    } catch (err) { warn(err) }
  }
  async function action(req) {
    const body = await jsonBody(req)
    if (!record(body)) throw new RequestError(400, 'Expected an action object')
    if (body.action === 'reset-breakers') return controls.resetBreakers()
    if (body.action === 'respawn-guardian') return controls.respawnGuardian()
    if (body.action !== 'clean-restart') throw new RequestError(400, 'Unknown watchdog action')
    const connection = ctx.connection
    if (req.headers['x-dsh-watchdog-confirm'] !== 'clean-restart' || !connection.browserPeer ||
        connection.admit?.(req)?.peer !== connection.browserPeer) {
      throw new RequestError(403, 'Clean restart requires confirmation in the Desktop settings panel')
    }
    if (body.resumeActive !== undefined && typeof body.resumeActive !== 'boolean') throw new RequestError(400, 'Invalid resumeActive')
    return controls.cleanRestart(body.resumeActive === true)
  }
  const routes = []
  const add = (path, method, handle) => routes.push(web.register({
    kind: 'exact', path: '/desktop-watchdog/' + path,
    async handler(req, res) {
      const rejection = ctx.connection.requestRejection(req)
      res.setHeader('Cache-Control', 'no-store')
      if (rejection) { res.writeHead(rejection); res.end(); return }
      if (req.method !== method) { res.writeHead(405, { Allow: method }); res.end(); return }
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      try {
        const result = await handle(req)
        const code = result?.id && path === 'action' ? 202 : 200
        res.writeHead(code)
        res.end(JSON.stringify(result))
      } catch (err) {
        if (!(err instanceof RequestError)) warn(err)
        res.writeHead(err instanceof RequestError ? err.status : 500)
        res.end(JSON.stringify({ ok: false, error: err.message }))
      }
    }
  }))
  const dispose = () => { web.server.off('request', listener); for (const off of routes.reverse()) off() }
  try {
    add('status', 'GET', getStatus)
    add('config', 'POST', async req => controls.save(await jsonBody(req)))
    add('action', 'POST', action)
    if (config.enabled !== false) web.server.prependListener('request', listener)
  } catch (err) { dispose(); throw err }
  return Object.assign(dispose, { getStatus, controls })
}
