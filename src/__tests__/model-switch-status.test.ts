import { rmSync } from 'node:fs'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAIN_AGENT_ID } from '../config.js'
import { processModelFromLaunch, readModelSwitchStatus, restartWithModelVerification } from '../web/model-switch-status.js'

const fake = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return {
    store: mkdtempSync(join(tmpdir(), 'j3-model-switch-')),
    choice: 'claude',
    pid: 0,
    env: '',
    channel: vi.fn(),
  }
})

const models: Record<string, { model: string; label: string; baseUrl: string }> = {
  maya: { model: 'deepseek-flash', label: 'Maya', baseUrl: 'http://127.0.0.1:8079' },
  strata: { model: 'qwen', label: 'Strata', baseUrl: 'http://localhost:8080' },
  claude: { model: 'claude-sonnet-4-6', label: 'Anthropic', baseUrl: '' },
}

vi.mock('../config.js', async (load) => ({
  ...await load<typeof import('../config.js')>(), STORE_DIR: fake.store, CHANNEL_PROVIDER: 'telegram',
}))
vi.mock('../web/main-local-model.js', () => ({ mainLocalModel: () => fake.choice === 'claude' ? null : models[fake.choice] }))
vi.mock('../web/main-channel-configured.js', async (load) => ({
  ...await load<typeof import('../web/main-channel-configured.js')>(), mainChannelUnconfigured: () => false,
}))
vi.mock('../web/channel-monitor.js', async (load) => ({
  ...await load<typeof import('../web/channel-monitor.js')>(),
  readConfiguredMainModel: () => models.claude!.model,
  readExtraChannelPluginIds: () => [],
}))
vi.mock('../channel-coordinator/liveness.js', async (load) => ({
  ...await load<typeof import('../channel-coordinator/liveness.js')>(),
  getClaudePidForSessionAsync: async () => fake.pid || null,
  probeChannelPluginLivenessAsync: (...args: unknown[]) => fake.channel(...args),
}))
vi.mock('node:fs/promises', async (load) => {
  const real = await load<typeof import('node:fs/promises')>()
  return {
    ...real,
    readFile: (path: string, encoding: BufferEncoding) => {
      if (path === `/proc/${fake.pid}/environ`) return Promise.resolve(fake.env)
      if (path === `/proc/${fake.pid}/cmdline`) return Promise.resolve('claude\0')
      if (path === `/proc/${fake.pid}/stat`) {
        return Promise.resolve(`${fake.pid} (claude) S ${Array(18).fill(0).join(' ')} 123`)
      }
      return real.readFile(path, encoding)
    },
  }
})

function running(key: string, pid: number, localQueue = key !== 'claude') {
  const { model, baseUrl } = models[key]!
  fake.pid = pid
  fake.env = [
    `MARVEEN_LAUNCHED_MODEL=${model}`,
    ...(baseUrl ? [`ANTHROPIC_AUTH_TOKEN=${key}-local`, `ANTHROPIC_BASE_URL=${baseUrl}`, `ANTHROPIC_MODEL=${model}`] : []),
    `MARVEEN_TELEGRAM_BUTTON_QUEUE=${localQueue ? '1' : '0'}`,
  ].join('\0')
}

beforeEach(() => {
  rmSync(`${fake.store}/model-switches`, { recursive: true, force: true })
  fake.choice = 'claude'
  fake.pid = 0
  fake.channel.mockReset()
  fake.channel.mockResolvedValue('alive')
})
afterAll(() => rmSync(fake.store, { recursive: true, force: true }))

describe('saved model and Linux launch verification', () => {
  it.each([
    ['strata', 'claude'], ['claude', 'strata'], ['maya', 'strata'], ['strata', 'maya'],
  ])('keeps %s live until the saved %s session has a verified receiver', async (previous, next) => {
    running(previous, 1234)
    fake.choice = next
    expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({
      saved: { provider: next }, running: { provider: previous }, phase: 'pending',
    })
    expect(await restartWithModelVerification(MAIN_AGENT_ID, () => ({ ok: true })))
      .toEqual({ ok: true, modelVerification: true })
    expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ running: { provider: previous }, phase: 'checking' })
    // The restart command may return before Claude or the Telegram poller can start.
    fake.pid = 0
    expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ running: null, phase: 'checking' })
    running(next, 4321)
    fake.channel.mockResolvedValue('unknown')
    expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ running: { provider: next }, phase: 'checking' })
    expect(fake.channel).toHaveBeenLastCalledWith(4321, 'telegram', undefined, { strictTree: true, requireTelegramPoll: true })
    fake.channel.mockResolvedValue('alive')
    expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ running: { provider: next }, phase: 'ready' })
  })

  it('still shows a failed restart after reading the persisted attempt on another request', async () => {
    running('maya', 1234)
    fake.choice = 'strata'
    await restartWithModelVerification(MAIN_AGENT_ID, () => ({ ok: false, error: 'could not start Claude' }))
    expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ phase: 'failed', running: { provider: 'maya' } })
    fake.pid = 0
    expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ phase: 'stopped', running: null })
    expect(fake.channel).not.toHaveBeenCalled()
  })

  it('rejects the wrong Telegram routing mode and eventually reports the receiver failure', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      running('claude', 1234)
      fake.choice = 'strata'
      await restartWithModelVerification(MAIN_AGENT_ID, () => ({ ok: true }))
      running('strata', 4321, false)
      expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ phase: 'checking' })
      expect(fake.channel).not.toHaveBeenCalled()
      now.mockReturnValue(122_000)
      expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ phase: 'failed' })
      running('strata', 4321)
      fake.channel.mockResolvedValue('down')
      expect(await readModelSwitchStatus(MAIN_AGENT_ID)).toMatchObject({ phase: 'channel-down' })
    } finally { now.mockRestore() }
  })

  it('identifies native CLI flags and local environment overrides without returning credentials', () => {
    expect(processModelFromLaunch('ANTHROPIC_API_KEY=secret\0MARVEEN_LAUNCHED_MODEL=previous', 'claude\0--model\0claude-sonnet-4-6'))
      .toEqual({ model: 'claude-sonnet-4-6', provider: 'claude', endpoint: '', telegram: 'native' })
    expect(processModelFromLaunch(
      'MARVEEN_LAUNCHED_MODEL=claude-sonnet-4-6\0ANTHROPIC_AUTH_TOKEN=maya-local\0ANTHROPIC_BASE_URL=http://localhost:8079/\0ANTHROPIC_MODEL=qwen',
      'claude',
    )).toMatchObject({ model: 'qwen', provider: 'maya', endpoint: 'http://localhost:8079' })
  })
})
