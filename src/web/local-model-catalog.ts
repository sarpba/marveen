import { localModelBaseUrl, resolveLocalModelChoice, type LocalModelProvider } from '../../scripts/lib/maya.mjs'
import { isValidModelId } from '../model-id.js'
import { readBoundedBody } from './federation/http.js'

type CatalogResult = {
  status: 'ok' | 'empty' | 'unavailable'
  ids: string[]
  reachable: boolean
  checkedAt: number
}
type CacheEntry = { pending?: Promise<CatalogResult>; result?: CatalogResult; expires: number }
const cache = new Map<string, CacheEntry>()
const timeoutMs = 1_500
const ttlMs = 60_000
const retryMs = 10_000

async function fetchModels(baseUrl: string): Promise<CatalogResult> {
  const unavailable = (reachable = false): CatalogResult => ({ status: 'unavailable', ids: [], reachable, checkedAt: Date.now() })
  try {
    const response = await fetch(baseUrl + '/v1/models', {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      await response.body?.cancel()
      return unavailable(response.status < 500)
    }
    let data: unknown
    try { data = JSON.parse(await readBoundedBody(response, 512 * 1024))?.data } catch { return unavailable(true) }
    if (!Array.isArray(data)) return unavailable(true)
    const ids = [...new Set(data.map(row => row?.id).filter(isValidModelId))].slice(0, 250)
    return { status: ids.length ? 'ok' : 'empty', ids, reachable: true, checkedAt: Date.now() }
  } catch {
    return unavailable()
  }
}

function cachedModels(baseUrl: string, refresh: boolean): Promise<CatalogResult> {
  const entry = cache.get(baseUrl)
  if (entry?.pending) return entry.pending
  if (!refresh && entry?.result && entry.expires > Date.now()) return Promise.resolve(entry.result)
  const pending = fetchModels(baseUrl).then(result => {
    if (cache.get(baseUrl)?.pending === pending) {
      cache.set(baseUrl, { result, expires: Date.now() + (result.status === 'ok' ? ttlMs : retryMs) })
    }
    return result
  })
  cache.set(baseUrl, { pending, expires: 0 })
  return pending
}

async function providerCatalog(provider: LocalModelProvider, baseUrl: string, refresh: boolean) {
  const result = await cachedModels(baseUrl, refresh)
  return {
    status: result.status,
    models: result.ids.map(model => {
      const selection = resolveLocalModelChoice(model, { provider, baseUrl })!
      return { id: selection.choice, model: selection.model, contextTokens: selection.contextTokens }
    }),
  }
}

export async function listLocalModels(refresh = false) {
  const mayaUrl = localModelBaseUrl('maya')
  const strataUrl = localModelBaseUrl('strata')
  for (const url of cache.keys()) {
    if (url !== mayaUrl && url !== strataUrl) cache.delete(url)
  }
  const [maya, strata] = await Promise.all([
    providerCatalog('maya', mayaUrl, refresh), providerCatalog('strata', strataUrl, refresh),
  ])
  return { maya, strata }
}

export async function readLocalModelEndpointHealth(baseUrl: string) {
  const { reachable, checkedAt } = await cachedModels(baseUrl, false)
  return { reachable, checkedAt }
}
