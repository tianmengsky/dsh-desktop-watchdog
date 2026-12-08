import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { ServerResponse } from 'node:http'
import { store } from '../lib/store.mjs'
import { deriveStats, refreshStats } from '../lib/metrics.mjs'
import { monitorGuardian } from '../lib/host.mjs'
import { supervisor } from '../lib/supervisor.mjs'
import { cookieName, registerHttp } from '../lib/http.mjs'
import { registerTool } from '../lib/operations.mjs'
import { defaults, recover } from '../lib/sessions.mjs'

const epoch = Date.UTC(2026, 11, 5)
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-phase2-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return store(dir)
}

test('stats first run backfills both entire Phase 1 journals and does not double-count recovery records', async t => {
  const db = fixture(t)
  for (const [id, reason, at, outcome] of [
    ['first', 'crash-report', 1, 'followup'],
    ['second', 'host-exited', 7, 'goal-resumed'],
    ['manual', 'host-exited', 15, 'busy']
  ]) {
    db.log('crash-detected', { id, reason, triggeredAt: at }, at + 1)
    if (id !== 'manual') db.log('shell-launched', { id }, at + 3)
    const row = { id, reason, triggeredAt: at, finishedAt: at + 4, outcomes: [{ sessionId: 's', outcome }] }
    db.append('recovery-history.jsonl', row)
    db.append('recovery-history.jsonl', row)
  }
  db.log('session-resumed', { incident: 'first', sessionId: 's', outcome: 'followup' }, 5)
  db.log('session-quarantined', { incident: 'second', sessionId: 's' }, 10)
  db.log('session-quarantined', { incident: 'second', sessionId: 's' }, 11)
  db.log('circuit-open', { attempts: 5 }, 12)
  db.log('cookies-pruned', { count: 3 }, 14)
  for (let i = 0; i < 500; i++) db.append('watchdog.log', { event: 'other', data: 'x'.repeat(540) })
  fs.appendFileSync(db.file('watchdog.log'), '{"torn":')
  assert.equal(db.read('stats.json'), null)
  const [a, b] = await Promise.all([refreshStats(db), refreshStats(store(db.dir))])
  assert.deepEqual(a, b)
  const { _sources, ...stats } = db.read('stats.json')
  assert.deepEqual(stats, {
    guardianInitialLaunches: 0, guardianRescuedHost: 2, byCrashReport: 1, byMissingProcess: 1, hostRescuedGuardian: 0,
    resumedTurns: 1, resumedGoals: 1, quarantinedSessions: 1, circuitBreaks: 1, prunedCookies: 3,
    lastHostCrashAt: 15, lastGuardianRespawnAt: null, lastResumedAt: 11, lastProtectionAt: 14
  })
})

test('normal initial guardian launch, boot cooldown, online observation, and mid-run rescue persist through Host reload', async t => {
  const db = fixture(t)
  let now = epoch, launches = 0, running = false
  const io = { now: () => now, alive: () => running, launch: async () => { launches++ } }
  const monitor = monitorGuardian(db, io, 'boot', () => true)
  assert.equal((await monitor()).status, 'launched')
  assert.equal((await monitor()).status, 'starting')
  assert.equal(launches, 1)
  let stats = await refreshStats(db)
  assert.deepEqual([stats.guardianInitialLaunches, stats.hostRescuedGuardian], [1, 0])
  db.put('guardian.json', { pid: 44, heartbeatAt: now, birth: 'demo' })
  running = true
  assert.equal((await monitor()).status, 'online')
  running = false; now += 1000
  const reloaded = monitorGuardian(db, io, 'boot', () => true)
  const [first, second] = await Promise.all([reloaded(), reloaded(true)])
  assert.deepEqual(first, second)
  assert.equal(launches, 2)
  stats = await refreshStats(db)
  assert.deepEqual([stats.guardianInitialLaunches, stats.hostRescuedGuardian, stats.lastGuardianRespawnAt], [1, 1, now])
  assert.deepEqual(db.recent('watchdog.log').at(-1), { event: 'guardian-respawned', at: now, reason: 'process-exited' })
})

test('observing an inherited healthy guardian makes the next loss a rescue; failed launches do not count', async t => {
  const db = fixture(t)
  let alive = true
  db.put('guardian.json', { pid: 50, heartbeatAt: epoch })
  const monitor = monitorGuardian(db, { now: () => epoch, alive: () => alive,
    launch: async () => { throw new Error('injected failure') } }, 'boot', () => true)
  assert.equal((await monitor()).status, 'online')
  alive = false
  await assert.rejects(monitor(), /injected failure/)
  assert.equal(deriveStats(db).hostRescuedGuardian, 0)
  assert.equal(deriveStats(db).guardianInitialLaunches, 0)
})

