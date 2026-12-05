import { createRequire } from 'node:module'
import { paths, store } from './lib/store.mjs'
import { alive, desktopHost, identity, launch } from './lib/windows.mjs'
import { defaults, emptyEvidence, fold } from './lib/sessions.mjs'
import { registerHttp } from './lib/http.mjs'
import { startHost } from './lib/host.mjs'
import { registerTool } from './lib/operations.mjs'

export const name = 'dsh-desktop-watchdog'
// Local-directory bundles can live on another drive with no node_modules.
// Resolve shipped peers from the Desktop Host's module graph.
const runtime = createRequire(/[\\/]dsh-desktop-host[\\/]lib[\\/]index\.js$/i.test(process.argv[1] || '')
  ? process.argv[1] : import.meta.url)
const z = runtime('@deepseek-ai/schemastery')
const { createUserMessage } = runtime('@deepseek-ai/dsh-llm')
const { z: validator } = runtime('zod')
export const inject = ['webServer', 'connection', 'sessionController', 'agents', 'sessionProjections']
export const Config = z.object({
  enabled: z.boolean().default(true),
  autoRestart: z.boolean().default(true),
  autoResumeInterruptedTurns: z.boolean().default(true),
  autoResumeGoals: z.boolean().default(true),
  maxRestartsInWindow: z.natural().min(1).default(5),
  continuePrompt: z.string().default(defaults.continuePrompt),
  excludeCwdPatterns: z.array(z.string()).default(defaults.excludeCwdPatterns),
  includeCwdPatterns: z.array(z.string()).default([])
})

export async function apply(ctx, config) {
  if (!desktopHost()) return
  const db = store(paths().dir)
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  const [shell, host] = await Promise.all([identity(process.ppid), identity(process.pid)])
  if (!shell?.matches || !host?.matches) throw new Error('Cannot bind Desktop shell and Host process identities')
  const projection = await ctx.sessionProjections.register({
    key: 'desktopWatchdogTurns', stateVersion: 1,
    stateSchema: validator.object({ bridge: validator.boolean(), interactive: validator.boolean(), userTurn: validator.boolean(),
      turn: validator.number(), turnSeq: validator.number(), endedAt: validator.number(),
      ending: validator.enum(['none', 'open', 'interrupted', 'disposed', 'closed']) }),
    init: emptyEvidence, apply: fold
  })
  const binding = { instanceId: process.pid + '-' + host.birth, shellPid: process.ppid, hostPid: process.pid,
    execPath: process.execPath, hostBirth: host.birth, shellBirth: shell.birth,
    hostStartedAt: Number(BigInt(host.birth) / 10000n - 11644473600000n) }
  ctx.fiber.assertActive()
  let hostRuntime, http
  ctx.effect(() => {
    hostRuntime = startHost(ctx, config, db, projection, binding, { proc: process, now: Date.now, alive, identity, launch,
      message: createUserMessage, softStop: () => process.emit('SIGTERM') })
    return hostRuntime
  })
  ctx.effect(() => {
    http = registerHttp(ctx, db, alive, config, hostRuntime.respawnGuardian)
    return http
  })
  ctx.inject(['tools'], child => {
    const { defineTool } = runtime('@deepseek-ai/dsh-tools')
    registerTool(child, defineTool, http.getStatus, http.controls)
  })
}
