import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readCrashReport, store } from '../lib/store.mjs'

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-store-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('readCrashReport bounds reads, validates uint32 PIDs and requires a complete native header', t => {
  const dir = directory(t), name = 'sample.log'
  const empty = { shellPid: null, phase: null, source: null }
  const parse = header => {
    fs.writeFileSync(path.join(dir, name), header)
    return readCrashReport(dir, name)
  }
  assert.deepEqual(readCrashReport(dir, name), empty)
  const header = 'dsh desktop crash report\r\ntime: 2026-12-08T13:31:43.998Z\r\nsource: main\r\nphase: startup\r\n'
  assert.deepEqual(parse(header + 'shell pid: 4294967295\r\n'), { shellPid: 0xffffffff, source: 'main', phase: 'startup' })
  for (const pid of ['0', '01', '-1', '2.5', '4294967296', '9007199254740993']) {
    assert.equal(parse(header + 'shell pid: ' + pid).shellPid, null)
  }
  assert.deepEqual(parse('source: main\nshell pid: 42'), empty)
  assert.deepEqual(parse(header + 'x'.repeat(4096) + '\nshell pid: 42'), empty)
  assert.deepEqual(parse(header + 'x'.repeat(4096 - header.length - 12) + '\nshell pid: 42949672960'), empty)
})

test('Windows put, move and read retry transient locks synchronously and preserve the previous target', t => {
  const dir = directory(t), waits = [], io = { ...fs }
  const db = store(dir, { io, platform: 'win32', sleep: ms => waits.push(ms) })
  db.put('state', { value: 1 })
  assert.deepEqual(waits, [])
  let failures = ['EPERM', 'EACCES']
  io.renameSync = (from, to) => {
    if (failures.length) {
      assert.deepEqual(db.read('state'), { value: 1 })
      throw Object.assign(new Error(), { code: failures.shift() })
    }
    fs.renameSync(from, to)
  }
  db.put('state', { value: 2 })
  assert.deepEqual(waits.splice(0), [5, 10])
  let moved = false, read = false
  io.renameSync = (...args) => {
    if (moved) return fs.renameSync(...args)
    moved = true
    throw Object.assign(new Error(), { code: 'EBUSY' })
  }
  io.readFileSync = (...args) => {
    if (read) return fs.readFileSync(...args)
    read = true
    throw Object.assign(new Error(), { code: 'EACCES' })
  }
  db.move('state', 'next')
  assert.deepEqual(db.read('next'), { value: 2 })
  assert.deepEqual(waits, [5, 5])
  assert.deepEqual(db.files(), ['next'])
})

test('a transient write failure after creation cannot publish a partial temp file', t => {
  const dir = directory(t), temps = [], waits = []
  const io = { ...fs, writeFileSync(file, data, options) {
    temps.push(file)
    if (temps.length > 1) return fs.writeFileSync(file, data, options)
    fs.writeFileSync(file, data.slice(0, 2), options)
    throw Object.assign(new Error(), { code: 'EBUSY' })
  } }
  const db = store(dir, { platform: 'win32', io, sleep: ms => waits.push(ms) })
  db.put('state', { complete: true })
  assert.deepEqual(db.read('state'), { complete: true })
  assert.deepEqual(db.files(), ['state'])
  assert.deepEqual(waits, [5])
  assert.notEqual(temps[0], temps[1])
})

test('persistent locks exhaust the Windows retry budget; other errors and platforms fail immediately', t => {
  const dir = directory(t)
  for (const [platform, code, expected] of [
    ['win32', 'EPERM', [5, 10, 20, 40, 80]], ['win32', 'ENOSPC', []], ['linux', 'EPERM', []]
  ]) {
    const waits = []
    const io = { ...fs, renameSync() { throw Object.assign(new Error(), { code }) } }
    const db = store(dir, { platform, io, sleep: ms => waits.push(ms) })
    assert.throws(() => db.put('state', {}), { code })
    assert.deepEqual(waits, expected)
    assert.deepEqual(db.files(), [])
  }
})
