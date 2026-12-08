import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { snapshot, recover } from './sessions.mjs'
import { fresh } from './supervisor.mjs'
import { locked, refreshStats } from './metrics.mjs'
import manifest from '../package.json' with { type: 'json' }

// A dead guardian has no lock to clean up. A live but stalled guardian must
// match both the original process object and the guardian module command line.
export async function maintainGuardian(db, io, mounted, missingOnly = false, expectedVersion = null) {
  const g = db.read('guardian.json')
  let reason = g ? 'process-exited' : 'missing-record'
  if (g && io.alive(g.pid)) {
    if (expectedVersion && !missingOnly && typeof g.version === 'string' && g.version !== expectedVersion) {
      const restartPending = () => {
        const plan = db.read('restart-request.json')
        return plan && plan.expiresAt >= io.now() && plan.generation === db.read('host-state.json')?.generation
      }
      if (restartPending()) return { status: 'restart-pending' }
      const seen = await io.identity(g.pid, g.birth, false, true)
      if (!mounted()) return { status: 'inactive' }
      if (seen?.matches && g.birth) {
        // Serialize replacement with acceptance of a clean-restart request.
        return locked(db, 'controls', async () => {
          if (!mounted()) return { status: 'inactive' }
          const latest = db.read('guardian.json')
          if (latest?.pid !== g.pid || latest.birth !== g.birth) return { status: 'lease-changed' }
          if (restartPending()) return { status: 'restart-pending' }
          const stopped = await io.identity(g.pid, g.birth, true, true)
          if (stopped && !stopped.matches) return { status: 'lease-changed' }
          if (!mounted()) return { status: 'inactive' }
          const remaining = db.read('guardian.json')
          if (remaining) {
            if (remaining.pid !== g.pid || remaining.birth !== g.birth) return { status: 'lease-changed' }
            db.remove('guardian.json')
          }
          await io.launch('guardian')
          return { status: 'launched', reason: 'version-upgrade', from: g.version, to: expectedVersion }
        })
      }
    }
    if (fresh(g.heartbeatAt, io.now())) return { status: 'online' }
    const seen = await io.identity(g.pid, g.birth, false, true)
    if (!mounted()) return { status: 'inactive' }
    const latest = db.read('guardian.json')
    if (latest?.pid !== g.pid || latest.birth !== g.birth || latest.heartbeatAt !== g.heartbeatAt) return { status: 'lease-changed' }
    if (seen?.matches) {
      if (missingOnly) return { status: 'already-running' }
      reason = 'heartbeat-timeout'
      try { await io.identity(g.pid, g.birth, true, true, g) }
      catch (err) {
        if (/Guardian lease changed/i.test(err.message)) return { status: 'lease-changed' }
        throw err
      }
    }
  }
  if (!mounted()) return { status: 'inactive' }
  await io.launch('guardian')
  return { status: 'launched', reason }
}

export function monitorGuardian(db, io, instanceId, mounted, expectedVersion = null) {
  let task
  const mark = () => db.read('guardian-watch.json', {})
  return (missingOnly = false) => {
    if (task) return task
    task = (async () => {
      if (!mounted()) return { status: 'inactive' }
      const prior = mark()
      const established = prior.instanceId === instanceId
      const g = db.read('guardian.json')
      if (!(g && io.alive(g.pid) && fresh(g.heartbeatAt, io.now())) &&
          established && fresh(prior.launchedAt, io.now())) return { status: 'starting' }
      const result = await maintainGuardian(db, io, mounted, missingOnly, expectedVersion)
      if (result.status === 'launched') {
        const at = io.now()
        db.put('guardian-watch.json', { instanceId, launchedAt: at })
        if (result.reason === 'version-upgrade') db.log('guardian-upgraded', { from: result.from, to: result.to }, at)
        else db.log(established ? 'guardian-respawned' : 'guardian-initial-launch', { reason: result.reason }, at)
      } else if (result.status === 'online' && (!established || prior.launchedAt !== undefined) && mounted()) {
        db.put('guardian-watch.json', { instanceId })
      }
      return result
    })().finally(() => { task = undefined })
    return task
  }
}

