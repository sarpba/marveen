import { afterAll, expect, it, vi } from 'vitest'

const overrideFixture = vi.hoisted(() => {
  vi.stubEnv('MAYA_BASE_URL', 'http://127.0.0.1:18079/')
  vi.stubEnv('STRATA_BASE_URL', 'http://127.0.0.1:18080')
  return { values: {} as Record<string, string> }
})
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      const path = args[0]
      return path instanceof URL && path.pathname.endsWith('/store/config-overrides.json')
        ? JSON.stringify(overrideFixture.values) : fs.readFileSync(...args)
    },
  }
})

import { listLocalModels } from '../web/local-model-catalog.js'
import { localModelProcessEnv, localModelShellEnv, resolveLocalModelChoice, resolveWorkerModelChoice, strataModel } from '../../scripts/lib/maya.mjs'

afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('lists only valid ids, caches each endpoint, and refreshes without falling back to another provider', async () => {
  const mayaUrl = 'http://127.0.0.1:18079/v1/models'
  const strataUrl = 'http://127.0.0.1:18080/v1/models'
  let state: 'healthy' | 'invalid' | 'slow' = 'healthy'
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    expect(init).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) })
    if (state === 'invalid') return url === mayaUrl ? new Response('{broken') : Response.json({ data: [] })
    if (state === 'slow' && url === mayaUrl) {
      return new Promise<Response>((_, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
      })
    }
    return Response.json({ data: [
      { id: 'vendor/same:tag' }, { id: 'vendor/same:tag' }, { id: 'bad model' },
      ...(url === strataUrl ? [{ id: strataModel }] : []),
    ] })
  })
  vi.stubGlobal('fetch', fetcher)
  const [first, concurrent] = await Promise.all([listLocalModels(), listLocalModels()])
  expect(concurrent).toEqual(first)
  expect(await listLocalModels()).toEqual(first)
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([mayaUrl, strataUrl])
  expect(first).toMatchObject({
    maya: { status: 'ok', models: [{ id: 'maya:model:vendor/same:tag', model: 'vendor/same:tag', contextTokens: null }] },
    strata: { status: 'ok', models: [
      { id: 'strata:model:vendor/same:tag', model: 'vendor/same:tag', contextTokens: null },
      { id: 'strata:model:' + strataModel, model: strataModel, contextTokens: null },
    ] },
  })
  const selected = resolveLocalModelChoice(first.strata.models[0]!.id)!
  state = 'invalid'
  expect(await listLocalModels(true)).toEqual({
    maya: { status: 'unavailable', models: [] }, strata: { status: 'empty', models: [] },
  })
  expect(resolveLocalModelChoice(first.strata.models[0]!.id)).toEqual(selected)
  state = 'slow'
  expect(await listLocalModels(true)).toMatchObject({ maya: { status: 'unavailable' }, strata: { status: 'ok' } })
  expect(fetcher).toHaveBeenCalledTimes(6)
})

it('builds the same launch environment for workers, SDK and the shell from provider-qualified selections', () => {
  for (const [provider, baseUrl] of [['maya', 'http://127.0.0.1:18079'], ['strata', 'http://127.0.0.1:18080']] as const) {
    const choice = `${provider}:model:shared/id`
    const selection = resolveLocalModelChoice(choice)!
    expect(resolveWorkerModelChoice(choice, false)).toEqual({ ...selection, ignored: false })
    expect(localModelProcessEnv(selection, { PATH: '/bin', ANTHROPIC_API_KEY: 'example' })).toMatchObject({
      PATH: '/bin', ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_MODEL: 'shared/id', ANTHROPIC_AUTH_TOKEN: provider + '-local',
    })
    expect(localModelProcessEnv(selection, { ANTHROPIC_API_KEY: 'example' })).not.toHaveProperty('ANTHROPIC_API_KEY')
    expect(localModelShellEnv(selection)).toContain(`ANTHROPIC_BASE_URL='${baseUrl}'`)
    expect(localModelShellEnv(selection)).toContain("ANTHROPIC_MODEL='shared/id'")
  }
})

it('uses a saved endpoint override for discovery and launch, and restores the env URL after reset', async () => {
  const fetcher = vi.fn(async (_url: string) => Response.json({ data: [{ id: 'vendor/new' }] }))
  vi.stubGlobal('fetch', fetcher)
  overrideFixture.values.MAYA_BASE_URL = 'https://models.example.test:8443/local/maya/'
  try {
    expect(await listLocalModels()).toMatchObject({ maya: { status: 'ok' } })
    expect(fetcher.mock.calls.map(([url]) => url)).toContain('https://models.example.test:8443/local/maya/v1/models')
    const selection = resolveLocalModelChoice('maya:model:vendor/new')!
    expect(localModelShellEnv(selection)).toContain("ANTHROPIC_BASE_URL='https://models.example.test:8443/local/maya'")
    expect(resolveLocalModelChoice('strata:model:vendor/new')?.baseUrl).toBe('http://127.0.0.1:18080')
  } finally {
    delete overrideFixture.values.MAYA_BASE_URL
  }
  await listLocalModels()
  expect(fetcher.mock.calls.map(([url]) => url)).toContain('http://127.0.0.1:18079/v1/models')
})
