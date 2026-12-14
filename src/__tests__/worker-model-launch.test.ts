import { rmSync } from 'node:fs'
import { afterAll, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'worker-model-launch-'))
  vi.stubEnv('MARVEEN_MODEL_BACKEND', 'maya')
  vi.stubEnv('MAYA_BASE_URL', 'http://127.0.0.1:18079')
  vi.stubEnv('STRATA_BASE_URL', 'http://127.0.0.1:18080')
  vi.stubEnv('MARVEEN_WORKER_MODEL', 'maya:default')
  vi.stubEnv('MARVEEN_WORKER_MODEL_FAST', 'strata:qwen3.8-flash-next-huihui-v2-abliterated-ud-q4_k_xl')
  vi.stubEnv('MARVEEN_WORKER_DIR', join(dir, 'slow'))
  vi.stubEnv('MARVEEN_WORKER_DIR_FAST', join(dir, 'fast'))
  vi.stubEnv('MARVEEN_WORKER_SESSION', 'fixture-slow')
  vi.stubEnv('MARVEEN_WORKER_SESSION_FAST', 'fixture-fast')
  return {
    dir, pane: 'busy',
    running: new Map<string, string>([['=fixture-fast:', 'old revision']]),
    launches: [] as string[][],
    stops: [] as string[],
  }
})

vi.mock('node:os', async (original) => ({ ...await original<typeof import('node:os')>(), homedir: () => fixture.dir }))
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  execFileSync: (_bin: string, args: string[]) => {
    if (args[0] === '--version') return '2.1.319 (Claude Code)'
    if (args[0] === 'new-session') {
      fixture.launches.push(args)
      fixture.running.set(`=${args[args.indexOf('-s') + 1]}:`, args[args.indexOf('-e') + 1]!)
      return ''
    }
    if (args[0] === 'show-environment') return fixture.running.get(args[2]!) ?? ''
    if (args[0] === 'kill-session') {
      fixture.stops.push(args[2]!)
      fixture.running.delete(args[2]!)
      return ''
    }
    throw new Error('Unexpected child process in worker launch test')
  },
}))
vi.mock('../web/agent-process.js', async (original) => ({
  ...await original<typeof import('../web/agent-process.js')>(),
  capturePane: () => fixture.pane,
  sessionExistsOnHost: (_host: string | null, session: string) => fixture.running.has(`=${session}:`),
  hasFleetOauthToken: () => false,
}))
vi.mock('../pane-state.js', async (original) => ({
  ...await original<typeof import('../pane-state.js')>(),
  detectPaneState: () => fixture.pane,
}))
vi.mock('../web/hook-registration-guard.js', async (original) => ({
  ...await original<typeof import('../web/hook-registration-guard.js')>(),
  shouldRunBackgroundServices: () => ({ run: true }),
}))

import { mayaModel, strataModel } from '../../scripts/lib/maya.mjs'
import { startWorkerSession } from '../web/agent-worker.js'

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(fixture.dir, { recursive: true, force: true })
})

it('launches Maya and Strata with their own model and endpoint and waits for a busy worker', () => {
  startWorkerSession()
  expect(fixture.stops).toEqual([])
  expect(fixture.launches).toHaveLength(1)
  expect(fixture.launches[0].at(-1)).toContain("ANTHROPIC_BASE_URL='http://127.0.0.1:18079'")
  expect(fixture.launches[0].at(-1)).toContain(`ANTHROPIC_MODEL='${mayaModel}'`)
  fixture.pane = 'idle'
  startWorkerSession()
  expect(fixture.stops).toEqual(['=fixture-fast:'])
  expect(fixture.launches).toHaveLength(2)
  expect(fixture.launches[1].at(-1)).toContain("ANTHROPIC_BASE_URL='http://127.0.0.1:18080'")
  expect(fixture.launches[1].at(-1)).toContain(`ANTHROPIC_MODEL='${strataModel}'`)
  expect(fixture.launches[1].at(-1)).not.toContain(' --model ')
  startWorkerSession()
  expect(fixture.stops).toHaveLength(1)
  expect(fixture.launches).toHaveLength(2)
})