export function startHost(ctx, config, db, projection, binding, io) {
  const generation = randomUUID()
  const state = { ...binding, generation, enabled: config.enabled, gracefulShutdown: false, heartbeatAt: io.now(),
    webPort: ctx.webServer.port, autoRestart: config.autoRestart, maxRestartsInWindow: config.maxRestartsInWindow,
    activeSessions: [], armedGoals: [], activeSessionCount: 0, armedGoalCount: 0 }
  let stopped = false, stopRequested = false, shutdownMessage = false, orphan = false
  let recoveryTask, recoveryTimer, scheduled, maintenanceTask
  const mounted = () => !stopped && db.read('host-state.json')?.generation === generation
  const maintain = monitorGuardian(db, io, binding.instanceId, () => mounted() && state.enabled && !state.gracefulShutdown && !orphan, manifest.version)
  const report = err => {
    try { db.log('host-error', { error: err.message }) }
    catch { ctx.logger?.warn('desktop-watchdog: ' + err.message) }
  }
  const write = () => db.put('host-state.json', state)
  const refresh = () => {
    if (!mounted() || state.gracefulShutdown || orphan) return
    if (config.enabled) Object.assign(state, snapshot(ctx, projection, config, true))
    Object.assign(state, { heartbeatAt: io.now(), webPort: ctx.webServer.port })
    write()
  }
  const closing = () => {
    if (!mounted() || state.gracefulShutdown || orphan) return
    state.gracefulShutdown = true
    state.heartbeatAt = io.now()
    write()
  }
  const onShutdown = value => {
    if (value?.type !== 'shutdown') return
    shutdownMessage = true
    try { closing() } catch (err) { report(err) }
  }
  const onDisconnect = () => {
    if (shutdownMessage) return
    // Desktop calls stop() even on unexpected loss of the parent IPC channel.
    // Its subsequent Cordis dispose and zero exit must not turn a crash into a user quit.
    orphan = true
    try {
      if (mounted()) { state.gracefulShutdown = false; write() }
    } catch (err) { report(err) }
  }
  const onExit = code => { if (code === 0) { try { closing() } catch (err) { report(err) } } }
  const heartbeat = () => {
    try { refresh() } catch (err) { report(err) }
    maintenanceTask ??= (async () => {
      if (!mounted() || state.gracefulShutdown) return
      if (state.enabled) await maintain()
      await refreshStats(db)
    })().catch(report).finally(() => { maintenanceTask = undefined })
  }
  const checkStop = () => {
    try {
      const request = db.read('host-stop.json')
      if (stopRequested || !mounted() || request?.generation !== generation || request.instanceId !== state.instanceId) return
      stopRequested = true
      // runProfile installs the SIGTERM handler in this process. Windows'
      // process.kill(SIGTERM) would instead call TerminateProcess.
      io.softStop()
    } catch (err) { report(err) }
  }
  const soon = () => {
    if (scheduled || stopped) return
    scheduled = setImmediate(() => {
      scheduled = undefined
      try { refresh() } catch (err) { report(err) }
    })
  }
  write()
  io.proc.prependListener('message', onShutdown)
  io.proc.prependListener('disconnect', onDisconnect)
  io.proc.on('exit', onExit)
  fs.watchFile(db.file('host-stop.json'), { interval: 200, persistent: false }, checkStop)
  const interval = setInterval(heartbeat, 3000)
  heartbeat()
  const canResume = () => mounted() && config.enabled && !orphan && !state.gracefulShutdown && !stopRequested
  const restore = () => {
    if (stopped) return
    recoveryTask = recover(db, ctx, projection, config, state.instanceId, io.now, canResume, io.message).catch(err => {
      report(err)
      if (!stopped) recoveryTimer = setTimeout(restore, 5000)
    })
  }
  recoveryTimer = setTimeout(restore, 4500)
  ctx.on('agent/status', soon)
  ctx.on('goal/changed', soon)
  ctx.on('session/event', (_session, event) => {
    if (['user/message', 'turn/start', 'turn/end'].includes(event.type)) soon()
  })
  const dispose = () => {
    try { closing() } catch (err) { report(err) }
    stopped = true
    clearTimeout(recoveryTimer)
    clearImmediate(scheduled)
    clearInterval(interval)
    io.proc.off('message', onShutdown)
    io.proc.off('disconnect', onDisconnect)
    io.proc.off('exit', onExit)
    fs.unwatchFile(db.file('host-stop.json'), checkStop)
    // An in-flight cold open checks mounted() before dispatch.
    return Promise.all([recoveryTask, maintenanceTask])
  }
  return Object.assign(dispose, { respawnGuardian: () => maintain(true) })
}
