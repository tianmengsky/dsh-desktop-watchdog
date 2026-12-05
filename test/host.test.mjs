import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { store } from '../lib/store.mjs'
import { cookieName, pruneCookies, registerHttp } from '../lib/http.mjs'
import { startHost } from '../lib/host.mjs'
import { defaults } from '../lib/sessions.mjs'
import { launch, guardianScript } from '../lib/windows.mjs'
import { launchTarget } from '../lib/launcher.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const web = { port: 43210, getOrigin: () => 'http://127.0.0.1:43210' }
const authority = '127.0.0.1:43210'
const current = 'dsh-auth-' + createHash('sha256').update(authority).digest('base64url')
const old = [1,2,3].map(p => cookieName('127.0.0.1:' + p))
function request(names) {
  return { headers: { host: authority, cookie: names.map(n => n + '=fake').join('; ') }, socket: { localPort: web.port } }
}
function dbFor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return store(dir)
}
test('real Node response merges stale expirations with explicit Set-Cookie without touching current auth', () => {
  const req = request([current, ...old]), res = new ServerResponse(req)
  pruneCookies(req, res, web)
  res.writeHead(303, { 'Set-Cookie': [current + '=new; HttpOnly', 'second=value'] })
  const raw = res.getHeader('Set-Cookie') || res._header
  const headers = String(raw)
  assert.ok(headers.includes(current + '=new'))
  assert.ok(headers.includes('second=value'))
  assert.ok(!headers.includes(current + '=;'))
  for (const name of old) assert.ok(headers.includes(name + '=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax'))
})
test('raw writeHead headers preserve a previously set active auth cookie', () => {
  const req = request([current, ...old]), res = new ServerResponse(req)
  pruneCookies(req, res, web)
  res.setHeader('Set-Cookie', current + '=new; HttpOnly')
  res.writeHead(200, ['Content-Type', 'text/plain'])
  assert.ok(res._header.includes(current + '=new'))
  for (const name of old) assert.ok(res._header.includes(name + '=;'))
})
test('unknown authority, duplicate cookies, and three or fewer names are left alone', () => {
  const cases = [request(old), request([current, ...old.slice(0,2), current])]
  const wrong = request([current, ...old]); wrong.headers.host = 'example.com'; cases.push(wrong)
  const absent = request([...old, cookieName('other')]); cases.push(absent)
  for (const req of cases) {
    const res = new ServerResponse(req)
    const original = res.writeHead
    pruneCookies(req, res, web); assert.equal(res.writeHead, original)
  }
})
test('Host route enforces Host auth and GET; status includes heartbeat, circuit, history and quarantine', async t => {
  const db = dbFor(t), server = new EventEmitter()
  let route, rejection
  const ctx = { webServer: { ...web, server, register(value) {
    if (value.path.endsWith('/status')) route = value
    return () => { if (route === value) route = null }
  } },
    connection: { requestRejection: () => rejection } }
  db.put('guardian.json', { pid: 101, heartbeatAt: Date.now() })
  db.put('session-recovery.json', { sessions: { bad: { quarantined: true } } })
  db.append('recovery-history.jsonl', { id: 'test' })
  const dispose = registerHttp(ctx, db, () => true)
  assert.equal(route.path, '/desktop-watchdog/status')
  const res = { code: 200, writeHead(code) { this.code = code }, setHeader() {}, end(body) { this.body = body } }
  rejection = 401; await route.handler({ method: 'GET' }, res); assert.equal(res.code, 401)
  rejection = undefined; await route.handler({ method: 'POST' }, res); assert.equal(res.code, 405)
  await route.handler({ method: 'GET' }, res)
  const result = JSON.parse(res.body)
  assert.equal(result.guardian.fresh && result.guardian.alive, true)
  assert.equal(result.history[0].id, 'test')
  assert.deepEqual(result.quarantined, ['bad'])
  assert.equal(result.circuit.open, false)
  dispose(); assert.equal(route, null); assert.equal(server.listenerCount('request'), 0)
})
test('Host lifecycle writes initial state, starts mock guardian, handles normal shutdown and HMR cleanup', async t => {
  const db = dbFor(t), proc = new EventEmitter(), launches = []
  const ctx = new EventEmitter()
  Object.assign(ctx, { agents: { list: () => [] }, webServer: web })
  const dispose = startHost(ctx, defaults, db, {}, { instanceId: 'live', shellPid: 10, hostPid: 11 },
    { now: Date.now, alive: () => false, launch: async mode => launches.push(mode), proc })
  try {
    assert.equal(db.read('host-state.json').gracefulShutdown, false)
    assert.deepEqual(launches, ['guardian'])
    proc.emit('message', { type: 'shutdown' })
    assert.equal(db.read('host-state.json').gracefulShutdown, true)
  } finally { await dispose() }
  assert.equal(proc.listenerCount('exit'), 0)
})
test('unexpected parent disconnect survives Cordis disposal and a subsequent clean exit code', async t => {
  const db = dbFor(t), proc = new EventEmitter(), ctx = new EventEmitter()
  Object.assign(ctx, { agents: { list: () => [] }, webServer: web })
  const dispose = startHost(ctx, defaults, db, {}, { instanceId: 'live', shellPid: 10, hostPid: 11 },
    { now: Date.now, alive: () => false, launch: async () => {}, proc })
  proc.emit('disconnect'); proc.emit('exit', 0); await dispose()
  assert.equal(db.read('host-state.json').gracefulShutdown, false)
})
test('both short-lived relay paths use two detached hidden spawns with the correct target arguments', async () => {
  const exe = 'D:/mock/DeepSeek Harness.exe'
  for (const mode of ['shell', 'guardian']) {
    const calls = []
    let unrefs = 0
    const start = (file, args, options) => {
      const child = new EventEmitter()
      child.unref = () => { unrefs++ }
      calls.push({file, args, options})
      queueMicrotask(() => { child.emit('spawn'); child.emit('exit', 0) })
      return child
    }
    await launch(mode, start, exe); await launchTarget(mode, exe, start)
    assert.equal(unrefs, 2)
    for (const call of calls) {
      assert.equal(call.file, exe); assert.equal(call.options.stdio, 'ignore')
      assert.ok(call.options.detached && call.options.windowsHide)
    }
    assert.ok(calls[0].args[0].endsWith('launcher.mjs')); assert.equal(calls[0].args[1], mode)
    assert.equal(calls[0].options.env.ELECTRON_RUN_AS_NODE, '1')
    assert.deepEqual(calls[1].args, mode === 'shell' ? [] : [guardianScript])
    assert.equal(calls[1].options.env.ELECTRON_RUN_AS_NODE, mode === 'shell' ? undefined : '1')
  }
})
test('shipping Windows identity predicate checks image, process birth and guardian command on a mock process', { skip: process.platform !== 'win32' }, () => {
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const out = execFileSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'test/identity.ps1')],
    { windowsHide: true, timeout: 8000, encoding: 'utf8' })
  assert.match(out, /predicate passed/)
})
test('bundle exports, localized single-image detail documents and built-in-only guardian dependency graph', () => {
  const load = p => fs.readFileSync(path.join(root,p), 'utf8')
  const pkg = JSON.parse(load('package.json'))
  assert.equal(pkg.dependencies, undefined); assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(load('cordis.patch.yml').includes('name: ' + pkg.name))
  for (const loc of ['en','en-US','zh','zh-CN']) {
    const { meta } = JSON.parse(load('locale/' + loc + '.json'))
    const image = /^!\[[^\]]+\]\(([\w.-]+\.svg)\)$/.exec(load(meta.detail).trim())
    assert.ok(meta.title && meta.description && image)
    assert.match(load('docs/' + image[1]), /viewBox="0 0 640 300"/)
  }
  assert.match(load(pkg.exports['./icon']), /viewBox="0 0 36 36"/)
  const visited = new Set()
  function visit(file) {
    if (visited.has(file)) return
    visited.add(file)
    for (const match of load(file).matchAll(/from ['"]([^'"]+)['"]/g)) {
      if (match[1].startsWith('node:')) continue
      assert.match(match[1], /^\.\.?\//)
      const relative = path.join(path.dirname(file), match[1])
      assert.ok(!relative.startsWith('..'))
      visit(relative)
    }
  }
  visit('lib/guardian.mjs'); visit('lib/launcher.mjs')
})
