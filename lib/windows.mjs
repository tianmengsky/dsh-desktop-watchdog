import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import net from 'node:net'
import { paths } from './store.mjs'

const run = promisify(execFile)
const script = name => fileURLToPath(new URL(name, import.meta.url))
export const guardianScript = script('./guardian.mjs')
const desktopImage = file => path.win32.basename(file).toLowerCase() === 'deepseek harness.exe'
const validPid = pid => Number.isInteger(pid) && pid > 0 && pid <= 0xffffffff

export function desktopHost(proc = process) {
  return proc.platform === 'win32' && desktopImage(proc.execPath) &&
    /[\\/]@deepseek-ai[\\/]dsh-desktop-host[\\/]lib[\\/]index\.js$/i.test(proc.argv[1] || '') &&
    proc.env.ELECTRON_RUN_AS_NODE === '1' && proc.connected === true
}

export function alive(pid) {
  if (!validPid(pid)) throw new Error('Invalid PID')
  try { process.kill(pid, 0); return true }
  catch (err) { if (err.code === 'ESRCH') return false; throw err }
}

export async function identity(pid, birth, terminate = false, guardian = false, host = null) {
  if (process.platform !== 'win32' || !desktopImage(process.execPath) || !validPid(pid) ||
      (terminate && (!/^\d+$/.test(birth || '') || pid === process.pid))) throw new Error('Invalid Windows process identity')
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', script('./process.ps1'), '-TargetId', String(pid), '-ExpectedImage', process.execPath]
  if (birth) args.push('-Birth', birth)
  if (guardian) args.push('-ScriptPath', guardianScript)
  if (host && terminate) {
    if (guardian) args.push('-StateFile', path.join(paths().dir, 'guardian.json'), '-Heartbeat', String(host.heartbeatAt))
    else args.push('-StateFile', path.join(paths().dir, 'host-state.json'), '-Generation', host.generation)
  }
  if (terminate) args.push('-Terminate')
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const { stdout } = await run(ps, args, { windowsHide: true, timeout: 6000, maxBuffer: 4096 })
  return JSON.parse(stdout.trim())
}

export function launchOptions(nodeMode, env = process.env) {
  const childEnv = { ...env }
  for (const key of Object.keys(childEnv)) {
    if (['ELECTRON_RUN_AS_NODE', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE'].includes(key.toUpperCase())) delete childEnv[key]
  }
  if (nodeMode) childEnv.ELECTRON_RUN_AS_NODE = '1'
  return { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv }
}

export async function launch(mode, start = spawn, exe = process.execPath) {
  if (!desktopImage(exe) || !['shell', 'guardian'].includes(mode)) throw new Error('Invalid Desktop launch')
  const child = start(exe, [script('./launcher.mjs'), mode], launchOptions(true))
  await new Promise((resolve, reject) => {
    const uncertain = () => Object.assign(new Error('Launcher outcome unknown'), { uncertain: true })
    const timer = setTimeout(() => reject(uncertain()), 12000)
    child.once('error', err => { clearTimeout(timer); reject(err) })
    child.once('exit', code => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(code === 72 ? new Error('Second-stage spawn failed') : uncertain())
    })
    child.unref()
  })
}

export async function singleInstance(dir) {
  const key = createHash('sha256').update(path.resolve(dir).toLowerCase()).digest('hex')
  const server = net.createServer(socket => socket.destroy())
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\dsh-watchdog-' + key : '\0dsh-watchdog-' + key
  return new Promise((resolve, reject) => {
    server.once('error', err => err.code === 'EADDRINUSE' ? resolve(null) : reject(err))
    server.listen(endpoint, () => resolve(() => new Promise(done => server.close(done))))
  })
}
