import { rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { strataModel, strataShellEnv } from '../../scripts/lib/maya.mjs'
import { readConfiguredMainModel } from '../web/channel-monitor.js'
import { mainCustomProviderLaunchEnv } from '../web/main-custom-provider-env.js'
import { tryHandleMarveen } from '../web/routes/marveen.js'
import type { RouteContext } from '../web/routes/types.js'

const storeDir = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return mkdtempSync(join(tmpdir(), 'main-local-model-'))
})
vi.mock('../config.js', async (original) => ({
  ...await original<typeof import('../config.js')>(),
  STORE_DIR: storeDir,
}))
vi.mock('../web/routes/auth.js', async (original) => ({
  ...await original<typeof import('../web/routes/auth.js')>(),
  refuseOwner: (res: RouteContext['res']) => { res.writeHead(403); res.end() },
}))
vi.mock('../web/local-model-catalog.js', () => ({ listLocalModels: async () => ({}) }))
afterAll(() => rmSync(storeDir, { recursive: true, force: true }))

async function request(method: string, choice?: unknown, auth: RouteContext['auth'] = { kind: 'session' }) {
  const url = new URL('http://localhost/api/marveen/local-model')
  const request = Readable.from(choice === undefined ? [] : [Buffer.from(JSON.stringify({ choice }))])
  Object.assign(request, { headers: {}, method, url: url.pathname })
  const out = { status: 0, body: null as Record<string, unknown> | null }
  const response = {
    setHeader() {},
    writeHead(status: number) { out.status = status },
    end(body?: string) { if (body) out.body = JSON.parse(body) },
  }
  const handled = await tryHandleMarveen({
    req: request, res: response, path: url.pathname, method, url, auth,
  } as unknown as RouteContext, '')
  expect(handled).toBe(true)
  return out
}

describe('main local model selection', () => {
  it('shows Strata, persists an owner choice for restart, and returns to the install default', async () => {
    const opening = await request('GET')
    expect(opening.body).toMatchObject({ choice: 'install', strata: { baseUrl: 'http://localhost:8080', model: strataModel } })

    expect((await request('PUT', 'strata', { kind: 'token' })).status).toBe(403)
    expect((await request('PUT', 'http://example.com')).status).toBe(400)
    expect((await request('GET')).body?.choice).toBe('install')

    expect((await request('PUT', 'strata')).status).toBe(200)
    expect((await request('GET')).body).toMatchObject({ choice: 'strata', current: { model: strataModel } })
    expect(readConfiguredMainModel()).toBe(strataModel)
    expect(mainCustomProviderLaunchEnv(null)).toContain("ANTHROPIC_AUTH_TOKEN='strata-local'")
    expect(mainCustomProviderLaunchEnv(null)).toContain("ANTHROPIC_MODEL='" + strataModel + "'")

    expect((await request('PUT', 'strata:model:catalog-model')).body).toMatchObject({
      choice: 'strata:model:catalog-model', current: { provider: 'strata', model: 'catalog-model', contextTokens: null },
    })
    expect(readConfiguredMainModel()).toBe('catalog-model')
    expect(mainCustomProviderLaunchEnv(null)).toContain("ANTHROPIC_MODEL='catalog-model'")

    expect((await request('PUT', 'install')).body?.choice).toBe('install')
    expect(mainCustomProviderLaunchEnv(null)).not.toBe(strataShellEnv)
  })
})
