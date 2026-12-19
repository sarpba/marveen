import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { isLocalModelEndpointSetting, normalizeLocalModelEndpoint } from '../../scripts/lib/maya.mjs'
import { MAIN_AGENT_ID } from '../config.js'
import { getEffectiveSettingValue, getSettingFallback } from '../settings-store.js'
import { agentDir, readAgentCustomProvider, readJsonObjectForWrite, resolveSavedAgentModel, withAgentModelChoice } from './agent-config.js'
import { loadCustomProvider } from './custom-providers.js'
import { json } from './http-helpers.js'
import { mainLocalModel, readMainLocalModelChoice, type MainLocalModelChoice } from './main-local-model.js'
import { builtInModelEndpoint, legacyModelProvider } from './model-provider.js'
import { readRunningModelEndpoint } from './model-switch-status.js'
import { isPrivateIpv4 } from './network-info.js'
import type { RouteContext } from './routes/types.js'

/** Classify literal destinations without resolving DNS or contacting a model. */
export function modelEndpointScope(endpoint: string | null): 'local' | 'external' | null {
  if (!endpoint) return null
  let url: URL
  try { url = new URL(endpoint) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol)) return null
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return 'local'
  if (isIP(host) === 4) return host.startsWith('127.') || isPrivateIpv4(host) ? 'local' : 'external'
  if (isIP(host) === 6) {
    const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(host)
    if (mapped) {
      const [a, b] = [parseInt(mapped[1]!, 16), parseInt(mapped[2]!, 16)]
      const ip = `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`
      return ip.startsWith('127.') || isPrivateIpv4(ip) ? 'local' : 'external'
    }
    return host === '::1' || /^(?:f[cd]|fe[89ab])/.test(host) ? 'local' : 'external'
  }
  return 'external'
}

export function checksModelDestination(ctx: RouteContext): boolean {
  return ctx.url?.searchParams.get('checkModelDestination') === '1'
}

/** The confirmation is valid only for the pair of endpoints just presented. */
export function modelDestinationWarning(ctx: RouteContext, before: string | null, after: string | null, setting?: string): boolean {
  if (!checksModelDestination(ctx) || modelEndpointScope(before) !== 'local' || modelEndpointScope(after) !== 'external') return false
  const confirmation = createHash('sha256').update(JSON.stringify([ctx.path, before, after, setting])).digest('hex')
  if (ctx.req.headers?.['x-marveen-model-destination'] === confirmation) return false
  json(ctx.res, { code: 'external-model-destination', confirmation, destination: new URL(after!).origin }, 409)
  return true
}

function agentEndpoint(name: string, config: Record<string, unknown>): string | null {
  if (config.engine === 'codex') return null
  const custom = typeof config.customProvider === 'string' ? config.customProvider.trim() : ''
  if (custom) return loadCustomProvider(custom)?.baseUrl ?? null
  const selected = resolveSavedAgentModel(name, config)
  if (selected.launchError) return null
  return builtInModelEndpoint(selected.provider ?? legacyModelProvider(selected.model))
}

type ProposedModel = { model?: string; modelProfile?: string | null; customProvider?: string | null; engine?: string }

export async function warnForAgentModelChange(ctx: RouteContext, name: string, requested: ProposedModel): Promise<boolean> {
  if (!checksModelDestination(ctx)) return false
  if (requested.model === undefined && requested.customProvider === undefined
      && requested.modelProfile === undefined && requested.engine === undefined) return false
  const before = readJsonObjectForWrite(join(agentDir(name), 'agent-config.json'))
  const after = requested.model === undefined ? { ...before } : withAgentModelChoice(before, requested.model, requested.customProvider, requested.engine)
  if (requested.customProvider !== undefined && requested.model === undefined) after.customProvider = requested.customProvider
  if (requested.modelProfile !== undefined) after.modelProfile = requested.modelProfile
  if (requested.engine !== undefined) after.engine = requested.engine
  return warnForAgentEndpoint(ctx, name, agentEndpoint(name, before), agentEndpoint(name, after))
}

export async function warnForAgentEndpoint(
  ctx: RouteContext, name: string, before: string | null, after: string | null,
): Promise<boolean> {
  if (!checksModelDestination(ctx) || modelEndpointScope(after) !== 'external') return false
  if (modelEndpointScope(before) === 'local') return modelDestinationWarning(ctx, before, after)
  return modelDestinationWarning(ctx, await readRunningModelEndpoint(name), after)
}

export function mainModelEndpoint(
  choice = readMainLocalModelChoice(), customId = readAgentCustomProvider(MAIN_AGENT_ID),
): string | null {
  const local = mainLocalModel(choice, customId)
  if (local) return local.baseUrl
  return customId ? loadCustomProvider(customId)?.baseUrl ?? null : builtInModelEndpoint('claude')
}

export function warnForMainLocalModel(ctx: RouteContext, choice: MainLocalModelChoice): Promise<boolean> {
  if (!checksModelDestination(ctx)) return Promise.resolve(false)
  return warnForAgentEndpoint(ctx, MAIN_AGENT_ID, mainModelEndpoint(), mainModelEndpoint(choice))
}

export function warnForModelEndpointSetting(ctx: RouteContext, key: string, proposed: string): boolean {
  if (!checksModelDestination(ctx)) return false
  if (isLocalModelEndpointSetting(key)) {
    return modelDestinationWarning(ctx, normalizeLocalModelEndpoint(getEffectiveSettingValue(key)),
      normalizeLocalModelEndpoint(proposed), key)
  }
  if (key !== 'AGENT_LOCAL_BASE_URL' && key !== 'OLLAMA_URL') return false
  const effective = (name: string) => String(getEffectiveSettingValue(name) || getSettingFallback(name).value)
  const local = effective('AGENT_LOCAL_BASE_URL')
  const ollama = effective('OLLAMA_URL')
  const value = proposed || String(getSettingFallback(key).value)
  const after = key === 'AGENT_LOCAL_BASE_URL' ? value || ollama : local || value
  return modelDestinationWarning(ctx, local || ollama, after, key)
}
