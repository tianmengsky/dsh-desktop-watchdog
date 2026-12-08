import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { store, paths, profileFree } from '../lib/store.mjs'
import { supervisor, HANDOFF_TIMEOUT } from '../lib/supervisor.mjs'
import { deriveStats, timeline } from '../lib/metrics.mjs'
import { maintainGuardian } from '../lib/host.mjs'
import { singleInstance, launchOptions, desktopHost } from '../lib/windows.mjs'

const epoch = Date.UTC(2026, 11, 1)
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-watchdog-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const loc = { dir: path.join(root, 'state'), reports: path.join(root, 'reports'), lock: path.join(root, 'lock') }
  fs.mkdirSync(loc.reports)
  const db = store(loc.dir), events = [], pids = new Map()
  let now = epoch
  const get = () => db.read('host-state.json')
  const edit = changes => db.put('host-state.json', { ...get(), ...changes })
  const io = { now: () => now, selfPid: 99, execPath: 'mock-desktop', alive: pid => pids.has(pid),
    async identity(pid, birth, kill) {
      if (!pids.has(pid)) return null
      const matches = birth == null || pids.get(pid) === birth
      if (kill && matches) { events.push('kill:' + pid); pids.delete(pid) }
      return { matches, birth: pids.get(pid) }
    },
    async wait(ms) { events.push('wait:' + ms); now += ms },
    async launch(mode) { events.push(mode) }
  }
  function attach(id) {
    const shellPid = id * 10, hostPid = shellPid + 1
    db.put('host-state.json', { instanceId: String(id), generation: 'gen-' + id, hostStartedAt: now, heartbeatAt: now,
      shellPid, hostPid, shellBirth: 's' + id, hostBirth: 'h' + id, execPath: io.execPath, enabled: true,
      autoRestart: true, gracefulShutdown: false, maxRestartsInWindow: 5, activeSessions: [{ sessionId: 'A' }], armedGoals: [] })
    pids.set(shellPid, 's' + id); pids.set(hostPid, 'h' + id)
  }
  function crash(kind = 'renderer', time = now, pid) {
    const name = 'crash-' + new Date(time).toISOString().replace(/[:.]/g, '-') + '-' + kind + '.log'
    fs.writeFileSync(path.join(loc.reports, name), pid === undefined ? 'offline fixture' :
      ['dsh desktop crash report', 'time: ' + new Date(time).toISOString(), 'source: ' + kind,
        'phase: startup', 'shell pid: ' + pid, ''].join('\r\n'))
    return name
  }
  attach(1)
  return { db, loc, io, events, pids, attach, edit, get, crash, advance: ms => { now += ms }, tick: supervisor(db, loc, io) }
}
test('renderer report with live Host and shell: persist snapshot, stop, kill in order, then launch once', async t => {
  const f = fixture(t), name = f.crash()
  assert.equal(await f.tick(), 'waiting')
  assert.deepEqual(f.db.read('recovery-pending.json').crashLogs, [name])
  assert.equal(f.db.read('host-stop.json').generation, 'gen-1')
  assert.deepEqual(f.events, ['wait:1500', 'kill:10', 'kill:11'])
  f.advance(1999); assert.equal(await f.tick(), 'waiting')
  f.advance(1); assert.equal(await f.tick(), 'launched')
  await supervisor(f.db, f.loc, f.io)()
  assert.equal(f.events.filter(x => x === 'shell').length, 1)
  f.attach(2); assert.equal(await f.tick(), 'healthy')
})
test('OOM host report overrides graceful marker and missing Host', async t => {
  const f = fixture(t); f.pids.delete(11); f.edit({ gracefulShutdown: true }); f.crash('host')
  await f.tick()
  assert.deepEqual(f.events, ['kill:10'])
})
test('hard Host death without report requires 3 seconds', async t => {
  const f = fixture(t); f.pids.delete(11)
  assert.equal(await f.tick(), 'grace'); f.advance(2999)
  assert.equal(await f.tick(), 'grace'); f.advance(1)
  await f.tick(); assert.equal(f.db.read('recovery-pending.json').reason, 'host-exited')
})
test('unexpected shell death catches orphaned Host', async t => {
  const f = fixture(t); f.pids.delete(10); await f.tick(); f.advance(3000); await f.tick()
  assert.deepEqual(f.events, ['wait:1500', 'kill:11'])
})
test('normal exit never relaunches; HMR may wait indefinitely with a live shell', async t => {
  const f = fixture(t); f.edit({ gracefulShutdown: true }); f.pids.delete(11)
  assert.equal(await f.tick(), 'handoff'); f.advance(240000)
  assert.equal(await f.tick(), 'handoff'); f.pids.delete(10)
  assert.equal(await f.tick(), 'exit'); assert.deepEqual(f.events, [])
})
test('new Host during grace cancels recovery; takeover mid-cleanup fences kills', async t => {
  const f = fixture(t); f.pids.delete(11); await f.tick(); f.advance(2500); f.attach(2)
  assert.equal(await f.tick(), 'healthy')
  f.crash(); f.io.wait = async () => f.attach(3)
  assert.equal(await f.tick(), 'handoff'); assert.deepEqual(f.events, [])
})
test('old reports ignored; inclusive 2-second report tolerance', async t => {
  const f = fixture(t); f.crash('main', epoch - 2001); assert.equal(await f.tick(), 'healthy')
  f.crash('web-boot', epoch - 2000); assert.equal(await f.tick(), 'waiting')
})
test('PID reuse detected before either process is touched, including same image with a new birth', async t => {
  const f = fixture(t); f.crash(); f.pids.set(10, 'another-birth')
  await assert.rejects(f.tick(), /identity mismatch/); assert.deepEqual(f.events, [])
  assert.equal(f.db.read('host-stop.json'), null)
})
test('identity change inside grace period blocks destructive action', async t => {
  const f = fixture(t); f.crash()
  f.io.wait = async () => f.pids.set(10, 'other')
  await assert.rejects(f.tick(), /identity mismatch/)
  assert.deepEqual(f.events, [])
})
test('five launches in sliding window trip persisted circuit; stable Host clears after 180 seconds', async t => {
  const f = fixture(t)
  for (const [i, delay] of [2000, 5000, 12000, 30000, 30000].entries()) {
    f.attach(i + 1); f.crash(); await f.tick()
    f.advance(delay - 1); assert.equal(await f.tick(), 'waiting'); f.advance(1)
    assert.equal(await f.tick(), 'launched'); f.advance(2100)
  }
  assert.equal(f.db.read('circuit-breaker.json').open, true)
  f.attach(6); f.crash(); assert.equal(await f.tick(), 'circuit-open')
  assert.equal(f.events.filter(x => x === 'shell').length, 5)
  f.advance(2100); f.attach(7); await f.tick()
  for (let i = 0; i < 60; i++) { f.advance(3000); f.edit({ heartbeatAt: f.io.now() }); await f.tick() }
  assert.deepEqual(f.db.read('circuit-breaker.json').attempts, [])
})
test('expired attempts leave the sliding window; autoRestart=false preserves the shell', async t => {
  const f = fixture(t)
  f.db.put('circuit-breaker.json', { open: false, attempts: Array(4).fill(epoch - 300000) })
  f.edit({ autoRestart: false }); f.crash(); await f.tick(); assert.deepEqual(f.events, [])
  f.edit({ autoRestart: true }); await f.tick(); f.advance(2000); await f.tick()
  assert.equal(f.db.read('circuit-breaker.json').attempts.length, 1)
})
test('failed spawn uses next backoff; profile lock waits for real owner and never removes it', async t => {
  const f = fixture(t); f.crash(); await f.tick(); f.advance(3000)
  fs.writeFileSync(f.loc.lock, 'not a pid'); assert.equal(await f.tick(), 'waiting')
  fs.writeFileSync(f.loc.lock, '90'); f.pids.set(90, 'profile-owner'); assert.equal(await f.tick(), 'waiting')
  f.pids.delete(90); assert.ok(profileFree(f.loc.lock, f.io.alive))
  f.io.launch = async () => { throw new Error('injected launch failure') }
  await assert.rejects(f.tick(), /launch failure/)
  f.advance(4999); assert.equal(await f.tick(), 'waiting'); f.advance(1)
  f.io.launch = async () => {}; assert.equal(await f.tick(), 'launched')
  assert.equal(fs.readFileSync(f.loc.lock, 'utf8'), '90')
})
test('Host replaces dead/stalled guardian; unrelated reused PID and renewed lease survive', async t => {
  const f = fixture(t), g = { pid: 50, birth: 'own', heartbeatAt: epoch }
  f.db.put('guardian.json', g); f.pids.set(50, 'own')
  const maintain = () => maintainGuardian(f.db, f.io, () => true)
  await maintain(); f.advance(12001); await maintain()
  assert.deepEqual(f.events, ['kill:50', 'guardian'])
  await maintain(); f.pids.set(50, 'foreign'); await maintain()
  assert.ok(f.pids.has(50)); assert.equal(f.events.filter(e => e === 'guardian').length, 3)
  f.io.identity = async () => { f.db.put('guardian.json', { ...g, heartbeatAt: f.io.now() }); return { matches: true } }
  await maintain(); assert.equal(f.events.length, 4)
})
test('both launcher stages hide and detach; shell env strips Electron Node mode and IPC', () => {
  const env = { electron_run_as_node: '1', NODE_CHANNEL_FD: '3', Path: 'ok' }
  for (const mode of [true, false]) {
    const options = launchOptions(mode, env)
    assert.equal(options.detached, true); assert.equal(options.windowsHide, true); assert.equal(options.stdio, 'ignore')
    assert.deepEqual(options.env, mode ? { Path: 'ok', ELECTRON_RUN_AS_NODE: '1' } : { Path: 'ok' })
  }
  assert.equal(desktopHost(), false)
  assert.ok(paths({ DSH_HOME: 'offline' }).dir.endsWith(path.join('offline', 'desktop-watchdog')))
})
test('kernel singleton excludes a second guardian and releases after close', { skip: process.platform !== 'win32' }, async t => {
  const f = fixture(t), release = await singleInstance(f.db.dir)
  assert.equal(typeof release, 'function')
  try { assert.equal(await singleInstance(f.db.dir), null) } finally { release() }
})

