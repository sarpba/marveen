import { createServer } from 'node:http'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  root: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'fallback-')),
  restart: vi.fn(), gate: vi.fn(), main: vi.fn(),
}))
vi.mock('../config.js', async original => ({
  ...await original<typeof import('../config.js')>(), PROJECT_ROOT: f.root, STORE_DIR: join(f.root, 'store'), MAIN_AGENT_ID: 'main',
}))
vi.mock('../web/manual-restart-gate.js', () => ({ gateManualRestart: f.gate }))
vi.mock('../web/channel-monitor.js', () => ({ hardRestartMarveenChannels: f.main }))
vi.mock('../web/agent-process.js', () => ({
  agentSessionName: String, agentTmuxTarget: () => ({}), restartAgentProcess: f.restart,
}))
vi.mock('../web/restart-wake.js', () => ({ cancelRestartWake: vi.fn() }))
vi.mock('../web/model-switch-status.js', () => ({
  readModelSwitchSnapshot: async () => ({ state: { phase: 'ready' }, observed: { running: { identity: 'test' } } }),
  restartWithModelVerification: async (_: string, callback: () => unknown) => callback(),
}))

let api: typeof import('../web/local-fallback.js')
let main: typeof import('../web/main-local-model.js')
let url: string
let maya = 503
let strata = 200
let inference = 200
const probes: unknown[] = []
const agent = 'example'
const config = join(f.root, 'agents', agent, 'agent-config.json')
const original = { model: 'test-maya', modelProvider: 'maya', modelMode: 'fixed', displayName: 'Demo' }
const server = createServer(async (req, res) => {
  const primary = req.url?.startsWith('/maya/')
  if (req.url?.endsWith('/v1/messages')) {
    let body = ''
    for await (const chunk of req) body += chunk
    probes.push(JSON.parse(body))
    res.writeHead(inference).end(JSON.stringify({ type: 'message' }))
  } else res.writeHead(primary ? maya : strata).end(JSON.stringify({ data: [{ id: primary ? 'test-maya' : 'test-strata' }] }))
})

beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  vi.stubEnv('MAYA_BASE_URL', url + '/maya')
  vi.stubEnv('STRATA_BASE_URL', url + '/strata')
  vi.stubEnv('STRATA_MODEL', 'test-strata')
  mkdirSync(join(f.root, 'agents', agent), { recursive: true })
  mkdirSync(join(f.root, 'store'))
  api = await import('../web/local-fallback.js')
  main = await import('../web/main-local-model.js')
})
beforeEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  f.restart.mockResolvedValue({ ok: true })
  f.main.mockReturnValue({ ok: true })
  f.gate.mockResolvedValue({ reason: 'idle' })
  probes.length = 0
  maya = 503
  strata = inference = 200
  api.forgetLocalFallback(agent)
  api.forgetLocalFallback('main')
  writeFileSync(config, JSON.stringify(original))
})
afterAll(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  server.closeAllConnections()
  server.close()
  rmSync(f.root, { recursive: true, force: true })
})
async function ticks(name = agent, count = 3) {
  for (let i = 0; i < count; i++) await api.checkLocalFallback(name)
}

it('switches once and restores the exact local selection without replaying a task', async () => {
  await ticks()
  expect(f.restart).not.toHaveBeenCalled()
  expect(api.configureLocalFallback(agent, true)).toBe(true)
  f.gate.mockResolvedValueOnce({ reason: 'busy' })
  await ticks()
  expect(api.localFallbackStatus(agent).reason).toBe('busy')
  expect(f.restart).not.toHaveBeenCalled()
  await ticks()
  expect(f.restart).toHaveBeenCalledExactlyOnceWith(agent, { fresh: false, ownsResume: true })
  expect(JSON.parse(readFileSync(config, 'utf8')).modelProvider).toBe('strata')
  expect(api.localFallbackStatus(agent).change?.reason).toBe('outage')
  maya = 200
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  for (let i = 0; i < 7; i++) { now += 60000; await ticks(agent, 1) }
  expect(f.restart).toHaveBeenCalledTimes(2)
  expect(api.localFallbackStatus(agent).change?.reason).toBe('recovered')
  expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual(original)
  for (const body of probes) expect(body).toEqual({ model: expect.any(String), max_tokens: 1, messages: [{ role: 'user', content: 'OK' }] })
})

it('rejects external targets, missing models, quota errors, dual failure and a failed inference check', async () => {
  vi.stubEnv('STRATA_BASE_URL', 'https://remote.invalid')
  expect(api.configureLocalFallback(agent, true)).toBe(false)
  vi.stubEnv('STRATA_BASE_URL', url + '/strata')
  expect(await api.probeLocalModel(url + '/strata', 'missing')).toBe('unknown')
  expect(api.configureLocalFallback(agent, true)).toBe(true)
  maya = 429
  await ticks()
  expect(probes).toHaveLength(0)
  maya = strata = 503
  await ticks()
  expect(api.localFallbackStatus(agent).reason).toBe('unavailable')
  expect(probes).toHaveLength(0)
  strata = 200
  inference = 404
  await ticks(agent, 1)
  expect(probes).toHaveLength(1)
  expect(f.restart).not.toHaveBeenCalled()
})

it('manual changes during the idle check win, and a failed restart rolls the choice back', async () => {
  api.configureLocalFallback(agent, true)
  f.gate.mockImplementationOnce(() => { api.forgetLocalFallback(agent); return { reason: 'idle' } })
  await ticks()
  expect(f.restart).not.toHaveBeenCalled()
  api.configureLocalFallback(agent, true)
  f.restart.mockResolvedValueOnce({ ok: false })
  await ticks()
  expect(api.localFallbackStatus(agent).reason).toBe('failed')
  expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual(original)
})

it('supports explicit main selection and idle manual return after disabling automation', async () => {
  main.writeMainLocalModelChoice('maya:model:test-maya')
  expect(api.configureLocalFallback('main', true)).toBe(true)
  await ticks('main')
  expect(main.readMainLocalModelChoice()).toBe('strata:model:test-strata')
  api.configureLocalFallback('main', false)
  maya = 200
  await ticks('main')
  expect(f.main).toHaveBeenCalledTimes(1)
  expect(await api.checkLocalFallback('main', true)).toBe(true)
  expect(main.readMainLocalModelChoice()).toBe('maya:model:test-maya')
  expect(f.main).toHaveBeenCalledTimes(2)
})
