import { randomUUID } from 'node:crypto'
import { crashReports, profileFree } from './store.mjs'
import { locked } from './metrics.mjs'

const BACKOFF = [2000, 5000, 12000, 30000]
const WINDOW = 300000
export const fresh = (at, now, limit = 12000) => Number.isFinite(at) && now >= at && now - at <= limit

export function supervisor(db, locations, io) {
  let missingSince, watching, healthySince
  const current = () => db.read('host-state.json')
  const breaker = () => db.read('circuit-breaker.json', { open: false, attempts: [] })
  const save = job => db.put('supervisor.json', job)
  function fenced(host) {
    const next = current()
    return next?.instanceId === host.instanceId && next.generation === host.generation && next.enabled === true
  }
  async function check(host, role, terminate = false) {
    if (!fenced(host)) throw new Error('Host ownership changed')
    if (host.execPath !== io.execPath) throw new Error('Desktop executable mismatch')
    const pid = host[role + 'Pid'], birth = host[role + 'Birth']
    if (!birth || !Number.isSafeInteger(pid) || host.shellPid === host.hostPid) throw new Error('Incomplete process binding')
    if (!io.alive(pid)) return false
    const process = await io.identity(pid, birth, terminate, false, host)
    if (process && !process.matches) throw new Error('PID identity mismatch: ' + role)
    return Boolean(process)
  }
  function queue(job, host) {
    return locked(db, 'controls', () => {
      if (!fenced(host)) return false
      const old = db.read('recovery-pending.json')
      if (old?.instanceId === host.instanceId && old.reason === job.reason) job.id = old.id
      if (old?.id === job.id) return true
      if (old) db.move('recovery-pending.json', 'work-' + old.id + '.json')
      db.put('recovery-pending.json', {
        id: job.id, instanceId: host.instanceId, reason: job.reason,
        crashLogs: job.logs, triggeredAt: job.triggeredAt, activeSessions: host.activeSessions, armedGoals: host.armedGoals
      })
      return true
    })
  }
  async function tick() {
    const host = current()
    if (!host) return
    const now = io.now()
    const handoff = watching !== host.generation
    if (handoff) { watching = host.generation; missingSince = healthySince = undefined }
    let job = db.read('supervisor.json')
    const known = job?.consumed || []
    const reports = crashReports(locations.reports, host.hostStartedAt, known)
    const shell = io.alive(host.shellPid), child = io.alive(host.hostPid)
    if (!host.enabled) return 'exit'
    const limits = breaker()
    if (job?.generation !== host.generation) job = null
    const request = db.read('restart-request.json')
    if (!job && request?.generation === host.generation && request.instanceId === host.instanceId &&
        request.notBefore <= now && request.expiresAt >= now && shell && child && !reports.length && !host.gracefulShutdown &&
        fresh(host.heartbeatAt, now) && fenced(host)) {
      job = { id: request.id, generation: host.generation, instanceId: host.instanceId, reason: 'planned-restart',
        logs: [], consumed: known, triggeredAt: now, phase: 'detected' }
      if (request.resumeActive && !await queue(job, host)) return 'handoff'
      save(job)
    }
    if (!job) {
      if (!reports.length && host.gracefulShutdown) {
        healthySince = missingSince = undefined
        return !shell && !child ? 'exit' : 'handoff'
      }
      let missing = !shell || !child
      if (!reports.length && !missing && !fresh(host.heartbeatAt, now)) {
        // A new process might already have reused one of the recorded PIDs.
        for (const role of ['shell', 'host']) {
          const info = await io.identity(host[role + 'Pid'], host[role + 'Birth'])
          if (!info?.matches) missing = true
        }
      }
      if (!reports.length && !missing) {
        missingSince = undefined
        if (!fresh(host.heartbeatAt, now)) healthySince = undefined
        else healthySince ??= now
        if (now - healthySince >= 180000 && (limits.open || limits.attempts.length)) {
          await locked(db, 'controls', () => {
            const latest = breaker()
            if (!fenced(host) || (!latest.open && !latest.attempts.length)) return
            db.put('circuit-breaker.json', { open: false, attempts: [], clearedAt: now })
            db.log('stable-reset', {}, now)
          })
        }
        return 'healthy'
      }
      healthySince = undefined
      missingSince ??= now
      if (!reports.length && now - missingSince < 3000) return 'grace'
      if (!fenced(host)) return 'handoff'
      if (!reports.length && current()?.gracefulShutdown) return 'handoff'
      job = { id: randomUUID(), generation: host.generation, instanceId: host.instanceId,
        reason: reports.length ? 'crash-report' : !shell ? 'shell-exited' : 'host-exited',
        logs: reports.map(r => r.name), consumed: [...known, ...reports.map(r => r.name)].slice(-512),
        triggeredAt: reports.at(0)?.time ?? missingSince, phase: 'detected' }
      if (!await queue(job, host)) return 'handoff'
      save(job)
      db.log('crash-detected', { id: job.id, reason: job.reason, logs: job.logs, triggeredAt: job.triggeredAt }, now)
    }
    const planned = job.reason === 'planned-restart'
    if (['launched', 'failed'].includes(job.phase) || (!planned && (!host.autoRestart || limits.open))) {
      // Only a stable, newly attached Host resets an open breaker.
      return !planned && limits.open ? 'circuit-open' : 'standby'
    }
    if (!fenced(host)) return 'handoff'
    if (job.phase === 'detected') {
      // Verify BOTH bindings before even requesting cooperative shutdown.
      await check(host, 'shell')
      if (await check(host, 'host')) {
        db.put('host-stop.json', { instanceId: host.instanceId, generation: host.generation, incident: job.id })
        await io.wait(1500)
      }
      if (!fenced(host)) return 'handoff'
      await check(host, 'shell', true)
      await check(host, 'host', true)
      job.phase = 'waiting'
      const failures = breaker().attempts.filter(at => now - at < WINDOW).length
      job.notBefore = io.now() + (planned ? 0 : BACKOFF[Math.min(failures, BACKOFF.length - 1)])
      save(job)
    }
    if (io.now() < job.notBefore || await check(host, 'shell') || await check(host, 'host')) return 'waiting'
    if (!profileFree(locations.lock, io.alive) || !fenced(host)) return 'waiting'
    // Stopping the modal shell may itself produce another report.
    job.consumed = [...job.consumed, ...crashReports(locations.reports, host.hostStartedAt, job.consumed).map(r => r.name)].slice(-512)
    const at = io.now()
    let attempts = []
    const reserved = await locked(db, 'controls', () => {
      if (!profileFree(locations.lock, io.alive) || !fenced(host)) return false
      if (!planned) {
        const latest = breaker()
        if (latest.open || !current().autoRestart) return false
        attempts = latest.attempts.filter(t => at - t < WINDOW)
        attempts.push(at)
        const open = attempts.length >= host.maxRestartsInWindow
        db.put('circuit-breaker.json', { open, attempts, ...(open && { openedAt: at }) })
        if (open) db.log('circuit-open', { id: job.id, attempts: attempts.length }, at)
      }
      // An ambiguous launch is never replayed against this Desktop instance.
      job.phase = 'launched'
      save(job)
      return true
    })
    if (!reserved) return 'waiting'
    try { await io.launch('shell') }
    catch (err) {
      if (planned) {
        job.phase = 'failed'
        save(job)
        db.log('planned-restart-failed', { id: job.id, error: err.message }, io.now())
      } else if (!err.uncertain) {
        job.phase = 'waiting'
        job.notBefore = at + BACKOFF[Math.min(attempts.length, BACKOFF.length - 1)]
        save(job)
      }
      throw err
    }
    db.log(planned ? 'planned-restart-launched' : 'shell-launched', { id: job.id, reason: job.reason, attempt: attempts.length }, io.now())
    return 'launched'
  }
  return tick
}
