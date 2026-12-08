import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { paths, store } from './store.mjs'
import { alive, identity, launch, singleInstance } from './windows.mjs'
import { supervisor } from './supervisor.mjs'
import { refreshStats } from './metrics.mjs'
import manifest from '../package.json' with { type: 'json' }

export async function run() {
  const locations = paths()
  const db = store(locations.dir)
  const release = await singleInstance(db.dir)
  if (!release) return
  let timer
  try {
    const me = await identity(process.pid, null, false, true)
    if (!me?.matches) throw new Error('Unverified guardian process')
    const record = { pid: process.pid, birth: me.birth, startedAt: Date.now(), version: manifest.version, restartProtocol: 1 }
    const beat = () => db.put('guardian.json', { ...record, heartbeatAt: Date.now() })
    beat()
    timer = setInterval(() => { try { beat() } catch (err) { console.error(err) } }, 2000)
    const tick = supervisor(db, locations, { now: Date.now, alive, identity, launch, wait, execPath: process.execPath, selfPid: process.pid })
    let lastError = ''
    for (;;) {
      try {
        const result = await tick()
        await refreshStats(db)
        if (result === 'exit') break
        lastError = ''
      } catch (err) {
        if (err.message !== lastError) db.log('guardian-error', { error: err.message })
        lastError = err.message
      }
      await wait(2000)
    }
  } finally {
    clearInterval(timer)
    try { if (db.read('guardian.json')?.pid === process.pid) db.remove('guardian.json') }
    finally { release() }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(err => { console.error(err); process.exitCode = 1 })
}
