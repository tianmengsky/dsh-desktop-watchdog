import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { defaults } from '../lib/sessions.mjs'

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
function harness() {
  let definition, next = 0, index = 0, mounted = false, localeChanged, now = 0, language = 'zh-CN'
  let dictionary
  const states = [], refs = [], effects = [], disposal = [], requests = [], intervals = new Map(), timeouts = new Map()
  const waiters = new Set(), slots = new Map()
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const cursor = index++
      if (!mounted) states[cursor] = initial
      return [states[cursor], next => { states[cursor] = typeof next === 'function' ? next(states[cursor]) : next }]
    },
    useRef(initial) {
      const cursor = index++
      if (!mounted) refs[cursor] = { current: initial }
      return refs[cursor]
    },
    useEffect(effect) { if (!mounted) effects.push(effect) },
    useSyncExternalStore(subscribe, snapshot) {
      if (!mounted) effects.push(() => subscribe(() => { localeChanged = true }))
      return snapshot()
    }
  }
  const live = {
    state: 'watching',
    host: { hostPid: 10, shellPid: 9, webPort: 43210, activeSessionCount: 2, armedGoalCount: 1, heartbeatAt: Date.now() },
    guardian: { pid: 11, alive: true, fresh: true, restartProtocol: 1, heartbeatAt: Date.now() },
    uptimeMs: 2000, guardianUptimeMs: 1000, circuitBreaker: { open: false },
    stats: { guardianRescuedHost: 2, byCrashReport: 2, byMissingProcess: 0, hostRescuedGuardian: 0,
      guardianInitialLaunches: 1, resumedTurns: 1, resumedGoals: 0, quarantinedSessions: 0, circuitBreaks: 0, prunedCookies: 0 },
    config: { ...defaults, writable: true }, recentEvents: [], quarantinedSessions: []
  }
  const window = {
    __ModuleLoader__: { load(value) { definition = value } },
    performance: { now: () => now },
    setInterval(fn, ms) { const id = ++next; intervals.set(id, { fn, ms }); return id },
    clearInterval(id) { intervals.delete(id) },
    setTimeout(fn, ms) { const id = ++next; timeouts.set(id, { fn, ms }); return id },
    clearTimeout(id) { timeouts.delete(id) },
    fetch(url, options) {
      requests.push({ url, options })
      return new Promise(resolve => waiters.add(() => resolve({
        ok: true, json: async () => url.endsWith('/status') ? live : { ok: true }
      })))
    }
  }
  vm.runInNewContext(source, { window, AbortController, Intl, Date })
  assert.equal(definition.id, 'dsh-desktop-watchdog')
  const module = definition.factory(name => { assert.equal(name, 'react'); return React })
  const locale = {
    subscribe: fn => { localeChanged = fn; return () => { localeChanged = undefined } },
    getSnapshot: () => ({ active: language }),
    register(_id, data) { dictionary = data; return () => { dictionary = undefined } },
    bind: () => (key, vars = {}) => dictionary[language][key]?.replace(/\{(\w+)\}/g, (_, prop) => vars[prop]) ?? key
  }
  const services = {
    locale, slots: {
      inject(key, callback) {
        const remove = callback()
        return () => { assert.equal(typeof key, 'string'); remove() }
      },
      register(options, component) {
        slots.set(options.name, { options, component })
        return () => slots.delete(options.name)
      }
    }
  }
  module.apply({ get: key => services[key], effect: run => disposal.push(run()) })
  const section = slots.get('settings.section')
  const render = () => {
    index = 0
    const panel = section.component()
    const result = panel.type(panel.props)
    mounted = true
    return result
  }
  const mount = () => { render(); return effects.map(effect => effect()) }
  return {
    section, slots, intervals, timeouts, requests, mount, render, live,
    get localeSubscribed() { return typeof localeChanged === 'function' },
    language: name => { language = name },
    advance: ms => { now += ms },
    async resolve() {
      for (const resolve of waiters) resolve()
      waiters.clear()
      for (let i = 0; i < 8; i++) await Promise.resolve()
    },
    unload() { for (const off of disposal.reverse()) off() }
  }
}
function find(root, predicate) {
  if (!root || typeof root !== 'object') return undefined
  if (predicate(root)) return root
  for (const item of Array.isArray(root) ? root : root.children ?? []) {
    const found = find(item, predicate)
    if (found) return found
  }
}