const filetime = ms => String((BigInt(ms) + 11644473600000n) * 10000n)
async function firstLaunch(t, planned = false) {
  const f = fixture(t)
  f.edit({ shellBirth: filetime(epoch - 10), hostBirth: filetime(epoch), armedGoals: [{ sessionId: 'B' }] })
  f.pids.set(10, f.get().shellBirth)
  f.pids.set(11, f.get().hostBirth)
  if (planned) {
    f.db.put('restart-request.json', { id: 'plan', generation: 'gen-1', instanceId: '1',
      notBefore: epoch, expiresAt: epoch + 20000, resumeActive: false })
  } else {
    f.crash()
    assert.equal(await f.tick(), 'waiting')
    f.advance(2000)
  }
  assert.equal(await f.tick(), 'launched')
  return f
}

test('paired startup reports retry one pinned shell, persist both reports, and wait for exit after 5s backoff', async t => {
  const f = await firstLaunch(t)
  const prior = f.db.read('recovery-pending.json'), birth = filetime(f.io.now())
  const launchedAt = f.io.now()
  f.pids.set(20, birth)
  f.advance(61700)
  const main = f.crash('main', f.io.now(), 20)
  f.advance(14)
  const boot = f.crash('web-boot', f.io.now(), 20)
  const calls = []
  f.io.identity = async (...args) => {
    calls.push(args)
    return { birth, matches: args[1] === null || args[1] === birth }
  }
  assert.equal(await f.tick(), 'waiting')
  assert.deepEqual(calls, [[20, null, false, false], [20, birth, true, false, f.get()]])
  const job = f.db.read('supervisor.json')
  assert.deepEqual(job.retryPids, [{ pid: 20, birth }])
  assert.deepEqual(job.logs, [...prior.crashLogs, main, boot])
  assert.deepEqual(job.consumed, job.logs)
  assert.deepEqual(f.db.read('recovery-pending.json'), { ...prior, crashLogs: job.logs })
  assert.equal(job.launchedAt, launchedAt)
  assert.equal(job.notBefore, f.io.now() + 5000)
  assert.deepEqual(timeline(f.db)[0], { at: f.io.now(), id: prior.id, event: 'launch-retry',
    reason: 'startup-crash', logs: [main, boot], shellPids: [20], attempt: 1 })
  const tick = supervisor(f.db, f.loc, f.io)
  f.advance(4999)
  assert.equal(await tick(), 'waiting')
  f.advance(1)
  assert.equal(await tick(), 'waiting')
  assert.deepEqual(calls.at(-1), [20, birth, false, false, f.get()])
  f.pids.delete(20)
  assert.equal(await tick(), 'launched')
  const next = f.db.read('supervisor.json')
  assert.equal(next.launchAttempts, 2)
  assert.equal(next.launchedAt, f.io.now())
  assert.equal(next.retryPids, undefined)
  assert.equal(deriveStats(f.db).guardianRescuedHost, 1)
})

