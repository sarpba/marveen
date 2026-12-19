import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mayaModel, strataModel, strataModelChoice } from '../../scripts/lib/maya.mjs'
import { MAIN_AGENT_ID } from '../config.js'
import { agentDir, resolveAgentModelDetailed, writeAgentModel } from '../web/agent-config.js'
import { resolveProviderEnv } from '../web/agent-process.js'
import { loadCustomProvider, saveCustomProvider } from '../web/custom-providers.js'
import { readMainLocalModelChoice, writeMainLocalModelChoice } from '../web/main-local-model.js'
import { modelEndpointScope } from '../web/model-destination.js'
import { tryHandleAgents } from '../web/routes/agents.js'
import { tryHandleCustomProviders } from '../web/routes/custom-providers.js'
import { tryHandleMarveen } from '../web/routes/marveen.js'
import type { RouteContext } from '../web/routes/types.js'

const fixture = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { root: mkdtempSync(join(tmpdir(), 'j1-model-destination-')) }
})
vi.mock('../config.js', async (original) => ({
  ...await original<typeof import('../config.js')>(), PROJECT_ROOT: fixture.root, STORE_DIR: join(fixture.root, 'store'),
}))
vi.mock('../web/agent-create.js', async (original) => ({
  ...await original<typeof import('../web/agent-create.js')>(), refuseIfCliCannotLaunch: async () => null,
}))

const agent = 'migration-fixture'
const agentPath = () => join(agentDir(agent), 'agent-config.json')
const local = { id: 'local', label: 'Local', baseUrl: 'http://127.0.0.1:8123', authHeader: 'none' as const, vaultKey: null }
const remote = { id: 'remote', label: 'Remote', baseUrl: 'https://models.example.com', authHeader: 'none' as const, vaultKey: null }

beforeEach(() => {
  for (const dir of ['agents', 'store']) rmSync(join(fixture.root, dir), { recursive: true, force: true })
  mkdirSync(join(fixture.root, 'store'))
  for (const name of [agent, MAIN_AGENT_ID]) mkdirSync(agentDir(name), { recursive: true })
  writeAgentModel(agent, 'maya:default')
  saveCustomProvider(local)
  saveCustomProvider(remote)
})
afterAll(() => rmSync(fixture.root, { recursive: true, force: true }))

async function request(path: string, method: string, payload?: object, confirmation?: string) {
  const req = Readable.from(payload ? [Buffer.from(JSON.stringify(payload))] : [])
  Object.assign(req, { url: path, method, headers: confirmation ? { 'x-marveen-model-destination': confirmation } : {} })
  const url = new URL(path, 'http://localhost:3420')
  const out = { status: 0, body: {} as Record<string, unknown> }
  const res = {
    setHeader() {},
    writeHead(status: number) { out.status = status },
    end(body?: string) { if (body) out.body = JSON.parse(body) },
  }
  const ctx = { req, res, path: url.pathname, method, url, auth: { kind: 'session' } } as unknown as RouteContext
  const handled = path.startsWith('/api/custom-providers')
    ? await tryHandleCustomProviders(ctx)
    : path.startsWith('/api/marveen') ? await tryHandleMarveen(ctx, '') : await tryHandleAgents(ctx, '')
  expect(handled).toBe(true)
  return out
}

describe('destination warnings at the dashboard save routes', () => {
  const edit = `/api/agents/${agent}?checkModelDestination=1`
  it.each([
    ['claude:claude-sonnet-5', 'https://api.anthropic.com', 'claude'],
    ['provider:deepseek:deepseek-v4-pro', 'https://api.deepseek.com', 'deepseek'],
    ['provider:minimax:minimax-m3', 'https://api.minimax.io', 'minimax'],
    ['provider:openrouter:provider/model', 'https://openrouter.ai', 'openrouter'],
  ])('warns before saving %s and pins it after confirmation', async (model, destination, provider) => {
    const before = readFileSync(agentPath(), 'utf8')
    const warning = await request(edit, 'PUT', { model })
    expect(warning).toMatchObject({ status: 409, body: { code: 'external-model-destination', destination } })
    expect(readFileSync(agentPath(), 'utf8')).toBe(before)
    expect((await request(edit, 'PUT', { model }, String(warning.body.confirmation))).status).toBe(200)
    expect(resolveAgentModelDetailed(agent).provider).toBe(provider)
  })

  it('distinguishes identical IDs on private and external custom providers and rechecks a changed destination', async () => {
    writeAgentModel(agent, mayaModel, local.id)
    const warning = await request(edit, 'PUT', { model: mayaModel, customProvider: remote.id })
    expect(warning).toMatchObject({ status: 409, body: { destination: 'https://models.example.com' } })
    saveCustomProvider({ ...remote, baseUrl: 'https://replacement.example.net/path' })
    const result = await request(edit, 'PUT', { model: mayaModel, customProvider: remote.id }, String(warning.body.confirmation))
    expect(result).toMatchObject({ status: 409, body: { destination: 'https://replacement.example.net' } })
    expect(JSON.parse(readFileSync(agentPath(), 'utf8')).customProvider).toBe(local.id)
    expect((await request(edit, 'PUT', { model: strataModelChoice, customProvider: null })).status).toBe(200)
  })

  it('warns when editing the URL of a provider already used by an agent', async () => {
    writeAgentModel(agent, 'model', local.id)
    const provider = { ...local, baseUrl: 'https://outside.example.com' }
    const path = '/api/custom-providers?checkModelDestination=1'
    const warning = await request(path, 'POST', provider)
    expect(warning).toMatchObject({ status: 409, body: { destination: 'https://outside.example.com' } })
    expect(loadCustomProvider(local.id)?.baseUrl).toBe(local.baseUrl)
    expect((await request(path, 'POST', provider, String(warning.body.confirmation))).status).toBe(200)
    expect(loadCustomProvider(local.id)?.baseUrl).toBe(provider.baseUrl)
  })

  it('warns before replacing the main agent’s local Strata selection with a custom external provider', async () => {
    writeAgentModel(MAIN_AGENT_ID, 'cloud-model', remote.id)
    writeMainLocalModelChoice('strata')
    const path = '/api/marveen/local-model?checkModelDestination=1'
    const warning = await request(path, 'PUT', { choice: 'install' })
    expect(warning).toMatchObject({ status: 409, body: { destination: remote.baseUrl } })
    expect(readMainLocalModelChoice()).toBe('strata')
    expect((await request(path, 'PUT', { choice: 'install' }, String(warning.body.confirmation))).status).toBe(200)
    expect(readMainLocalModelChoice()).toBe('install')
  })
})

