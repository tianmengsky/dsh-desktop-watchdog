import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'

export function paths(env = process.env) {
  const home = path.resolve(env.DSH_HOME || path.join(os.homedir(), '.dsh'))
  return {
    dir: path.resolve(env.DSH_WATCHDOG_DIR || path.join(home, 'desktop-watchdog')),
    reports: env.DSH_WATCHDOG_CRASH_DIR || path.join(env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), '@deepseek-ai/dsh-desktop/logs'),
    lock: path.join(env.DSH_PROFILE_DIR || path.join(home, 'profiles/desktop'), 'lock')
  }
}

const delays = [5, 10, 20, 40, 80]
const sleeper = new Int32Array(new SharedArrayBuffer(4))

export function store(dir, { platform = process.platform, io = fs,
  sleep = ms => Atomics.wait(sleeper, 0, 0, ms) } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = name => path.join(dir, name)
  function retry(operation) {
    for (let i = 0; ; i++) {
      try { return operation() } catch (err) {
        if (platform !== 'win32' || i >= delays.length || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err
        sleep(delays[i])
      }
    }
  }
  const missing = (err, fallback) => {
    if (err.code === 'ENOENT') return fallback
    throw err
  }
  return {
    dir, file,
    read(name, fallback = null) {
      try { return JSON.parse(retry(() => io.readFileSync(file(name), 'utf8'))) }
      catch (err) { return missing(err, fallback) }
    },
    put(name, value) {
      const data = JSON.stringify(value) + '\n'
      const temp = retry(() => {
        const target = file('.' + name + '.' + randomUUID() + '.tmp')
        try { io.writeFileSync(target, data, { flag: 'wx', mode: 0o600, flush: true }) }
        catch (err) {
          if (err.code !== 'EEXIST') retry(() => io.rmSync(target, { force: true }))
          throw err
        }
        return target
      })
      try { retry(() => io.renameSync(temp, file(name))) }
      catch (err) { retry(() => io.rmSync(temp, { force: true })); throw err }
    },
    move(from, to) { retry(() => io.renameSync(file(from), file(to))) },
    remove(name) { fs.rmSync(file(name), { force: true }) },
    files() { return fs.readdirSync(dir) },
    append(name, record) {
      fs.appendFileSync(file(name), JSON.stringify(record) + '\n', { mode: 0o600, flush: true })
    },
    journalStamp(name) {
      try {
        const { ino, size, mtimeMs } = fs.statSync(file(name))
        return [ino, size, mtimeMs].join(':')
      } catch (err) { return missing(err, '') }
    },
    *journal(name) {
      let fd
      try { fd = fs.openSync(file(name), 'r') }
      catch (err) { if (err.code === 'ENOENT') return; throw err }
      try {
        const end = fs.fstatSync(fd).size
        const buffer = Buffer.alloc(65536)
        let carry = Buffer.alloc(0)
        for (let offset = 0; offset < end;) {
          const length = fs.readSync(fd, buffer, 0, Math.min(buffer.length, end - offset), offset)
          if (!length) break
          offset += length
          const chunk = Buffer.concat([carry, buffer.subarray(0, length)])
          let start = 0
          for (let next; (next = chunk.indexOf(10, start)) >= 0; start = next + 1) {
            const line = chunk.toString('utf8', start, next)
            let record
            try { record = JSON.parse(line) } catch { continue }
            if (record && typeof record === 'object') yield record
          }
          carry = chunk.subarray(start)
        }
      } finally { fs.closeSync(fd) }
    },
    recent(name, count = 12, accept = () => true) {
      let fd
      try {
        fd = fs.openSync(file(name), 'r')
        const end = fs.fstatSync(fd).size
        const size = Math.min(end, 256 * 1024)
        const buf = Buffer.alloc(size)
        fs.readSync(fd, buf, 0, size, end - size)
        const lines = buf.toString('utf8').trimEnd().split('\n')
        if (end > size) lines.shift()
        const rows = lines.flatMap(line => {
          try { const row = JSON.parse(line); return row && accept(row) ? [row] : [] } catch { return [] }
        }).slice(-count)
        if (rows.length === count || end <= size) return rows
        const older = []
        for (const row of this.journal(name)) {
          if (!accept(row)) continue
          if (older.length === count) older.shift()
          older.push(row)
        }
        return older
      } catch (err) { return missing(err, []) }
      finally { if (fd !== undefined) fs.closeSync(fd) }
    },
    log(event, detail = {}, at = Date.now()) {
      this.append('watchdog.log', { at, event, ...detail })
    }
  }
}

export function readCrashReport(dir, name) {
  const empty = { shellPid: null, phase: null, source: null }
  if (!name || name !== path.basename(name)) return empty
  try {
    const fd = fs.openSync(path.join(dir, name), 'r')
    try {
      const buffer = Buffer.alloc(4096)
      const size = fs.readSync(fd, buffer, 0, buffer.length, 0)
      let header = buffer.toString('utf8', 0, size)
      if (size === buffer.length) header = header.slice(0, Math.max(0, header.lastIndexOf('\n')))
      header = header.split(/\r?\n/, 10).join('\n')
      const pid = /^shell pid:[ \t]*([1-9]\d*)[ \t]*$/m.exec(header)
      const phase = /^phase:[ \t]*(\S+)[ \t]*$/m.exec(header)?.[1]
      const source = /^source:[ \t]*(\S+)[ \t]*$/m.exec(header)?.[1]
      if (!pid || !phase || !source) return empty
      const shellPid = Number(pid[1])
      return { shellPid: Number.isSafeInteger(shellPid) && shellPid <= 0xffffffff ? shellPid : null, phase, source }
    } finally { fs.closeSync(fd) }
  } catch { return empty }
}

export function crashReports(dir, since, consumed) {
  let files
  try { files = fs.readdirSync(dir, { withFileTypes: true }) }
  catch (err) { if (err.code === 'ENOENT') return []; throw err }
  return files.flatMap(file => {
    const m = /^crash-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3}Z)-(host|renderer|web-boot|main)\.log$/.exec(file.name)
    if (!m || !file.isFile() || consumed.includes(file.name)) return []
    const time = Date.parse(m[1] + ':' + m[2] + ':' + m[3] + '.' + m[4])
    return time >= since - 2000 ? [{ name: file.name, time }] : []
  }).sort((a, b) => a.time - b.time)
}

export function profileFree(file, alive) {
  try {
    if (!fs.lstatSync(file).isFile()) return false
    const owner = fs.readFileSync(file, 'utf8').trim()
    return /^[1-9]\d*$/.test(owner) && Number.isSafeInteger(+owner) && !alive(+owner)
  } catch (err) { if (err.code === 'ENOENT') return true; throw err }
}
