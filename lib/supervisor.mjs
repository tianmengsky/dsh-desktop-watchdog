import { randomUUID } from 'node:crypto'
import { crashReports, profileFree, readCrashReport } from './store.mjs'
import { locked } from './metrics.mjs'

const BACKOFF = [2000, 5000, 12000, 30000]
const WINDOW = 300000
export const HANDOFF_TIMEOUT = 90000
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
  async function stopReportedShells(job, host, reports) {
    if (host.execPath !== io.execPath) throw new Error('Desktop executable mismatch')
    const retryPids = job.retryPids ??= []
    const candidates = new Map()
    const unread = []
    for (const report of [...(job.unreadReports ?? []), ...reports]) {
      const { shellPid } = readCrashReport(locations.reports, report.name)
      if (!shellPid) unread.push(report)
      if (shellPid && !candidates.has(shellPid)) candidates.set(shellPid, report.time)
    }
    job.unreadReports = unread.slice(-32)
    for (const [pid, reportTime] of candidates) {
      if ([io.selfPid, host.shellPid, host.hostPid].includes(pid) || retryPids.some(p => p.pid === pid) || !io.alive(pid)) continue
      if (!fenced(host)) return false
      const seen = await io.identity(pid, null, false, false)
      if (seen?.matches !== true || typeof seen.birth !== 'string' || !seen.birth ||
          seen.birth === host.shellBirth || seen.birth === host.hostBirth) continue
      if (/^\d+$/.test(seen.birth) && /^\d+$/.test(host.shellBirth)) {
        const birth = BigInt(seen.birth)
        // A PID can also be recycled between the report and our first probe.
        if (birth <= BigInt(host.shellBirth) || birth / 10000n - 11644473600000n > BigInt(reportTime)) continue
      }
      if (!fenced(host)) return false
      retryPids.push({ pid, birth: seen.birth })
      await io.identity(pid, seen.birth, true, false, host)
    }
    return fenced(host)
  }
  async function checkHandoff(job, host, now, launchedAt, postReports) {
    const names = postReports.map(report => report.name)
    if (!fenced(host)) return 'handoff'
    const timedOut = !names.length && now - launchedAt >= HANDOFF_TIMEOUT &&
      profileFree(locations.lock, io.alive) && !await check(host, 'shell') && !await check(host, 'host')
    if (!fenced(host)) return 'handoff'
    const latest = breaker()
    const planned = job.reason === 'planned-restart'
    const standby = !planned && host.autoRestart && latest.open ? 'circuit-open' : 'standby'
    if (!names.length && !timedOut) return standby
    const reason = names.length ? 'startup-crash' : 'handoff-timeout'
    if (!host.autoRestart || latest.open) {
      if (planned) {
        job.consumed = [...job.consumed, ...names].slice(-512)
        job.phase = 'failed'
        save(job)
        db.log('planned-restart-failed', { id: job.id, logs: names, reason }, now)
      }
      return standby
    }
    if (!await stopReportedShells(job, host, postReports)) return 'handoff'
    const retrying = job.phase === 'waiting'
    return locked(db, 'controls', () => {
      if (!fenced(host)) return 'handoff'
      if (timedOut && !profileFree(locations.lock, io.alive)) return 'standby'
      if (planned) job.reason = names.length ? 'crash-report' : 'host-exited'
      job.logs = [...job.logs, ...names].slice(-32)
      job.consumed = [...job.consumed, ...names].slice(-512)
      const pending = db.read('recovery-pending.json')
      if (pending?.id === job.id && names.length) {
        pending.crashLogs = [...new Set([...pending.crashLogs, ...names])].slice(-32)
        db.put('recovery-pending.json', pending)
      }
      if (retrying) { save(job); return 'waiting' }
      const at = io.now()
      const failures = breaker().attempts.filter(time => at - time < WINDOW).length
      job.phase = 'waiting'
      job.launchedAt = launchedAt
      job.notBefore = at + BACKOFF[Math.min(failures, BACKOFF.length - 1)]
      save(job)
      db.log('launch-retry', { id: job.id, reason, ...(names.length && { logs: names }),
        ...(job.retryPids.length && { shellPids: job.retryPids.map(p => p.pid) }), attempt: failures }, at)
      return 'waiting'
    })
  }
  async function tick() {
    const host = current()
    if (!host) return
    if (!host.enabled) return 'exit'
    const now = io.now()
    const handoff = watching !== host.generation
    if (handoff) { watching = host.generation; missingSince = healthySince = undefined }
    let job = db.read('supervisor.json')
    const known = job?.consumed || []
    if (job?.generation !== host.generation) job = null
    const launchedAt = job?.launchedAt ?? job?.notBefore ?? job?.triggeredAt ?? 0
    if (job?.phase === 'launched' || job?.retryPids) {
      const postReports = crashReports(locations.reports, launchedAt, known).filter(r => r.time >= launchedAt)
      if (job.phase === 'launched' || postReports.length) return checkHandoff(job, host, now, launchedAt, postReports)
    }
    const reports = job ? [] : crashReports(locations.reports, host.hostStartedAt, known)
    const shell = io.alive(host.shellPid), child = io.alive(host.hostPid)
    const limits = breaker()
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
    if (job.phase === 'failed' || (!planned && (!host.autoRestart || limits.open))) {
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
    // The directory entry can appear before the writer finishes the report header.
    if (job.unreadReports?.length) {
      const unread = job.unreadReports.length
      if (!await stopReportedShells(job, host, [])) return 'handoff'
      if (job.unreadReports.length < unread) save(job)
    }
    if (io.now() < job.notBefore || await check(host, 'shell') || await check(host, 'host')) return 'waiting'
    for (const { pid, birth } of job.retryPids ?? []) {
      if (io.alive(pid) && (await io.identity(pid, birth, false, false, host))?.matches) return 'waiting'
    }
    if (!profileFree(locations.lock, io.alive) || !fenced(host)) return 'waiting'
    let at
    let attempts = []
    const reserved = await locked(db, 'controls', () => {
      if (!profileFree(locations.lock, io.alive) || !fenced(host)) return false
      // Initial teardown can generate reports. After a startup failure, a late
      // report belongs to that attempt and must reach the identity checks first.
      const extra = crashReports(locations.reports, host.hostStartedAt, job.consumed)
      if (job.retryPids && extra.some(r => r.time >= launchedAt)) return false
      job.consumed = [...job.consumed, ...extra.map(r => r.name)].slice(-512)
      at = io.now()
      if (!planned) {
        const latest = breaker()
        if (latest.open || !current().autoRestart) return false
        attempts = latest.attempts.filter(t => at - t < WINDOW)
        attempts.push(at)
        const open = attempts.length >= host.maxRestartsInWindow
        db.put('circuit-breaker.json', { open, attempts, ...(open && { openedAt: at }) })
        if (open) db.log('circuit-open', { id: job.id, attempts: attempts.length }, at)
      }
      job.phase = 'launched'
      job.launchedAt = at
      job.launchAttempts = (job.launchAttempts ?? 0) + 1
      delete job.retryPids
      delete job.unreadReports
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