describe('model migration preview', () => {
  const preview = `/api/models/migration-preview?agent=${agent}`
  it('proposes canonical Strata fields without touching the old file, and stays unchanged after migration', async () => {
    const old = JSON.stringify({ model: strataModelChoice, displayName: 'Fixture' })
    writeFileSync(agentPath(), old)
    const expected = { agents: [{ agent, status: 'proposal', model: strataModelChoice, choice: strataModelChoice,
      proposed: { model: strataModel, modelProvider: 'strata', modelMode: 'fixed' } }] }
    expect((await request(preview, 'GET')).body).toEqual(expected)
    expect((await request(preview, 'GET')).body).toEqual(expected)
    expect(readFileSync(agentPath(), 'utf8')).toBe(old)
    writeAgentModel(agent, strataModelChoice)
    const applied = readFileSync(agentPath(), 'utf8')
    expect((await request(preview, 'GET')).body).toEqual({ agents: [{ agent, status: 'preserved', model: strataModel }] })
    expect(readFileSync(agentPath(), 'utf8')).toBe(applied)
    expect(resolveAgentModelDetailed(agent)).toMatchObject({ model: strataModel, provider: 'strata', choice: strataModelChoice })
  })

  it('requires a choice for an unqualified model name and preserves a bound local custom provider', async () => {
    writeFileSync(agentPath(), JSON.stringify({ model: mayaModel }))
    expect((await request(preview, 'GET')).body).toEqual({ agents: [{ agent, status: 'choose', model: mayaModel }] })
    writeAgentModel(agent, mayaModel, local.id)
    expect((await request(preview, 'GET')).body).toEqual({ agents: [{ agent, status: 'preserved', model: mayaModel }] })
  })

  it('keeps the same ID separate for Maya and a deliberately selected built-in provider', async () => {
    const warning = await request(`/api/agents/${agent}?checkModelDestination=1`, 'PUT', {
      model: `provider:deepseek:${mayaModel}`,
    })
    expect(warning).toMatchObject({ status: 409, body: { destination: 'https://api.deepseek.com' } })
    expect(resolveAgentModelDetailed(agent).provider).toBe('maya')
    writeAgentModel(agent, `provider:deepseek:${mayaModel}`)
    const selection = resolveAgentModelDetailed(agent)
    expect(selection).toMatchObject({ model: mayaModel, provider: 'deepseek' })
    expect(resolveProviderEnv(selection.model, () => null, null, selection.provider).exportsStr)
      .toContain('ANTHROPIC_BASE_URL=https://api.deepseek.com/anthropic')
  })

  it('asks for a valid choice when a legacy Strata ID is no longer available', async () => {
    writeFileSync(agentPath(), JSON.stringify({ model: 'strata:retired' }))
    expect((await request(preview, 'GET')).body).toEqual({ agents: [{ agent, status: 'choose', model: 'strata:retired' }] })
    expect(resolveAgentModelDetailed(agent).launchError).toContain('unknown Strata model')
  })

  it('pins a manually entered ID to either local endpoint without relying on discovery', async () => {
    for (const provider of ['maya', 'strata']) {
      const choice = `${provider}:model:catalog/shared`
      expect(await request(`/api/agents/${agent}?checkModelDestination=1`, 'PUT', { model: choice })).toMatchObject({
        status: 200, body: { model: 'catalog/shared', modelProvider: provider, modelChoice: choice },
      })
      expect(JSON.parse(readFileSync(agentPath(), 'utf8'))).toMatchObject({ model: 'catalog/shared', modelProvider: provider, modelMode: 'fixed' })
      const selection = resolveAgentModelDetailed(agent)
      expect(resolveProviderEnv(selection.model, () => { throw new Error('unexpected credential lookup') }, null, selection.provider))
        .toMatchObject({ provider, exportsStr: expect.stringContaining("ANTHROPIC_MODEL='catalog/shared'") })
    }
  })
})

it.each([
  ['http://127.0.0.2:8079', 'local'], ['https://10.2.3.4', 'local'],
  ['http://[::1]:8080', 'local'], ['http://[::ffff:127.0.0.2]', 'local'],
  ['https://127.0.0.1.example.org', 'external'], ['https://localhost@api.example.net', 'external'],
  ['https://203.0.113.1', 'external'],
])('classifies %s by its actual hostname', (endpoint, scope) => {
  expect(modelEndpointScope(endpoint)).toBe(scope)
})
