import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { singleInstance } from './windows.mjs'

const logs = ['watchdog.log', 'recovery-history.jsonl']
const timelineCache = new WeakMap()
export async function locked(db, name, operation) {
  // Kernel releases the lock even if one of the writers exits during rename.
  for (let retry = 0; retry < 40; retry++) {
    const release = await singleInstance(path.join(db.dir, name))
    if (release) {
      try { return await operation() } finally { await release() }
    }
    await wait(25)
  }
  throw new Error('Watchdog state is busy')
}

export function deriveStats(db) {
  const stats = {
    guardianInitialLaunches: 0, guardianRescuedHost: 0, byCrashReport: 0, byMissingProcess: 0,
    hostRescuedGuardian: 0, resumedTurns: 0, resumedGoals: 0, quarantinedSessions: 0, circuitBreaks: 0, prunedCookies: 0,
    lastHostCrashAt: null, lastGuardianRespawnAt: null, lastResumedAt: null, lastProtectionAt: null
  }
  const incidents = new Map(), launched = new Map(), outcomes = new Set(), quarantines = new Set(), circuits = new Set()
  const mark = (key, at) => { if (Number.isFinite(at)) stats[key] = Math.max(stats[key] ?? at, at) }
  const incident = (id, info) => {
    if (!id) return
    const prior = incidents.get(id)
    incidents.set(id, { reason: info.reason ?? prior?.reason, at: info.at ?? prior?.at })
  }
  const resume = (id, outcome, at) => {
    const field = outcome.outcome === 'followup' ? 'resumedTurns' : outcome.outcome === 'goal-resumed' ? 'resumedGoals' : null
    if (field === null) return
    const key = JSON.stringify([id, outcome.sessionId, field])
    if (outcomes.has(key)) return
    outcomes.add(key)
    stats[field]++
    mark('lastResumedAt', at)
  }
  for (const row of db.journal('watchdog.log')) {
    switch (row.event) {
      case 'crash-detected':
        mark('lastHostCrashAt', row.triggeredAt ?? row.at)
        incident(row.id, { reason: row.reason, at: row.triggeredAt ?? row.at })
        break
      case 'shell-launched':
        if (row.reason !== 'planned-restart') launched.set(row.id ?? row.at, row.reason)
        break
      case 'guardian-initial-launch': stats.guardianInitialLaunches++; break
      case 'guardian-respawned':
        stats.hostRescuedGuardian++
        mark('lastGuardianRespawnAt', row.at)
        break
      case 'session-resumed':
        if (row.reason !== 'planned-restart') resume(row.incident, row, row.at)
        break
      case 'session-quarantined':
        quarantines.add(JSON.stringify([row.incident ?? row.at, row.sessionId]))
        mark('lastProtectionAt', row.at)
        break
      case 'circuit-open':
        circuits.add(JSON.stringify([row.id, row.at]))
        mark('lastProtectionAt', row.at)
        break
      case 'cookies-pruned':
        if (Number.isSafeInteger(row.count) && row.count > 0) stats.prunedCookies += row.count
        mark('lastProtectionAt', row.at)
        break
    }
  }
  for (const row of db.journal('recovery-history.jsonl')) {
    if (row.reason === 'planned-restart') continue
    incident(row.id, { reason: row.reason, at: row.triggeredAt })
    mark('lastHostCrashAt', row.triggeredAt)
    for (const outcome of row.outcomes ?? []) resume(row.id, outcome, row.finishedAt)
  }
  for (const [id, source] of launched) {
    stats.guardianRescuedHost++
    if ((source ?? incidents.get(id)?.reason) === 'crash-report') stats.byCrashReport++
    else stats.byMissingProcess++
  }
  stats.quarantinedSessions = quarantines.size
  stats.circuitBreaks = circuits.size
  return stats
}

export async function refreshStats(db) {
  const stamp = () => logs.map(name => db.journalStamp(name)).join('|')
  const existing = db.read('stats.json')
  if (existing?._sources === stamp()) return existing
  return locked(db, 'stats', () => {
    const sources = stamp()
    const prior = db.read('stats.json')
    if (prior?._sources === sources) return prior
    const next = { ...deriveStats(db), _sources: sources }
    db.put('stats.json', next)
    return next
  })
}

export function timeline(db) {
  const stamp = logs.map(name => db.journalStamp(name)).join('|')
  const cached = timelineCache.get(db)
  if (cached?.stamp === stamp) return cached.events
  const history = db.recent('recovery-history.jsonl', 20)
  const archived = new Map(history.map(row => [row.id, row.outcomes]))
  const events = db.recent('watchdog.log', 20, row => [
    'crash-detected', 'shell-launched', 'guardian-respawned', 'circuit-open', 'stable-reset',
    'session-quarantined', 'breakers-reset', 'planned-restart-launched', 'planned-restart-failed',
    'guardian-error', 'host-error', 'session-recovery-error', 'launch-retry', 'guardian-upgraded'
  ].includes(row.event) || (row.event === 'session-resumed' &&
    !archived.get(row.incident)?.some(outcome => outcome.sessionId === row.sessionId && outcome.outcome === row.outcome)))
  const merged = [...events, ...history.map(row => ({ ...row, event: 'recovery', at: row.finishedAt ?? row.triggeredAt }))]
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 20)
  timelineCache.set(db, { stamp, events: merged })
  return merged
}
