import { randomUUID } from 'node:crypto'
import { fresh } from './supervisor.mjs'
import { locked } from './metrics.mjs'

export class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

const fields = {
  enabled: value => typeof value === 'boolean',
  autoRestart: value => typeof value === 'boolean',
  autoResumeInterruptedTurns: value => typeof value === 'boolean',
  autoResumeGoals: value => typeof value === 'boolean',
  maxRestartsInWindow: value => Number.isInteger(value) && value >= 1 && value <= 20,
  excludeCwdPatterns: value => Array.isArray(value) && value.every(item => typeof item === 'string'),
  continuePrompt: value => typeof value === 'string'
}

export function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function operations(ctx, db, config, alive, now, respawnGuardian) {
  const entry = () => ctx.fiber?.entry
  const editor = () => ctx.get?.('configEditor')
  return {
    config: () => ({ ...config, writable: typeof editor()?.edit === 'function' && Boolean(entry()) }),
    async save(patch) {
      if (!record(patch) || !Object.keys(patch).length) throw new RequestError(400, 'Configuration patch must be a non-empty object')
      for (const [key, value] of Object.entries(patch)) {
        if (!Object.hasOwn(fields, key) || !fields[key](value)) throw new RequestError(400, 'Invalid configuration field: ' + key)
      }
      const service = editor(), target = entry()
      if (!target || typeof service?.edit !== 'function') throw new RequestError(409, 'Configuration cannot be saved in this profile')
      try {
        await service.edit(target, current => ({ ...current, ...patch }))
      } catch (error) {
        throw new RequestError(409, error instanceof Error ? error.message : String(error))
      }
      return { ok: true, config: { ...config, ...patch, writable: true } }
    },
    resetBreakers() {
      return locked(db, 'controls', () => {
        const ledger = db.read('session-recovery.json', { sessions: {}, archived: [] })
        let cleared = 0
        for (const attempt of Object.values(ledger.sessions)) {
          if (!attempt.quarantined) continue
          attempt.quarantined = false
          attempt.quarantineCleared = true
          cleared++
        }
        db.put('session-recovery.json', ledger)
        db.put('circuit-breaker.json', { open: false, attempts: [], clearedAt: now() })
        db.log('breakers-reset', { cleared }, now())
        return { ok: true, cleared }
      })
    },
    async respawnGuardian() {
      if (!config.enabled) throw new RequestError(409, 'Desktop watchdog is paused')
      const result = await respawnGuardian()
      if (result.status === 'inactive') throw new RequestError(409, 'Desktop watchdog is unloading')
      return { ok: true, ...result }
    },
    cleanRestart(resumeActive) {
      return locked(db, 'controls', () => {
        const host = db.read('host-state.json'), guardian = db.read('guardian.json')
        const at = now()
        if (!config.enabled || !host?.enabled || host.gracefulShutdown || !fresh(host.heartbeatAt, at) ||
            !alive(host.hostPid) || !alive(host.shellPid)) throw new RequestError(409, 'Desktop Host is unavailable')
        if (!guardian || !alive(guardian.pid) || !fresh(guardian.heartbeatAt, at)) throw new RequestError(409, 'Guardian is unavailable')
        if (guardian.restartProtocol !== 1) throw new RequestError(409, 'Guardian must be upgraded by quitting and reopening Desktop')
        const existing = db.read('restart-request.json')
        const job = db.read('supervisor.json')
        if (job?.generation === host.generation || (existing?.generation === host.generation && existing.expiresAt >= at)) {
          throw new RequestError(409, 'A restart or recovery is already in progress')
        }
        const id = randomUUID()
        db.put('restart-request.json', { id, generation: host.generation, instanceId: host.instanceId,
          resumeActive, notBefore: at + 750, expiresAt: at + 20000 })
        return { ok: true, id }
      })
    }
  }
}

export function registerTool(ctx, defineTool, status, controls) {
  return ctx.tools.register(defineTool({
    name: 'desktop_watchdog',
    description: 'Read Desktop watchdog health or clear its global circuit breaker and all session quarantines.',
    parameters: { action: { type: 'string', enum: ['status', 'reset-breakers'], required: true } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }]
    },
    execute({ action }) {
      if (action === 'status') return status()
      if (action === 'reset-breakers') return controls.resetBreakers()
      throw new RequestError(400, 'Unknown watchdog tool action')
    }
  }))
}