test('hot upgrade accepts concurrent heartbeats, defers for a pending restart and logs only the version change', async t => {
  const db = fixture(t), calls = []
  const guardian = { pid: 50, birth: 'old', version: '0.2.0', heartbeatAt: epoch }
  db.put('host-state.json', { generation: 'current' })
  db.put('guardian.json', guardian)
  const monitor = monitorGuardian(db, {
    now: () => epoch, alive: () => true,
    identity: async (...args) => {
      calls.push(args)
      db.put('guardian.json', { ...guardian, heartbeatAt: epoch + 1 })
      return { matches: true }
    },
    launch: async mode => { assert.equal(db.read('guardian.json'), null); calls.push(mode) }
  }, 'boot', () => true, '0.2.1')
  assert.equal((await monitor(true)).status, 'online')
  db.put('restart-request.json', { generation: 'current', expiresAt: epoch })
  assert.equal((await monitor()).status, 'restart-pending')
  assert.deepEqual(calls, [])
  db.put('restart-request.json', { generation: 'old', expiresAt: epoch + 20000 })
  assert.deepEqual(await monitor(), { status: 'launched', reason: 'version-upgrade', from: '0.2.0', to: '0.2.1' })
  assert.deepEqual(calls, [[50, 'old', false, true], [50, 'old', true, true], 'guardian'])
  assert.deepEqual(db.recent('watchdog.log'), [{ event: 'guardian-upgraded', at: epoch, from: '0.2.0', to: '0.2.1' }])
  assert.deepEqual(db.read('guardian-watch.json'), { instanceId: 'boot', launchedAt: epoch })
  const stats = deriveStats(db)
  assert.deepEqual([stats.guardianInitialLaunches, stats.hostRescuedGuardian, stats.lastGuardianRespawnAt], [0, 0, null])
})

test('hot upgrade rejects a changed guardian binding before termination', async t => {
  const db = fixture(t)
  db.put('guardian.json', { pid: 50, birth: 'old', version: '0.2.0', heartbeatAt: epoch })
  const monitor = monitorGuardian(db, {
    now: () => epoch, alive: () => true,
    identity: async (_pid, _birth, terminate) => {
      assert.equal(terminate, false)
      db.put('guardian.json', { pid: 50, birth: 'replacement', version: '0.2.1', heartbeatAt: epoch })
      return { matches: true }
    }, launch: () => assert.fail('unexpected launch')
  }, 'boot', () => true, '0.2.1')
  assert.deepEqual(await monitor(), { status: 'lease-changed' })
  assert.equal(db.read('guardian.json').birth, 'replacement')
})

test('late heartbeat at kernel termination fence quietly abandons replacement and propagates unrelated errors', async t => {
  const db = fixture(t)
  const guardian = { pid: 50, birth: 'same', heartbeatAt: epoch - 12001 }
  db.put('guardian.json', guardian)
  let error = 'Guardian lease changed'
  const monitor = monitorGuardian(db, {
    now: () => epoch, alive: () => true,
    identity: async (_pid, _birth, terminate, script, lease) => {
      assert.equal(script, true)
      if (!terminate) return { matches: true }
      assert.deepEqual(lease, guardian)
      throw new Error(error)
    }, launch: () => assert.fail('unexpected launch')
  }, 'boot', () => true)
  assert.deepEqual(await monitor(), { status: 'lease-changed' })
  assert.deepEqual(db.recent('watchdog.log'), [])
  error = 'Access denied'
  await assert.rejects(monitor(), /Access denied/)
})