test('fifth consecutive startup crash preserves its modal shell and never reserves a sixth launch', async t => {
  const f = await firstLaunch(t)
  for (const [i, delay] of [5000, 12000, 30000, 30000, 0].entries()) {
    const pid = 20 + i
    f.pids.set(pid, filetime(f.io.now()))
    f.advance(18800)
    f.crash('host', f.io.now(), pid)
    if (i === 4) {
      assert.equal(await f.tick(), 'circuit-open')
      f.advance(HANDOFF_TIMEOUT)
      assert.equal(await f.tick(), 'circuit-open')
      assert.ok(f.pids.has(pid))
    } else {
      assert.equal(await f.tick(), 'waiting')
      assert.ok(!f.pids.has(pid))
      f.advance(delay)
      assert.equal(await f.tick(), 'launched')
    }
  }
  assert.equal(f.events.filter(x => x === 'shell').length, 5)
  assert.equal(f.db.read('circuit-breaker.json').attempts.length, 5)
  const stats = deriveStats(f.db)
  assert.equal(stats.circuitBreaks, 1)
  assert.equal(stats.guardianRescuedHost, 1)
})

test('startup candidates exclude protected PIDs, older and reused bindings, foreign images and unknown births', async t => {
  const f = await firstLaunch(t)
  const host = f.get()
  const bindings = new Map([[10, host.shellBirth], [11, host.hostBirth], [99, 'self'],
    [30, filetime(epoch - 15)], [31, host.shellBirth], [32, host.hostBirth],
    [33, 'foreign'], [34, null], [35, filetime(f.io.now() + HANDOFF_TIMEOUT)]])
  for (const [pid, birth] of bindings) {
    f.pids.set(pid, birth)
    f.advance(1)
    f.crash('main', f.io.now(), pid)
  }
  const probes = []
  f.io.identity = async (pid, birth, terminate) => {
    assert.equal(terminate, false)
    probes.push(pid)
    return { matches: pid !== 33, birth: bindings.get(pid) }
  }
  assert.equal(await f.tick(), 'waiting')
  assert.deepEqual(probes, [30, 31, 32, 33, 34, 35])
  assert.deepEqual(f.db.read('supervisor.json').retryPids, [])
})

