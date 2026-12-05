import path from 'node:path'
import { locked } from './metrics.mjs'

export const defaults = {
  enabled: true, autoRestart: true, autoResumeInterruptedTurns: true, autoResumeGoals: true,
  maxRestartsInWindow: 5, excludeCwdPatterns: ['qq-workspaces'], includeCwdPatterns: [],
  continuePrompt: '宿主刚从意外崩溃中恢复。请先核对上一步工具、文件和外部操作的实际状态，避免重复副作用，再继续未完成的任务。'
}

export const emptyEvidence = () => ({ bridge: false, interactive: false, userTurn: false, turn: -1, turnSeq: -1, endedAt: 0, ending: 'none' })
export function fold(state, event) {
  if (event.type === 'turn/start') return { ...state, turn: event.data.turn, turnSeq: event.seq, endedAt: 0, ending: 'open', userTurn: false }
  if (event.type === 'turn/end') {
    const reason = event.data.reason
    let ending = 'closed'
    if (reason?.kind === 'interrupted') ending = 'interrupted'
    if (reason?.kind === 'aborted' && reason.reason?.kind === 'disposed') ending = 'disposed'
    return { ...state, ending, endedAt: event.time }
  }
  if (event.type !== 'user/message' || event.surfaceOp !== 'append') return state
  const source = event.data.source
  if (source.kind === 'goal') return state
  // Only an owner Web UI prompt supplies both a request id and a browser time zone.
  // QQ can reuse an ordinary workspace or pin an existing session.
  if (/^qq-/i.test(source.rpcId || '')) return { ...state, bridge: true, interactive: false, userTurn: false }
  if (source.kind === 'user' && /^watchdog-/.test(source.rpcId || '')) return { ...state, userTurn: state.interactive }
  if (['user', 'retry'].includes(source.kind)) {
    const human = !source.principal && Boolean(source.clientTimeZone && source.rpcId)
    return { ...state, interactive: human, userTurn: human }
  }
  return state
}

export function eligible(header, state, config) {
  if (!header?.cwd || !path.win32.isAbsolute(header.cwd) || header.origin || header.parentSession || state.bridge || !state.interactive) return false
  const normal = s => path.win32.normalize(s).replaceAll('\\', '/').toLowerCase()
  const cwd = normal(header.cwd)
  const matches = pattern => pattern.trim() && cwd.includes(normal(pattern.trim()))
  return !config.excludeCwdPatterns.some(matches) &&
    (!config.includeCwdPatterns.length || config.includeCwdPatterns.some(matches))
}

export function snapshot(ctx, projection, config, counts = false) {
  const activeSessions = [], armedGoals = []
  let activeSessionCount = 0, armedGoalCount = 0
  for (const agent of ctx.agents.list()) {
    const goal = ctx.get?.('goals')?.get(agent)
    const armed = goal?.phase === 'active' && goal.activation === 'armed'
    if (agent.status === 'running') activeSessionCount++
    if (armed) armedGoalCount++
    const state = projection.stateOf(agent.session)
    if (!eligible(agent.session.header, state, config)) continue
    const base = { sessionId: agent.id, cwd: agent.session.header.cwd, turn: state.turn, turnSeq: state.turnSeq }
    if (agent.status === 'running' && state.userTurn && state.ending === 'open') activeSessions.push(base)
    if (armed) armedGoals.push({ ...base, id: goal.id, revision: goal.revision })
  }
  return { activeSessions, armedGoals, ...(counts && { activeSessionCount, armedGoalCount }) }
}

