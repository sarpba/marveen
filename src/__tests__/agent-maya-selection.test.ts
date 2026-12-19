import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { root: mkdtempSync(join(tmpdir(), 'maya-selection-')) }
})
vi.mock('../config.js', async (original) => ({
  ...await original<typeof import('../config.js')>(),
  PROJECT_ROOT: fixture.root,
  STORE_DIR: join(fixture.root, 'store'),
  SUBAGENT_INBOX_TEE: false,
}))

async function loadBackend(backend: 'maya' | 'anthropic', model = '') {
  vi.resetModules()
  vi.stubEnv('MARVEEN_MODEL_BACKEND', backend)
  vi.stubEnv('MAYA_MODEL', model)
  vi.stubEnv('MAYA_BASE_URL', 'http://127.0.0.1:8079')
  const maya = await import('../../scripts/lib/maya.mjs')
  const config = await import('../web/agent-config.js')
  const process = await import('../web/agent-process.js')
  return { ...maya, ...config, ...process }
}

function agentConfig() {
  const dir = join(fixture.root, 'agents', 'local-agent')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'agent-config.json')
}

beforeEach(() => { rmSync(agentConfig(), { force: true }) })
afterEach(() => { vi.unstubAllEnvs() })
afterAll(() => { rmSync(fixture.root, { recursive: true, force: true }) })

describe('Maya selection across dashboard restarts', () => {
  it('refuses to start or restart an ambiguous legacy Maya agent in Anthropic mode', async () => {
    const configPath = agentConfig()
    const local = await loadBackend('maya')
    writeFileSync(configPath, JSON.stringify({ model: local.mayaModel }))
    const cloud = await loadBackend('anthropic')
    const error = expect.stringContaining('Select Maya or explicitly configure another provider')
    expect(await cloud.startAgentProcess('local-agent')).toEqual({ ok: false, error })
    expect(await cloud.restartAgentProcess('local-agent')).toEqual({ ok: false, error })
    expect(() => cloud.resolveProviderEnv(local.mayaModel, () => null)).toThrow('Ambiguous Maya model')
  })

  it('keeps new inherited selections on Maya across backend changes and follows the Maya model', async () => {
    const configPath = agentConfig()
    const local = await loadBackend('maya', 'local/deepseek-a')
    local.writeAgentModel('local-agent', local.resolveNewAgentModel('inherit', local.mayaModel, null))
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toMatchObject({
      modelProvider: 'maya', modelMode: 'inherit', model: 'local/deepseek-a',
    })
    for (const model of ['local/deepseek-b', 'local/deepseek-c']) {
      const next = await loadBackend('anthropic', model)
      const chosen = next.resolveAgentModelDetailed('local-agent')
      expect(chosen).toMatchObject({ provider: 'maya', model, choice: next.mayaModelChoice })
      const launch = next.resolveProviderEnv(chosen.model, () => {
        throw new Error('A local model should not look up a provider credential')
      }, null, chosen.provider)
      expect(launch.provider).toBe('maya')
      expect(launch.exportsStr).toContain("ANTHROPIC_BASE_URL='http://127.0.0.1:8079'")
      expect(launch.exportsStr).toContain(`ANTHROPIC_MODEL='${model}'`)
    }
  })

  it('pins a fixed model and preserves the explicit custom provider with the same model ID', async () => {
    const configPath = agentConfig()
    const local = await loadBackend('maya', 'deepseek-fixture')
    local.writeAgentModel('local-agent', local.mayaFixedModelPrefix + local.mayaModel)
    const next = await loadBackend('anthropic', 'local/replacement')
    expect(next.resolveAgentModelDetailed('local-agent')).toMatchObject({ provider: 'maya', model: 'deepseek-fixture' })
    next.writeAgentModel('local-agent', 'deepseek-fixture', 'other-provider')
    expect(next.resolveAgentModelDetailed('local-agent')).toEqual({ model: 'deepseek-fixture', source: 'explicit_model' })
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({ customProvider: 'other-provider', model: 'deepseek-fixture' })
  })

  it('preserves local routing for old clients that send a Claude model in Maya mode', async () => {
    const local = await loadBackend('maya', 'local/original')
    local.writeAgentModel('local-agent', 'claude-sonnet-5')
    const cloud = await loadBackend('anthropic', 'local/replacement')
    expect(cloud.resolveAgentModelDetailed('local-agent')).toMatchObject({ provider: 'maya', model: 'local/replacement' })
    cloud.writeAgentModel('local-agent', 'claude-sonnet-5')
    const next = await loadBackend('maya', 'local/replacement')
    expect(next.resolveAgentModelDetailed('local-agent')).toMatchObject({ provider: 'claude', model: 'claude-sonnet-5' })
  })

  it('refuses to start or replace a Telegram Strata session owned by a different OS user', async () => {
    const configPath = agentConfig()
    const local = await loadBackend('maya')
    const stateDir = join(dirname(configPath), '.claude', 'channels', 'telegram')
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(join(stateDir, '.env'), 'TELEGRAM_BOT_TOKEN=fixture-token\n')
    writeFileSync(configPath, JSON.stringify({
      model: local.strataModelChoice, channelProvider: 'telegram', runAsUser: 'telegram-fixture-user',
    }))
    const error = expect.stringContaining("Strata Telegram inbox requires the dashboard's OS user")
    expect(await local.startAgentProcess('local-agent')).toEqual({ ok: false, error })
    expect(await local.restartAgentProcess('local-agent')).toEqual({ ok: false, error })
  })
})

it.each(['maya','anthropic'] as const)('blocks legacy external inference after changing Maya in %s mode', async backend => {
  const local = await loadBackend(backend, 'deepseek-new')
  const legacy = { model: 'deepseek-former-local' }
  expect(local.resolveSavedAgentModel('review', legacy).launchError).toContain('review')
  expect(local.resolveSavedAgentModel('review', { ...legacy, modelProvider: 'deepseek' }).provider).toBe('deepseek')
})