test('new Host attaching between startup shell identity checks fences termination', async t => {
  const f = await firstLaunch(t)
  f.pids.set(20, 'new')
  f.crash('main', f.io.now(), 20)
  f.io.identity = async (_pid, _birth, terminate) => {
    assert.equal(terminate, false)
    f.attach(2)
    return { matches: true, birth: 'new' }
  }
  assert.equal(await f.tick(), 'handoff')
  assert.equal(f.db.read('supervisor.json').phase, 'launched')
})

test('silent handoff respects 90s, live profile owner and legacy launch timestamps', async t => {
  const f = await firstLaunch(t)
  const legacy = f.db.read('supervisor.json')
  delete legacy.launchedAt
  delete legacy.launchAttempts
  f.db.put('supervisor.json', legacy)
  f.crash('main', f.io.now() - 1, 20)
  f.advance(HANDOFF_TIMEOUT - 1)
  assert.equal(await f.tick(), 'standby')
  f.advance(1)
  f.pids.set(20, 'slow')
  fs.writeFileSync(f.loc.lock, '20')
  assert.equal(await f.tick(), 'standby')
  f.advance(60000)
  assert.equal(await f.tick(), 'standby')
  assert.ok(f.pids.has(20))
  assert.equal(f.events.filter(e => e === 'shell').length, 1)
  f.pids.delete(20)
  assert.equal(await f.tick(), 'waiting')
  assert.equal(timeline(f.db)[0].reason, 'handoff-timeout')
  f.advance(5000)
  assert.equal(await f.tick(), 'launched')
})