test('module loader registers localized section and icon; mount polls every 3 s, unmount aborts and releases effects', async () => {
  const ui = harness()
  assert.equal(ui.section.options.id, 'desktop-watchdog')
  assert.equal(ui.section.options.order, 58)
  assert.equal(ui.section.options.label(), '桌面守护')
  ui.language('en-US')
  assert.equal(ui.section.options.label(), 'Desktop watchdog')
  const icon = ui.slots.get('settings.section.icon')
  assert.equal(icon.options.id, ui.section.options.id)
  assert.equal(icon.component({ size: 18 }).props.width, 18)
  assert.equal(icon.component({}).props.stroke, 'currentColor')
  const cleanup = ui.mount()
  assert.ok(ui.localeSubscribed)
  assert.equal(ui.requests[0].url, '/desktop-watchdog/status')
  const timer = [...ui.intervals.values()][0]
  assert.equal(timer.ms, 3000)
  await ui.resolve()
  timer.fn()
  assert.equal(ui.requests.length, 2)
  for (const off of cleanup) off()
  assert.equal(ui.intervals.size, 0)
  assert.equal(ui.localeSubscribed, false)
  assert.equal(ui.requests[1].options.signal.aborted, true)
  timer.fn()
  assert.equal(ui.requests.length, 2)
  ui.unload()
  assert.equal(ui.slots.size, 0)
})

test('only two trusted restart clicks within the 4-second window submit; unmount cancels pending POST', async () => {
  const ui = harness(), cleanup = ui.mount()
  await ui.resolve()
  const button = () => find(ui.render(), node => node.type === 'button' && /重启/.test(node.children[0]))
  button().props.onClick({ isTrusted: false })
  assert.equal(ui.timeouts.size, 0)
  button().props.onClick({ isTrusted: true })
  assert.match(button().children[0], /2 个运行/)
  assert.equal([...ui.timeouts.values()][0].ms, 4000)
  assert.equal(ui.requests.length, 1)
  ui.advance(4001)
  button().props.onClick({ isTrusted: true })
  assert.equal(ui.requests.length, 1)
  ui.advance(999)
  button().props.onClick({ isTrusted: true })
  assert.equal(ui.requests.length, 2)
  const { url, options } = ui.requests[1]
  assert.equal(url, '/desktop-watchdog/action')
  assert.equal(options.headers['X-DSH-Watchdog-Confirm'], 'clean-restart')
  assert.deepEqual(JSON.parse(options.body), { action: 'clean-restart', resumeActive: false })
  for (const off of cleanup) off()
  assert.equal(ui.timeouts.size, 0)
  assert.equal(options.signal.aborted, true)
  await ui.resolve()
  ui.unload()
})

test('timeline renders both startup retry reasons and guardian upgrade versions in both locales', async () => {
  const ui = harness()
  ui.live.recentEvents = [
    { event: 'launch-retry', reason: 'startup-crash' },
    { event: 'launch-retry', reason: 'handoff-timeout' },
    { event: 'guardian-upgraded', from: '0.2.0', to: '0.2.1' }
  ]
  const cleanup = ui.mount()
  await ui.resolve()
  for (const [locale, expected] of [
    ['zh-CN', ['启动未完成，重试拉起 · 启动阶段崩溃', '启动未完成，重试拉起 · 启动接管超时', '保镖已热升级 · 0.2.0 → 0.2.1']],
    ['en-US', ['Startup incomplete, retrying launch · Crashed during startup',
      'Startup incomplete, retrying launch · Startup handoff timed out', 'Guardian upgraded · 0.2.0 → 0.2.1']]
  ]) {
    ui.language(locale)
    const list = find(ui.render(), node => node.type === 'ol')
    const labels = Array.from(list.children[0], row => row.children[0].children.join(''))
    assert.deepEqual(labels, expected)
  }
  for (const off of cleanup) off()
  ui.unload()
})
