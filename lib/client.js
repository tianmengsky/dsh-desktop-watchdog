window.__ModuleLoader__.load({
  id: 'dsh-desktop-watchdog',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const id = 'desktop-watchdog'
    const path = '/desktop-watchdog/'
    const fields = ['enabled', 'autoRestart', 'autoResumeInterruptedTurns', 'autoResumeGoals']
    const en = {
      nav: 'Desktop watchdog', loading: 'Checking watchdog status…', unreachable: 'Could not refresh status',
      watching: 'Two-way protection active', paused: 'Protection paused', reconnecting: 'Guardian reconnecting',
      circuit: 'Circuit breaker open', restartPending: 'Desktop restart requested', refresh: 'Refresh',
      restart: 'Restart Desktop', confirmRestart: 'Confirm restart ({count} active sessions)',
      confirmHelp: 'Confirm within 4 seconds. Running turns and armed goals will stay stopped after restart.',
      recovering: 'Recovering Desktop', handoff: 'Waiting for Desktop Host', restartDisabled: 'Automatic restart paused', operationFailed: 'Action failed',
      restartReady: 'Restart requested. This window will close.', restartUnavailable: 'Waiting for the guardian upgrade before Desktop can restart.',
      restartFailure: 'The guardian reported a planned restart failure.',
      respawn: 'Start guardian', started: 'Guardian launch requested.', alreadyRunning: 'Guardian is running or starting.',
      reset: 'Reset breaker and release quarantines', resetDone: 'Breakers reset. Released {count} quarantined sessions.',
      host: 'DSH Host', guardian: 'Guardian', shellPid: 'Shell PID', hostPid: 'Host PID', guardianPid: 'PID',
      port: 'Web port', uptime: 'Uptime', heartbeat: 'Heartbeat', ago: '{time} ago', active: 'Active sessions', armed: 'Armed goals',
      statistics: 'Rescue statistics', savedHost: 'Guardian rescued DSH', savedGuardian: 'DSH rescued guardian',
      resumed: 'Tasks resumed', protected: 'Safety interventions',
      hostDetail: '{reports} reports · {missing} missing processes', guardianDetail: '{initial} routine starts',
      resumesDetail: '{turns} turns · {goals} goals', protectionDetail: '{quarantines} quarantines · {breaks} breaker trips · {cookies} expired cookies',
      config: 'Protection settings', enabled: 'Enable Desktop watchdog', autoRestart: 'Restart DSH after a crash',
      autoResumeInterruptedTurns: 'Resume interrupted interactive turns', autoResumeGoals: 'Re-arm active goals',
      maxRestarts: 'Maximum restarts in five minutes', exclusions: 'Exclude workspace paths (one fragment per line)',
      prompt: 'Continuation prompt', save: 'Save settings', undo: 'Discard changes', dirty: 'Unsaved changes',
      saved: 'Settings saved.', readOnly: 'This profile does not expose a writable configuration entry.',
      timeline: 'Recent watchdog events', empty: 'No watchdog events yet.', quarantine: '{count} quarantined sessions',
      release: 'Release isolation and reset breakers', skipped: 'Skipped', noTargets: 'No sessions to resume.',
      'crash-detected': 'Desktop crash detected', 'shell-launched': 'Desktop relaunched',
      'guardian-respawned': 'Guardian relaunched', 'circuit-open': 'Global circuit breaker opened',
      'stable-reset': 'Crash counter cleared after stable operation', 'session-quarantined': 'Session quarantined',
      'breakers-reset': 'Breakers reset manually', 'planned-restart-launched': 'Planned Desktop restart',
      'planned-restart-failed': 'Planned restart failed', recovery: 'Session recovery',
      'guardian-error': 'Guardian error', 'host-error': 'Host error', 'session-recovery-error': 'Session recovery error',
      'session-resumed': 'Session resumed', 'launch-retry': 'Startup incomplete, retrying launch',
      'startup-crash': 'Crashed during startup', 'handoff-timeout': 'Startup handoff timed out',
      'guardian-upgraded': 'Guardian upgraded',
      'crash-report': 'Crash report', 'host-exited': 'Host disappeared', 'shell-exited': 'Desktop shell disappeared',
      'heartbeat-timeout': 'Heartbeat timed out', 'process-exited': 'Guardian process exited', 'missing-record': 'Guardian record missing',
      'planned-restart': 'Planned restart', followup: 'Turn resumed', 'goal-resumed': 'Goal re-armed',
      quarantined: 'Quarantined', disabled: 'Disabled by policy', excluded: 'Excluded session', busy: 'Already active',
      'turn-settled': 'Turn already settled', 'goal-changed': 'Goal changed', 'already-reserved': 'Already attempted', failed: 'Failed'
    }
    const zh = {
      nav: '桌面守护', loading: '正在检查守护状态…', unreachable: '无法刷新守护状态',
      watching: '双向守护运行中', paused: '守护已暂停', reconnecting: '保镖重连中', circuit: '全局熔断保护中',
      restartPending: '正在准备重启桌面端', refresh: '刷新', restart: '干净重启桌面端',
      confirmRestart: '确认重启（当前 {count} 个运行中会话）', restartReady: '已请求重启，当前窗口即将关闭。',
      confirmHelp: '请在 4 秒内再次确认。重启后，运行中的回合和已武装的目标会暂停，等待你手动恢复。',
      recovering: '正在恢复桌面端', handoff: '等待桌面宿主接管', restartDisabled: '自动重启已暂停', operationFailed: '操作失败',
      restartUnavailable: '保镖升级完成后即可使用干净重启。', restartFailure: '保镖报告计划内重启失败。',
      respawn: '拉起保镖', started: '已请求拉起保镖。', alreadyRunning: '保镖正在运行或启动。',
      reset: '解除熔断与全部隔离', resetDone: '已重置熔断，并解除 {count} 个会话的隔离。',
      host: 'DSH 宿主', guardian: 'Guardian 保镖', shellPid: '外壳 PID', hostPid: 'Host PID', guardianPid: 'PID', port: '端口',
      uptime: '在线时长', heartbeat: '心跳', ago: '{time}前', active: '活跃会话', armed: '已武装目标',
      statistics: '双向互守统计', savedHost: '保镖救活 DSH', savedGuardian: 'DSH 救活保镖',
      resumed: '自动续跑任务', protected: '安全防线拦截',
      hostDetail: '报告 {reports} 次 · 进程消失 {missing} 次', guardianDetail: '随宿主启动 {initial} 次',
      resumesDetail: '回合 {turns} 次 · Goal {goals} 次', protectionDetail: '隔离 {quarantines} 次 · 熔断 {breaks} 次 · 旧 Cookie {cookies} 个',
      config: '守护策略', enabled: '启用桌面守护', autoRestart: '崩溃时自动重启 DSH',
      autoResumeInterruptedTurns: '自动续跑中断的真人对话', autoResumeGoals: '自动恢复已武装的 Goal',
      maxRestarts: '5 分钟窗口最大重启次数', exclusions: '排除工作目录匹配词（每行一个）', prompt: '自定义续跑提示词',
      save: '保存设置', undo: '撤销', dirty: '未保存更改', saved: '设置已保存。', readOnly: '当前 profile 未提供可写配置。',
      timeline: '最近守护时间线', empty: '还没有守护事件。', quarantine: '{count} 个会话已隔离',
      release: '解除隔离并重置熔断', skipped: '已跳过', noTargets: '没有需要续跑的会话。',
      'crash-detected': '检测到桌面崩溃', 'shell-launched': '桌面端已拉起', 'guardian-respawned': '保镖已补拉',
      'circuit-open': '触发全局熔断', 'stable-reset': '稳定运行后清零崩溃次数', 'session-quarantined': '会话触发隔离',
      'breakers-reset': '手动重置熔断', 'planned-restart-launched': '完成计划内桌面重启', 'planned-restart-failed': '计划内重启失败',
      recovery: '会话恢复', 'crash-report': '崩溃报告', 'host-exited': 'Host 进程消失', 'shell-exited': '桌面外壳进程消失',
      'guardian-error': '保镖错误', 'host-error': '宿主错误', 'session-recovery-error': '会话恢复错误',
      'session-resumed': '会话已续跑', 'launch-retry': '启动未完成，重试拉起',
      'startup-crash': '启动阶段崩溃', 'handoff-timeout': '启动接管超时', 'guardian-upgraded': '保镖已热升级',
      'heartbeat-timeout': '心跳超时', 'process-exited': '保镖进程已退出', 'missing-record': '无保镖记录', 'planned-restart': '计划内重启',
      followup: '回合已续跑', 'goal-resumed': 'Goal 已恢复武装', quarantined: '已隔离', disabled: '策略已关闭',
      excluded: '已排除会话', busy: '已有任务运行', 'turn-settled': '该回合已结束', 'goal-changed': 'Goal 已变更',
      'already-reserved': '已尝试', failed: '失败'
    }

    const css = [
      '.dw-panel{display:grid;gap:14px;max-width:860px;color:var(--dsw-alias-label-primary);container-type:inline-size}',
      '.dw-panel :where(h2,h3,p,dl,ol){margin:0}.dw-panel h2{font-size:15px;font-weight:650}.dw-panel h3{font-size:13px;font-weight:600}',
      '.dw-card,.dw-cell{min-width:0;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:14px;background:var(--dsw-alias-bg-layer-1)}',
      '.dw-card{display:grid;gap:12px}.dw-cell{display:grid;gap:6px;padding:10px 12px}.dw-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}',
      '.dw-flex{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px}.dw-actions{display:flex;flex-wrap:wrap;gap:6px}',
      '.dw-muted,.dw-panel dt{color:var(--dsw-alias-label-tertiary);font-size:12px}.dw-panel dd{margin:0;font-variant-numeric:tabular-nums}',
      '.dw-cell dl{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 8px;font-size:12px}.dw-cell dd{text-align:right}',
      '.dw-stat{font-size:25px;font-weight:650;font-variant-numeric:tabular-nums;line-height:1.15}',
      '.dw-chip{border-radius:999px;padding:4px 9px;border:1px solid currentColor;font-size:12px;font-weight:600}',
      '.dw-green{color:var(--dsw-alias-state-success-primary,var(--dsw-alias-label-primary))}',
      '.dw-yellow{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary))}',
      '.dw-red{color:var(--dsw-alias-label-error,var(--dsw-alias-state-error-primary))}',
      '.dw-gray{color:var(--dsw-alias-label-tertiary)}',
      '.dw-panel :where(button,textarea,input[type=number]){font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:6px;padding:5px 8px}',
      '.dw-panel button{cursor:pointer}.dw-panel button:disabled{opacity:.48;cursor:default}',
      '.dw-panel :where(button,textarea,input):focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}',
      '.dw-form,.dw-field{display:grid;gap:8px}.dw-form{border:0;margin:0;padding:0;min-width:0}.dw-field textarea{resize:vertical;min-height:44px;width:100%;box-sizing:border-box}',
      '.dw-switch{display:flex;align-items:center;gap:8px;font-size:13px}.dw-panel input[type=number]{width:5em}',
      '.dw-event-list{list-style:none;padding:0}.dw-event{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;padding:8px 0;border-top:1px solid var(--dsw-alias-border-l2);font-size:13px;overflow-wrap:anywhere}',
      '.dw-event ul{grid-column:1/-1;margin:2px 0;padding-inline-start:18px}.dw-event time{white-space:nowrap;align-self:start}',
      '.dw-feedback{font-size:13px;overflow-wrap:anywhere}.dw-confirm{font-weight:650}',
      '@container (max-width:470px){.dw-grid{grid-template-columns:minmax(0,1fr)}.dw-event{grid-template-columns:1fr}}'
    ].join('\n')

    async function call(resource, signal, data, confirmed = false) {
      const options = { signal, credentials: 'same-origin', cache: 'no-store' }
      if (data !== undefined) Object.assign(options, {
        method: 'POST', headers: { 'Content-Type': 'application/json',
          ...(confirmed && { 'X-DSH-Watchdog-Confirm': 'clean-restart' }) },
        body: JSON.stringify(data)
      })
      const response = await window.fetch(path + resource, options)
      const value = await response.json().catch(() => null)
      if (!response.ok || !value) throw new Error(value?.error || 'HTTP ' + response.status)
      return value
    }

    const duration = (ms, locale) => {
      if (!Number.isFinite(ms)) return '—'
      const seconds = Math.max(0, Math.floor(ms / 1000))
      const [amount, unit] = seconds >= 86400 ? [Math.floor(seconds / 86400), 'day'] :
        seconds >= 3600 ? [Math.floor(seconds / 3600), 'hour'] :
        seconds >= 60 ? [Math.floor(seconds / 60), 'minute'] : [seconds, 'second']
      return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short' }).format(amount)
    }
    const shown = value => value ?? '—'

    function Panel({ locale, t }) {
      const { useEffect, useRef, useState, useSyncExternalStore } = React
      const language = useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot().active)
      const [data, setData] = useState(null)
      const [fault, setFault] = useState('')
      const [changes, setChanges] = useState({})
      const [receipt, setReceipt] = useState(null)
      const [busy, setBusy] = useState(false)
      const [armed, setArmed] = useState(false)
      const [restarting, setRestarting] = useState(false)
      const network = useRef(null), confirmation = useRef(0), busyRef = useRef(false)
      const restartDeadline = useRef(0), confirmUntil = useRef(0)

      useEffect(() => {
        const run = { life: new AbortController(), poll: null, request: null }
        network.current = run
        run.refresh = async (replace = false) => {
          if (run.life.signal.aborted || (run.poll && !replace)) return
          run.poll?.abort()
          const request = new AbortController()
          run.poll = request
          try {
            const value = await call('status', request.signal)
            if (!request.signal.aborted && !run.life.signal.aborted) {
              setData(value)
              setFault('')
              if (value.supervisor?.reason === 'planned-restart' && value.supervisor.phase === 'failed' &&
                  value.supervisor.generation === value.host?.generation) {
                restartDeadline.current = 0
                setRestarting(false)
                setReceipt({ key: 'restartFailure', error: true })
              }
              if (restartDeadline.current && Date.now() >= restartDeadline.current && !value.restartPending) {
                restartDeadline.current = 0
                setRestarting(false)
              }
            }
          } catch (error) {
            if (!request.signal.aborted && !run.life.signal.aborted) setFault(error.message)
          } finally {
            if (run.poll === request) run.poll = null
          }
        }
        void run.refresh()
        const timer = window.setInterval(run.refresh, 3000)
        return () => {
          window.clearInterval(timer)
          window.clearTimeout(confirmation.current)
          run.poll?.abort()
          run.request?.abort()
          run.life.abort()
          network.current = null
        }
      }, [])

      const date = ms => Number.isFinite(ms)
        ? new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'medium' }).format(ms) : '—'
      const ago = ms => Number.isFinite(ms) ? t('ago', { time: duration(Date.now() - ms, language) }) : '—'
      const put = (key, value) => {
        setReceipt(null)
        setChanges(old => {
          const next = { ...old }
          const saved = data.config[key]
          const original = Array.isArray(saved) ? saved.join('\n') : typeof saved === 'number' ? String(saved) : saved
          if (value === original) delete next[key]
          else next[key] = value
          return next
        })
      }

      async function mutate(resource, body, notice, confirmed = false) {
        const run = network.current
        if (!run || busyRef.current || restarting) return
        busyRef.current = true
        setBusy(true)
        setReceipt(null)
        const request = new AbortController()
        run.request = request
        try {
          const value = await call(resource, request.signal, body, confirmed)
          if (run.life.signal.aborted) return
          if (resource === 'config') {
            setChanges({})
            setData(old => old && { ...old, config: value.config })
          }
          if (confirmed) {
            restartDeadline.current = Date.now() + 22000
            setRestarting(true)
          }
          setReceipt(notice(value))
          void run.refresh(true)
        } catch (error) {
          if (!run.life.signal.aborted) setReceipt({ key: 'operationFailed', message: error.message, error: true })
        } finally {
          busyRef.current = false
          if (!run.life.signal.aborted) setBusy(false)
        }
      }

      function restart(event) {
        if (!event.isTrusted && !event.nativeEvent?.isTrusted) return
        if (window.performance.now() >= confirmUntil.current) {
          window.clearTimeout(confirmation.current)
          confirmUntil.current = window.performance.now() + 4000
          setArmed(true)
          confirmation.current = window.setTimeout(() => { confirmUntil.current = 0; setArmed(false) }, 4000)
          return
        }
        window.clearTimeout(confirmation.current)
        confirmUntil.current = 0
        setArmed(false)
        void mutate('action', { action: 'clean-restart', resumeActive: false }, () => ({ key: 'restartReady' }), true)
      }

      const button = (text, onClick, disabled, className) => h('button', { type: 'button', onClick, disabled, className }, text)
      const retry = button(t('refresh'), () => network.current?.refresh(true))
      if (!data) return h('div', { className: 'dw-panel' }, h('style', null, css),
        h('section', { className: 'dw-card' }, h('div', { className: 'dw-flex' }, h('h2', null, t('nav')), retry),
          h('p', { role: fault ? 'alert' : 'status' }, fault ? t('unreachable') + ' · ' + fault : t('loading'))))

      const { host, guardian, stats, config } = data
      const online = guardian?.alive && guardian.fresh
      const active = host?.activeSessionCount ?? host?.activeSessions?.length ?? 0
      const scheduled = restarting || data.restartPending
      const canRestart = online && guardian.restartProtocol === 1 && config.enabled && !host?.gracefulShutdown
      const [badge, tone] = scheduled ? ['restartPending', 'yellow'] : data.circuitBreaker?.open ? ['circuit', 'red'] :
        data.state === 'paused' || config.enabled === false ? ['paused', 'gray'] :
        !online || fault ? ['reconnecting', 'yellow'] : data.state === 'handoff' ? ['handoff', 'yellow'] :
        config.autoRestart === false ? ['restartDisabled', 'gray'] :
        data.state === 'watching' ? ['watching', 'green'] : ['recovering', 'yellow']
      const locked = busy || scheduled || Boolean(fault)
      const reset = () => mutate('action', { action: 'reset-breakers' }, val => ({ key: 'resetDone', args: { count: val.cleared } }))
      const info = (title, items) => h('section', { className: 'dw-cell' }, h('h3', null, t(title)),
        h('dl', null, items.flatMap(([label, value]) => [
          h('dt', { key: label }, t(label)), h('dd', { key: label + '-value' }, shown(value))
        ])))
      const tile = (title, count, detail, args, at) => h('section', { className: 'dw-cell' }, h('h3', null, t(title)),
        h('div', { className: 'dw-stat' }, count), h('p', { className: 'dw-muted' }, t(detail, args)),
        h('time', { className: 'dw-muted', dateTime: at ? new Date(at).toISOString() : undefined }, date(at)))
      const value = key => Object.hasOwn(changes, key) ? changes[key] : config[key]
      const draftExclusions = Object.hasOwn(changes, 'excludeCwdPatterns') ? changes.excludeCwdPatterns : (config.excludeCwdPatterns || []).join('\n')
      const dirty = Object.keys(changes).length > 0
      const count = Number(value('maxRestartsInWindow'))
      const valid = !Object.hasOwn(changes, 'maxRestartsInWindow') || (Number.isInteger(count) && count >= 1 && count <= 20)
      function submit(event) {
        event.preventDefault()
        if (!dirty || !valid || locked || !config.writable) return
        const patch = { ...changes }
        if (Object.hasOwn(patch, 'maxRestartsInWindow')) patch.maxRestartsInWindow = Number(patch.maxRestartsInWindow)
        if (Object.hasOwn(patch, 'excludeCwdPatterns')) patch.excludeCwdPatterns = patch.excludeCwdPatterns.split(/\r?\n/).map(x => x.trim()).filter(Boolean)
        void mutate('config', patch, () => ({ key: 'saved' }))
      }

      const latest = (data.recentEvents || []).map((row, i) => h('li', {
        key: [row.event, row.id || row.incident, row.sessionId, row.at, i].join('/'), className: 'dw-event'
      }, h('span', null, t(row.event), row.reason ? ' · ' + t(row.reason) : '', row.sessionId ? ' · ' + row.sessionId : '',
        row.outcome ? ' · ' + t(row.outcome) : '', row.error ? ' · ' + row.error : '',
        row.event === 'guardian-upgraded' && row.from && row.to ? ' · ' + row.from + ' → ' + row.to : ''),
      h('time', { className: 'dw-muted', dateTime: row.at ? new Date(row.at).toISOString() : undefined }, date(row.at)),
      row.event === 'recovery' && (row.outcomes?.length
        ? h('ul', null, row.outcomes.map(o => h('li', { key: o.sessionId }, o.sessionId + ' · ' + t(o.outcome))))
        : h('span', { className: 'dw-muted' }, t('noTargets')))))

      return h('div', { className: 'dw-panel' }, h('style', null, css),
        h('section', { className: 'dw-card', 'aria-label': t('nav') },
          h('div', { className: 'dw-flex' },
            h('span', { className: 'dw-chip dw-' + tone, role: 'status' }, t(badge)),
            h('div', { className: 'dw-actions' }, retry,
              config.enabled && !guardian?.alive && button(t('respawn'), () => mutate('action', { action: 'respawn-guardian' },
                val => ({ key: val.status === 'launched' ? 'started' : 'alreadyRunning' })), locked),
              button(t(armed ? 'confirmRestart' : 'restart', { count: active }), restart, locked || !canRestart, armed ? 'dw-confirm dw-red' : undefined))),
          data.circuitBreaker?.open && h('div', null, button(t('reset'), reset, locked)),
          armed && h('p', { className: 'dw-muted', role: 'status' }, t('confirmHelp')),
          online && guardian.restartProtocol !== 1 && h('p', { className: 'dw-muted' }, t('restartUnavailable')),
          fault && !scheduled && h('p', { className: 'dw-feedback dw-red', role: 'alert' }, t('unreachable') + ' · ' + fault),
          receipt && h('p', { className: 'dw-feedback' + (receipt.error ? ' dw-red' : ''), role: receipt.error ? 'alert' : 'status' },
            t(receipt.key, receipt.args), receipt.message && ' · ' + receipt.message),
          h('div', { className: 'dw-grid' },
            info('host', [['shellPid', host?.shellPid], ['hostPid', host?.hostPid], ['port', host?.webPort],
              ['uptime', duration(data.uptimeMs, language)], ['heartbeat', ago(host?.heartbeatAt)], ['active', active], ['armed', host?.armedGoalCount ?? host?.armedGoals?.length ?? 0]]),
            info('guardian', [['guardianPid', guardian?.pid], ['uptime', guardian?.alive ? duration(data.guardianUptimeMs, language) : '—'],
              ['heartbeat', ago(guardian?.heartbeatAt)]]))),
        h('section', { className: 'dw-card' }, h('h2', null, t('statistics')), h('div', { className: 'dw-grid' },
          tile('savedHost', stats.guardianRescuedHost, 'hostDetail', { reports: stats.byCrashReport, missing: stats.byMissingProcess }, stats.lastHostCrashAt),
          tile('savedGuardian', stats.hostRescuedGuardian, 'guardianDetail', { initial: stats.guardianInitialLaunches }, stats.lastGuardianRespawnAt),
          tile('resumed', stats.resumedTurns + stats.resumedGoals, 'resumesDetail', { turns: stats.resumedTurns, goals: stats.resumedGoals }, stats.lastResumedAt),
          tile('protected', stats.quarantinedSessions + stats.circuitBreaks + stats.prunedCookies, 'protectionDetail',
            { quarantines: stats.quarantinedSessions, breaks: stats.circuitBreaks, cookies: stats.prunedCookies }, stats.lastProtectionAt))),
        h('section', { className: 'dw-card' }, h('h2', null, t('config')),
          !config.writable && h('p', { className: 'dw-muted' }, t('readOnly')),
          h('form', { className: 'dw-form', onSubmit: submit },
            h('fieldset', { className: 'dw-form', disabled: !config.writable || locked },
              ...fields.map(key => h('label', { className: 'dw-switch', key }, h('input', { type: 'checkbox', role: 'switch', checked: Boolean(value(key)),
                onChange: e => put(key, e.target.checked) }), t(key))),
              h('label', { className: 'dw-flex' }, t('maxRestarts'), h('input', { type: 'number', min: 1, max: 20, step: 1,
                value: value('maxRestartsInWindow'), onChange: e => put('maxRestartsInWindow', e.target.value) })),
              h('label', { className: 'dw-field' }, t('exclusions'), h('textarea', { value: draftExclusions, rows: 2,
                onChange: e => put('excludeCwdPatterns', e.target.value) })),
              h('label', { className: 'dw-field' }, t('prompt'), h('textarea', { value: value('continuePrompt') || '', rows: 3,
                onChange: e => put('continuePrompt', e.target.value) }))),
            dirty && h('div', { className: 'dw-flex' }, h('span', { role: 'status' }, t('dirty')),
              h('div', { className: 'dw-actions' }, button(t('undo'), () => setChanges({}), busy || scheduled),
                h('button', { type: 'submit', disabled: locked || !valid || !config.writable }, t('save')))))),
        h('section', { className: 'dw-card' }, h('h2', null, t('timeline')),
          Boolean(data.quarantinedSessions?.length) && h('div', { className: 'dw-cell' },
            h('div', { className: 'dw-flex' }, h('span', null, t('quarantine', { count: data.quarantinedSessions.length })), button(t('release'), reset, locked)),
            h('div', { className: 'dw-muted', style: { overflowWrap: 'anywhere' } }, data.quarantinedSessions.join(' · '))),
          latest.length ? h('ol', { className: 'dw-event-list' }, latest) : h('p', { className: 'dw-muted' }, t('empty'))))
    }

    function Icon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 36 36', 'aria-hidden': true, fill: 'none', stroke: 'currentColor',
        strokeWidth: 2.3, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: 'M7 9 18 5l11 4v9c0 6-5 10-11 13C12 28 7 24 7 18Z' }),
      h('path', { d: 'M10 18h4l2-5 4 10 2-5h4' }))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const slots = ctx.get('slots'), locale = ctx.get('locale')
        const t = locale.bind(id)
        ctx.effect(() => locale.register(id, { en, zh, 'zh-CN': zh, 'en-US': en }))
        ctx.effect(() => slots.inject('settings.section', () => slots.register(
          { name: 'settings.section', id, order: 58, locale: id, label: () => t('nav') }, () => h(Panel, { locale, t }))))
        ctx.effect(() => slots.inject('settings.section.icon', () => slots.register(
          { name: 'settings.section.icon', id, order: 58 }, Icon)))
      }
    }
  }
})
