import { spawn } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { guardianScript, launchOptions } from './windows.mjs'

export async function launchTarget(mode, exe, start = spawn) {
  if (path.win32.basename(exe).toLowerCase() !== 'deepseek harness.exe' ||
      !['shell', 'guardian'].includes(mode)) throw new Error('Invalid Desktop launcher invocation')
  const nodeMode = mode === 'guardian'
  const child = start(exe, nodeMode ? [guardianScript] : [], launchOptions(nodeMode))
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== 'win32') throw new Error('Windows Desktop required')
  launchTarget(process.argv[2], process.execPath).catch(() => { process.exitCode = 72 })
}