function service(t) {
  const db = fixture(t), routes = new Map(), server = new EventEmitter()
  const browserPeer = {}, apiPeer = {}
  let rejected, peer = browserPeer, editorError, written, respawns = 0, now = epoch
  const host = { enabled: true, gracefulShutdown: false, generation: 'gen', instanceId: 'live', shellPid: 10, hostPid: 11,
    webPort: 43210, execPath: 'mock shell', hostBirth: 'h', shellBirth: 's', hostStartedAt: now - 10000,
    heartbeatAt: now, autoRestart: false, maxRestartsInWindow: 5, activeSessions: [{ sessionId: 's' }], armedGoals: [] }
  db.put('host-state.json', host)
  db.put('guardian.json', { pid: 12, heartbeatAt: now - 1000, startedAt: now - 9000, restartProtocol: 1 })
  const live = new Set([10, 11, 12])
  const config = { ...defaults, autoRestart: false }
  const ctx = {
    connection: { requestRejection: () => rejected, admit: () => ({ peer }), browserPeer },
    webServer: { server, port: host.webPort, getOrigin: () => 'http://127.0.0.1:43210',
      register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
    fiber: { entry: {} },
    get: name => name === 'configEditor' ? {
      async edit(entry, callback) {
        assert.equal(entry, ctx.fiber.entry)
        if (editorError) throw new Error(editorError)
        written = callback({ includeCwdPatterns: ['D:/kept'], enabled: true })
      }
    } : undefined
  }
  const route = registerHttp(ctx, db, pid => live.has(pid), config, async () => { respawns++; return { status: 'launched' } }, () => now)
  t.after(route)
  async function send(resource, method, value, headers = {}) {
    const req = Readable.from(value === undefined ? [] : [Buffer.from(JSON.stringify(value))])
    req.headers = { 'content-type': 'application/json', ...headers }
    req.method = method
    const res = {
      headers: {}, setHeader(name, v) { this.headers[name] = v },
      writeHead(code) { this.code = code },
      end(value) { this.body = value ? JSON.parse(value) : null }
    }
    await routes.get('/desktop-watchdog/' + resource).handler(req, res)
    return res
  }
  return { db, routes, ctx, config, live, host, get now() { return now }, advance: ms => { now += ms }, route, send,
    reject: value => { rejected = value }, asApi: () => { peer = apiPeer }, asBrowser: () => { peer = browserPeer },
    rejectEdit: text => { editorError = text }, get written() { return written }, get respawns() { return respawns } }
}

test('all HTTP routes enforce the current Host auth, verb, and JSON body size', async t => {
  const f = service(t)
  f.reject(401)
  for (const [resource, method] of [['status', 'GET'], ['action', 'POST'], ['config', 'POST']]) {
    assert.equal((await f.send(resource, method, { action: 'reset-breakers' })).code, 401)
  }
  f.reject(403)
  assert.equal((await f.send('action', 'POST', { action: 'respawn-guardian' })).code, 403)
  f.reject(undefined)
  assert.equal((await f.send('status', 'POST')).code, 405)
  assert.equal((await f.send('config', 'GET')).code, 405)
  assert.equal((await f.send('config', 'POST', {}, { 'content-type': 'text/plain' })).code, 415)
  assert.equal((await f.send('config', 'POST', { continuePrompt: 'x'.repeat(33000) })).code, 413)
  assert.equal(f.written, undefined); assert.equal(f.respawns, 0)
})

test('status retains Phase 1 aliases, observes uptime, pauses without losing diagnostics, and limits the sorted timeline', async t => {
  const f = service(t)
  f.db.put('session-recovery.json', { sessions: { bad: { quarantined: true } } })
  for (let i = 1; i < 26; i++) f.db.log('guardian-respawned', { reason: 'process-exited' }, epoch - i)
  f.db.append('recovery-history.jsonl', { id: 'key', reason: 'host-exited', triggeredAt: epoch - 4, finishedAt: epoch })
  const { body } = await f.send('status', 'GET')
  assert.equal(body.uptimeMs, 10000)
  assert.equal(body.guardianUptimeMs, 9000)
  assert.equal(body.config.writable, true)
  assert.equal(body.host.hostPid, 11)
  assert.deepEqual(body.recentRecoveries, body.history)
  assert.deepEqual(body.circuitBreaker, body.circuit)
  assert.deepEqual(body.quarantinedSessions, body.quarantined)
  assert.equal(body.stats.hostRescuedGuardian, 25)
  assert.equal(body.recentEvents.length, 20)
  assert.equal(body.recentEvents[0].event, 'recovery')
  assert.ok(body.recentEvents.every((row, i, rows) => i === 0 || rows[i - 1].at >= row.at))
  f.config.enabled = false
  assert.equal((await f.send('status', 'GET')).body.state, 'paused')
  assert.equal((await f.send('status', 'GET')).body.config.writable, true)
})

test('configEditor receives only valid changes and returns an overlay rejection verbatim', async t => {
  const f = service(t)
  for (const patch of [{ unknown: true }, { maxRestartsInWindow: 21 }, { enabled: 'true' }, { excludeCwdPatterns: [6] }, {}]) {
    assert.equal((await f.send('config', 'POST', patch)).code, 400)
  }
  const result = await f.send('config', 'POST', { enabled: false, maxRestartsInWindow: 20 })
  assert.equal(result.code, 200); assert.equal(result.body.config.enabled, false)
  assert.deepEqual(f.written, { includeCwdPatterns: ['D:/kept'], enabled: false, maxRestartsInWindow: 20 })
  f.rejectEdit('Configuration for "dsh-desktop-watchdog" is overridden by a home patch')
  const overlaid = await f.send('config', 'POST', { autoRestart: false })
  assert.equal(overlaid.code, 409)
  assert.equal(overlaid.body.error, 'Configuration for "dsh-desktop-watchdog" is overridden by a home patch')
  f.ctx.fiber.entry = undefined
  assert.equal((await f.send('status', 'GET')).body.config.writable, false)
  assert.equal((await f.send('config', 'POST', { enabled: true })).code, 409)
})

test('reset-breakers resets both ledgers with identical Agent and HTTP operation; tool excludes restart', async t => {
  const f = service(t)
  let tool
  registerTool({ tools: { register(def) { tool = def } } }, def => def, f.route.getStatus, f.route.controls)
  const input = { open: true, attempts: [epoch], openedAt: epoch }
  function seed() {
    f.db.put('circuit-breaker.json', input)
    f.db.put('session-recovery.json', { sessions: { a: { quarantined: true, at: epoch }, b: { quarantined: false } }, archived: ['old'] })
  }
  seed()
  const http = await f.send('action', 'POST', { action: 'reset-breakers' })
  assert.deepEqual(http.body, { ok: true, cleared: 1 })
  const ledger = f.db.read('session-recovery.json')
  assert.equal(ledger.sessions.a.quarantined, false)
  assert.deepEqual(ledger.archived, ['old'])
  assert.deepEqual(f.db.read('circuit-breaker.json').attempts, [])
  seed()
  assert.deepEqual(await tool.execute({ action: 'reset-breakers' }), http.body)
  assert.deepEqual(f.db.read('session-recovery.json'), ledger)
  assert.match(tool.name, /^desktop_watchdog$/)
  assert.deepEqual(tool.parameters.action.enum, ['status', 'reset-breakers'])
  assert.throws(() => tool.execute({ action: 'clean-restart' }), /Unknown/)
  assert.deepEqual(await tool.execute({ action: 'status' }), (await f.send('status', 'GET')).body)
})

test('clean restart requires confirmed browser owner and completes without crash counters or backoff', async t => {
  const f = service(t), body = { action: 'clean-restart', resumeActive: false }
  const headers = { 'x-dsh-watchdog-confirm': 'clean-restart' }
  assert.equal((await f.send('action', 'POST', body)).code, 403)
  f.asApi()
  assert.equal((await f.send('action', 'POST', body, headers)).code, 403)
  f.asBrowser()
  assert.equal((await f.send('action', 'POST', { ...body, resumeActive: 'false' }, headers)).code, 400)
  const before = { open: true, attempts: [epoch], openedAt: epoch }
  f.db.put('circuit-breaker.json', before)
  const accepted = await f.send('action', 'POST', body, headers)
  assert.equal(accepted.code, 202)
  assert.equal((await f.send('action', 'POST', body, headers)).code, 409)
  assert.equal((await f.send('status', 'GET')).body.restartPending, true)
  const calls = []
  const io = {
    now: () => f.now, alive: pid => f.live.has(pid), execPath: f.host.execPath,
    identity: async (pid, _birth, terminate) => {
      if (terminate) { calls.push(pid); f.live.delete(pid) }
      return { matches: true }
    },
    wait: async ms => {
      calls.push(ms); f.advance(ms)
      const report = 'crash-' + new Date(f.now).toISOString().replace(/[:.]/g, '-') + '-host.log'
      fs.writeFileSync(f.db.file(report), 'Synthetic report generated during planned shutdown')
    },
    launch: async mode => { calls.push(mode) }
  }
  const locations = { reports: f.db.dir, lock: f.db.file('profile-lock') }
  const tick = supervisor(f.db, locations, io)
  assert.equal(await tick(), 'healthy')
  f.advance(750)
  assert.equal(await tick(), 'launched')
  assert.deepEqual(calls, [1500, 10, 11, 'shell'])
  assert.equal(await supervisor(f.db, locations, io)(), 'standby')
  assert.deepEqual(f.db.read('circuit-breaker.json'), before)
  assert.equal(f.db.read('recovery-pending.json'), null)
  const diag = (await f.send('status', 'GET')).body
  assert.equal(diag.stats.guardianRescuedHost, 0)
  assert.equal(diag.stats.circuitBreaks, 0)
  assert.equal(diag.stats.lastHostCrashAt, null)
  assert.equal(diag.recentEvents[0].event, 'planned-restart-launched')
  f.live.add(20); f.live.add(21)
  f.db.put('host-state.json', { ...f.host, shellPid: 20, hostPid: 21, generation: 'new',
    hostStartedAt: f.now, heartbeatAt: f.now })
  assert.equal(await tick(), 'healthy')
  assert.equal((await f.send('status', 'GET')).body.restartPending, false)
})

test('manual guardian launch uses the existing monitor and stale plan never targets a new Host', async t => {
  const f = service(t)
  assert.equal((await f.send('action', 'POST', { action: 'respawn-guardian' })).body.status, 'launched')
  assert.equal(f.respawns, 1)
  const action = { action: 'clean-restart', resumeActive: true }
  assert.equal((await f.send('action', 'POST', action, { 'x-dsh-watchdog-confirm': 'clean-restart' })).code, 202)
  f.db.put('host-state.json', { ...f.host, generation: 'replacement' })
  f.advance(2000)
  const tick = supervisor(f.db, { reports: f.db.dir, lock: f.db.file('lock') }, {
    now: () => f.now, alive: () => true, launch: async () => assert.fail('Unexpected launch')
  })
  assert.equal(await tick(), 'healthy')
  assert.equal(f.db.read('host-stop.json'), null)
})

test('optional planned continuation uses the captured turn without counting it as a crash rescue or quarantine', async t => {
  const f = service(t)
  const current = f.db.read('host-state.json')
  const cwd = 'D:/fixture'
  f.db.put('host-state.json', { ...current, activeSessions: [{ sessionId: 's', cwd, turn: 8, turnSeq: 33 }] })
  f.db.put('session-recovery.json', { sessions: { s: { at: epoch, instanceId: current.instanceId } }, archived: [] })
  const accepted = await f.send('action', 'POST', { action: 'clean-restart', resumeActive: true }, { 'x-dsh-watchdog-confirm': 'clean-restart' })
  assert.equal(accepted.code, 202)
  f.advance(750)
  const tick = supervisor(f.db, { reports: f.db.dir, lock: f.db.file('lock') }, {
    now: () => f.now, alive: pid => f.live.has(pid), execPath: f.host.execPath,
    identity: async (pid, _birth, terminate) => { if (terminate) f.live.delete(pid); return { matches: true } },
    wait: async ms => { f.advance(ms) },
    launch: async () => {}
  })
  assert.equal(await tick(), 'launched')
  const record = f.db.read('recovery-pending.json')
  assert.equal(record.reason, 'planned-restart')
  assert.equal(record.id, accepted.body.id)
  const messages = []
  const agent = { id: 's', status: 'idle', session: { header: { cwd } }, followup: input => messages.push(input) }
  await recover(f.db, { sessionController: { resolveAgent: async () => ({ agent }) } },
    { stateOf: () => ({ turn: 8, turnSeq: 33, ending: 'disposed', endedAt: f.now, interactive: true, userTurn: true }) },
    defaults, 'replacement', () => f.now, () => true, value => value)
  assert.equal(messages.length, 1)
  assert.match(messages[0].content[0].text, /按计划重启/)
  const stats = await refreshStats(f.db)
  assert.equal(stats.guardianRescuedHost, 0)
  assert.equal(stats.resumedTurns, 0)
  assert.equal(stats.quarantinedSessions, 0)
  assert.equal(f.db.recent('recovery-history.jsonl')[0].outcomes[0].outcome, 'followup')
})

test('cookie statistics count emitted expirations from an authenticated finished response', async t => {
  const f = service(t), { webServer } = f.ctx
  const authority = '127.0.0.1:43210'
  const cookie = [43210, 101, 102, 103].map(port => cookieName('127.0.0.1:' + port) + '=example').join('; ')
  const req = { headers: { host: authority, cookie }, socket: { localPort: 43210 } }
  const response = new ServerResponse(req)
  webServer.server.emit('request', req, response)
  response.writeHead(200)
  assert.equal(deriveStats(f.db).prunedCookies, 0)
  response.emit('finish')
  assert.equal((await refreshStats(f.db)).prunedCookies, 3)
  const parallel = new ServerResponse(req)
  webServer.server.emit('request', req, parallel)
  parallel.writeHead(200)
  parallel.emit('finish')
  assert.equal((await refreshStats(f.db)).prunedCookies, 3)
})