// Single Host writer. Reserve each cold-open/dispatch before any async or model
// side effect. A crash at the ambiguous boundary sacrifices a retry, never duplicates it.
export async function recover(db, ctx, projection, config, instanceId, now, mounted, message) {
  if (!mounted()) return
  await locked(db, 'controls', () => {
    if (!mounted()) return
    const pending = db.read('recovery-pending.json')
    if (pending && pending.instanceId !== instanceId) db.move('recovery-pending.json', 'work-' + pending.id + '.json')
  })
  const work = db.files().filter(n => /^work-[a-f\d-]{36}\.json$/.test(n)).map(name => ({ name, record: db.read(name) }))
  work.sort((a,b) => a.record.triggeredAt - b.record.triggeredAt)
  const loadLedger = () => db.read('session-recovery.json', { sessions: {}, archived: [] })
  for (const { name, record } of work) {
    if (!mounted() || record.instanceId === instanceId) continue
    let ledger = loadLedger()
    if (ledger.archived.includes(record.id)) { db.remove(name); continue }
    for (const [sessionId, attempt] of Object.entries(ledger.sessions)) {
      const elapsed = record.triggeredAt - attempt.at
      if (record.reason !== 'planned-restart' && attempt.instanceId === record.instanceId && elapsed >= 0 && elapsed <= 90000 &&
          !attempt.quarantined && !attempt.quarantineCleared) {
        attempt.quarantined = true
        db.put('session-recovery.json', ledger)
        db.log('session-quarantined', { sessionId, incident: record.id, elapsed }, now())
      }
    }
    const outcomes = []
    const goals = new Map(record.armedGoals.map(item => [item.sessionId, item]))
    const targets = new Map([...record.activeSessions, ...record.armedGoals].map(item => [item.sessionId, item]))
    for (const [sessionId, item] of targets) {
      if (!mounted()) return
      const goal = goals.get(sessionId)
      ledger = loadLedger()
      const attempt = Object.hasOwn(ledger.sessions, sessionId) ? ledger.sessions[sessionId] : null
      let outcome
      if (attempt?.quarantined) outcome = 'quarantined'
      else if (attempt?.incident === record.id) outcome = 'already-reserved'
      else if (!(goal ? config.autoResumeGoals : config.autoResumeInterruptedTurns)) outcome = 'disabled'
      else if (!eligible({ cwd: item.cwd }, { interactive: true }, config)) outcome = 'excluded'
      else {
        const saveAttempt = () => {
          Object.defineProperty(ledger.sessions, sessionId, { enumerable: true, writable: true, configurable: true,
            value: { incident: record.id, instanceId, at: now(), quarantined: false } })
          db.put('session-recovery.json', ledger)
        }
        try {
          saveAttempt()
          const found = await ctx.sessionController.resolveAgent(sessionId)
          if (!mounted()) return
          ledger = loadLedger()
          if (found.error) throw found.error
          const agent = found.agent
          const evidence = projection.stateOf(agent.session)
          if (agent.id !== sessionId || !eligible(agent.session.header, evidence, config)) outcome = 'excluded'
          else if (agent.status !== 'idle') outcome = 'busy'
          else if (evidence.turn !== item.turn || evidence.turnSeq !== item.turnSeq) outcome = 'turn-settled'
          else if (goal) {
            const service = ctx.get('goals'), live = service?.get(agent)
            if (live?.id !== goal.id || live.revision !== goal.revision || live.phase !== 'active' || live.activation !== 'disarmed') outcome = 'goal-changed'
            else {
              saveAttempt()
              service.resume(agent, { id: goal.id, revision: goal.revision })
              outcome = 'goal-resumed'
            }
          } else if (evidence.userTurn && (evidence.ending === 'interrupted' ||
              (evidence.ending === 'disposed' && evidence.endedAt >= record.triggeredAt &&
               db.read('host-stop.json')?.incident === record.id))) {
            saveAttempt()
            agent.followup(message({ source: { kind: 'user', rpcId: 'watchdog-' + record.id },
              content: [{ type: 'text', text: record.reason === 'planned-restart' && config.continuePrompt === defaults.continuePrompt
                ? '桌面端已按计划重启。请先核对工具、文件和外部操作的实际状态，再继续未完成的任务。' : config.continuePrompt }] }))
            outcome = 'followup'
          } else outcome = 'turn-settled'
        } catch (err) {
          outcome = 'failed'
          db.log('session-recovery-error', { sessionId, error: String(err.message) })
        }
        if (outcome === 'goal-resumed' || outcome === 'followup') {
          db.log('session-resumed', { sessionId, incident: record.id, outcome, reason: record.reason }, now())
        } else if (outcome !== 'failed') {
          delete ledger.sessions[sessionId]
          db.put('session-recovery.json', ledger)
        }
      }
      outcomes.push({ sessionId, outcome })
    }
    // A torn final append is ignored on read. Replay checks its incident id.
    if (!db.recent('recovery-history.jsonl', 2).some(row => row.id === record.id)) {
      db.append('recovery-history.jsonl', { ...record, outcomes, finishedAt: now() })
    }
    ledger = loadLedger()
    ledger.archived = [...ledger.archived.slice(-63), record.id]
    db.put('session-recovery.json', ledger)
    db.remove(name)
  }
}