test('partially written startup header becomes readable during backoff while the modal owns the lock', async t => {
  const f = await firstLaunch(t)
  f.pids.set(20, 'new')
  fs.writeFileSync(f.loc.lock, '20')
  const stamp = f.io.now(), main = f.crash('main', stamp)
  assert.equal(await f.tick(), 'waiting')
  f.advance(5000)
  assert.equal(await f.tick(), 'waiting')
  f.crash('main', stamp, 20)
  const second = f.crash('web-boot', f.io.now(), 20)
  assert.equal(await f.tick(), 'waiting')
  assert.equal(await f.tick(), 'launched')
  assert.equal(f.events.filter(e => e === 'kill:20').length, 1)
  assert.deepEqual(f.db.read('recovery-pending.json').crashLogs.slice(-2), [main, second])
})

test('a report arriving during the final PID check is inspected before reserving the next launch', async t => {
  const f = await firstLaunch(t)
  f.pids.set(20, 'popup')
  const identify = f.io.identity
  f.io.identity = async (pid, birth, terminate, ...rest) => {
    if (pid === 20 && terminate) return { matches: true, birth }
    return identify(pid, birth, terminate, ...rest)
  }
  f.crash('main', f.io.now(), 20)
  assert.equal(await f.tick(), 'waiting')
  f.advance(5000)
  f.io.identity = async (pid, ...args) => {
    if (pid === 20) {
      f.pids.delete(20)
      f.pids.set(21, 'second')
      f.crash('web-boot', f.io.now(), 21)
      return null
    }
    return identify(pid, ...args)
  }
  assert.equal(await f.tick(), 'waiting')
  assert.equal(f.db.read('supervisor.json').launchAttempts, 1)
  assert.equal(await f.tick(), 'waiting')
  assert.ok(f.events.includes('kill:21'))
  assert.equal(await f.tick(), 'launched')
})

for (const policy of ['auto', 'disabled', 'open']) {
  test('planned restart startup failure respects policy and resumeActive=false: ' + policy, async t => {
    const f = await firstLaunch(t, true)
    if (policy === 'disabled') f.edit({ autoRestart: false })
    if (policy === 'open') f.db.put('circuit-breaker.json', { open: true, attempts: [epoch] })
    f.pids.set(20, 'new')
    const report = f.crash('main', f.io.now(), 20)
    if (policy === 'auto') {
      assert.equal(await f.tick(), 'waiting')
      assert.equal(f.db.read('supervisor.json').reason, 'crash-report')
      f.advance(2000)
      assert.equal(await f.tick(), 'launched')
      assert.equal(f.db.read('circuit-breaker.json').attempts.length, 1)
    } else {
      assert.equal(await f.tick(), 'standby')
      assert.ok(f.pids.has(20))
      assert.equal(f.db.read('supervisor.json').phase, 'failed')
      assert.ok(f.db.read('supervisor.json').consumed.includes(report))
      assert.equal(f.db.recent('watchdog.log').at(-1).event, 'planned-restart-failed')
    }
    assert.equal(f.db.read('recovery-pending.json'), null)
  })
}
