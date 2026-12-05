import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { store } from '../lib/store.mjs'
import { supervisor } from '../lib/supervisor.mjs'
import { defaults, eligible, fold, emptyEvidence, recover, snapshot } from '../lib/sessions.mjs'

const user = { kind: 'user', rpcId: randomUUID(), clientTimeZone: 'Asia/Shanghai' }
const prompt = source => ({ type: 'user/message', surfaceOp: 'append', data: { source } })
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-recovery-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const db = store(dir), config = { ...defaults }, actions = []
  const agents = new Map(), goals = new Map()
  const ctx = { agents: { list: () => [...agents.values()] }, sessionController: { async resolveAgent(id) {
    actions.push('open:' + id); return { agent: agents.get(id) }
  } }, get: () => ({ get: a => goals.get(a.id), resume: (a, ref) => actions.push(['resume', a.id, ref]) }) }
  const projection = { stateOf: session => session.evidence }
  function agent(id, cwd = 'D:/work') {
    const evidence = fold(fold(emptyEvidence(), { type: 'turn/start', seq: 40, data: { turn: 8 } }), prompt(user))
    const a = { id, status: 'running', session: { header: { cwd }, evidence }, followup: msg => actions.push(['followup', id, msg]) }
    agents.set(id, a)
    return a
  }
  function pending(last = 'dead', at = 1000) {
    const record = { id: randomUUID(), instanceId: last, reason: 'host-exited', triggeredAt: at,
      crashLogs: [], ...snapshot(ctx, projection, config) }
    db.put('recovery-pending.json', record); return record
  }
  function reopen() {
    for (const a of agents.values()) {
      a.status = 'idle'
      a.session.evidence = fold(a.session.evidence, { type: 'turn/end', time: 1000, data: { reason: { kind: 'interrupted' } } })
      if (goals.has(a.id)) goals.get(a.id).activation = 'disarmed'
    }
  }
  const run = (id = 'new', now = 5000, mounted = () => true) =>
    recover(db, ctx, projection, config, id, () => now, mounted, value => ({ role: 'user', ...value }))
  return { db, config, actions, goals, ctx, agent, pending, reopen, run }
}
test('interrupted turn gets exactly one followup; exact Goal gets resume only; settled turn stays idle', async t => {
  const f = setup(t), a = f.agent('turn'), finished = f.agent('finished')
  f.agent('goal'); f.goals.set('goal', { id: 'g', revision: 6, phase: 'active', activation: 'armed' })
  const r = f.pending(); assert.equal(r.activeSessions.length, 3); assert.equal(r.armedGoals.length, 1)
  await f.run('dead'); assert.ok(f.db.read('recovery-pending.json')); f.reopen()
  finished.session.evidence.ending = 'closed'
  await f.run(); await f.run()
  assert.equal(f.actions.filter(Array.isArray).length, 2)
  assert.deepEqual(f.actions.find(x => x[0] === 'resume'), ['resume', 'goal', { id: 'g', revision: 6 }])
  const msg = f.actions.find(x => x[0] === 'followup')[2]
  assert.equal(msg.content[0].text, defaults.continuePrompt)
  assert.equal(msg.source.rpcId, 'watchdog-' + r.id)
  assert.equal(f.db.read('recovery-pending.json'), null)
  assert.equal(f.db.recent('recovery-history.jsonl').length, 1)
  assert.equal(a.status, 'idle')
})
test('renderer incident through cooperative disposal, shell restart and cold-open recovery, preserving user cancellation', async t => {
  const f = setup(t), interrupted = f.agent('interrupted'), cancelled = f.agent('cancelled')
  let now = Date.UTC(2026, 11, 1)
  const host = { instanceId: 'old', generation: 'gen', hostStartedAt: now, heartbeatAt: now,
    enabled: true, autoRestart: true, maxRestartsInWindow: 5, execPath: 'mock',
    hostPid: 12, shellPid: 11, hostBirth: 'h', shellBirth: 's',
    ...snapshot(f.ctx, { stateOf: session => session.evidence }, f.config) }
  f.db.put('host-state.json', host)
  fs.writeFileSync(f.db.file('crash-2026-12-01T00-00-00-000Z-renderer.log'), '')
  const live = new Set([11,12])
  const tick = supervisor(f.db, { reports: f.db.dir, lock: f.db.file('lock') }, {
    now: () => now, alive: pid => live.has(pid), execPath: 'mock',
    identity: async (pid, _birth, kill) => { if (kill) live.delete(pid); return { matches: true } },
    wait: async ms => {
      now += ms
      assert.equal(f.db.read('host-stop.json').incident, f.db.read('recovery-pending.json').id)
      for (const [agent, kind] of [[interrupted, 'disposed'], [cancelled, 'user']]) {
        agent.status = 'idle'
        agent.session.evidence = fold(agent.session.evidence, { type: 'turn/end', time: now,
          data: { reason: { kind: 'aborted', reason: { kind } } } })
      }
      live.delete(12)
    },
    launch: async () => {}
  })
  assert.equal(await tick(), 'waiting'); now += 2000
  assert.equal(await tick(), 'launched')
  await f.run('replacement', now + 4500)
  assert.deepEqual(f.db.recent('recovery-history.jsonl')[0].outcomes.map(x => x.outcome), ['followup','turn-settled'])
})
test('90-second poison quarantine uses crash time and originating instance, even after long downtime', async t => {
  const f = setup(t); f.agent('turn'); f.pending(); f.reopen(); await f.run('second', 10000)
  const record = { ...f.db.recent('recovery-history.jsonl')[0], id: randomUUID(), instanceId: 'second', triggeredAt: 100000 }
  f.db.put('recovery-pending.json', record); f.actions.length = 0
  await f.run('third', 300000)
  assert.deepEqual(f.actions, [])
  assert.equal(f.db.read('session-recovery.json').sessions.turn.quarantined, true)
  assert.ok(f.db.recent('watchdog.log').some(row => row.event === 'session-quarantined'))
  assert.equal(f.db.recent('recovery-history.jsonl').at(-1).outcomes[0].outcome, 'quarantined')
})
test('outside poison window, or crash in a different process, keeps session eligible', async t => {
  const f = setup(t); f.agent('a'); f.agent('b'); f.pending('old', 100001); f.reopen()
  f.db.put('session-recovery.json', { archived: [], sessions: {
    a: { at: 10000, instanceId: 'old' }, b: { at: 100000, instanceId: 'other' } } })
  await f.run()
  assert.equal(f.actions.filter(x => x[0] === 'followup').length, 2)
})
test('QQ pinned to coursework, qq-workspaces, subagents, and unattributed automation are excluded', async t => {
  const f = setup(t), a = f.agent('q', 'D:/作业/计算机组成原理')
  a.session.evidence = fold(a.session.evidence, prompt({ kind: 'user', rpcId: 'qq-9999-123' }))
  a.session.evidence = fold(a.session.evidence, prompt(user))
  f.agent('dir', 'C:/u/QQ-WORKSPACES/group')
  f.agent('sub').session.header.origin = 'subagent'
  const bot = f.agent('bot'); bot.session.evidence = fold(bot.session.evidence, prompt({ kind: 'user', rpcId: randomUUID() }))
  const remote = f.agent('remote'); remote.session.evidence = fold(remote.session.evidence, prompt({ ...user, principal: { kind: 'plugin' } }))
  f.agent('ordinary'); assert.deepEqual(f.pending().activeSessions.map(s => s.sessionId), ['ordinary'])
  assert.equal(eligible({ cwd: 'D:/other' }, { interactive: true }, { ...defaults, includeCwdPatterns: ['D:/work'] }), false)
})
test('changed Goal revision, changed directory, disabled policy, and busy agent suppress dispatch', async t => {
  const f = setup(t)
  for (const id of ['goal', 'busy', 'moved', 'disabled']) f.agent(id)
  f.goals.set('goal', { id: 'g', revision: 1, phase: 'active', activation: 'armed' })
  f.pending(); f.reopen(); f.goals.get('goal').revision = 2
  f.ctx.agents.list().find(a => a.id === 'busy').status = 'running'
  f.ctx.agents.list().find(a => a.id === 'moved').session.header.cwd = 'D:/qq-workspaces'
  f.config.autoResumeInterruptedTurns = false
  await f.run()
  assert.deepEqual(f.actions, ['open:goal'])
  assert.equal(f.db.recent('recovery-history.jsonl')[0].outcomes.find(x => x.sessionId === 'goal').outcome, 'goal-changed')
})
test('unload during cold open leaves reserved work for a safe handoff', async t => {
  const f = setup(t); f.agent('x'); f.pending(); f.reopen()
  let mounted = true
  const open = f.ctx.sessionController.resolveAgent
  f.ctx.sessionController.resolveAgent = async id => { mounted = false; return open(id) }
  await f.run('new', 10000, () => mounted)
  assert.equal(f.db.recent('recovery-history.jsonl').length, 0)
  await f.run()
  assert.deepEqual(f.actions, ['open:x'])
  assert.equal(f.db.recent('recovery-history.jsonl')[0].outcomes[0].outcome, 'already-reserved')
})
test('busy, newly excluded or newer turns are rechecked on open and have no side effects', async t => {
  const f = setup(t), busy = f.agent('busy'), moved = f.agent('moved'), later = f.agent('later')
  f.pending(); f.reopen(); busy.status = 'running'; moved.session.header.cwd = 'D:/qq-workspaces'
  later.session.evidence.turn++
  await f.run(); assert.equal(f.actions.filter(Array.isArray).length, 0)
  assert.deepEqual(f.db.recent('recovery-history.jsonl')[0].outcomes.map(x => x.outcome), ['busy','excluded','turn-settled'])
})
test('cold-open failure is isolated, and Goal disabled never falls through to ordinary followup', async t => {
  const f = setup(t); f.agent('lost'); f.agent('healthy'); f.agent('g')
  f.goals.set('g', { id: 'g', revision: 6, phase: 'active', activation: 'armed' })
  f.pending(); f.reopen(); f.config.autoResumeGoals = false
  const resolve = f.ctx.sessionController.resolveAgent
  f.ctx.sessionController.resolveAgent = id => id === 'lost' ? { error: new Error('offline') } : resolve(id)
  await f.run()
  assert.deepEqual(f.db.recent('recovery-history.jsonl')[0].outcomes.map(x => x.outcome), ['failed','followup','disabled'])
})
