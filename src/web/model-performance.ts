import { resolveLocalModelChoice } from '../../scripts/lib/maya.mjs'
import { contextWindowForModel } from '../context-guard.js'
import { getLastAgentQueueMeasurement } from '../db.js'
import { readAgentCustomProvider, readAgentCustomProviderContextTokens, resolveAgentModelDetailed } from './agent-config.js'
import { readSessionModelMeasurements } from './active-model.js'
import { readLocalModelEndpointHealth } from './local-model-catalog.js'
import { modelCapacityStatus } from './model-capacity-service.js'
import { observeAgentModelLaunch, type ModelSwitchSnapshot } from './model-switch-status.js'

type ModelContext = { tokens: number | null; source: 'process' | 'configured' | 'model' | 'unknown' }
type EndpointHealth = { status: 'reachable' | 'unavailable' | 'replied' | 'unmeasured'; checkedAt: number | null }

function modelContext(name: string, snapshot: ModelSwitchSnapshot | null, sameProcess: boolean): ModelContext {
  const observed = sameProcess ? snapshot?.observed : null
  if (observed?.contextTokens) return { tokens: observed.contextTokens, source: 'process' }
  const model = observed?.running ?? snapshot?.target
  if (!model?.model) return { tokens: null, source: 'unknown' }
  if (model.provider === 'maya' || model.provider === 'strata') {
    const local = resolveLocalModelChoice(model.model, { provider: model.provider })
    if (local?.contextTokens) return { tokens: local.contextTokens, source: 'model' }
    return { tokens: null, source: 'unknown' }
  }
  if (model.provider === 'gateway' && readAgentCustomProvider(name)) {
    // A changed custom setting can describe the next launch only.
    const tokens = !observed ? readAgentCustomProviderContextTokens(name) : null
    return tokens ? { tokens, source: 'configured' } : { tokens: null, source: 'unknown' }
  }
  const window = contextWindowForModel(model.model)
  return window.known ? { tokens: window.limit, source: 'model' } : { tokens: null, source: 'unknown' }
}

export async function readAgentModelPerformance(name: string, snapshot: ModelSwitchSnapshot | null) {
  const target = snapshot?.target
  const observed = snapshot?.observed
  let endpoint: EndpointHealth = { status: 'unmeasured', checkedAt: null }
  if (target?.endpoint && (target.provider === 'maya' || target.provider === 'strata')) {
    const result = await readLocalModelEndpointHealth(target.endpoint)
    endpoint = { status: result.reachable ? 'reachable' : 'unavailable', checkedAt: result.checkedAt }
  }

  // The endpoint check can take time. Do not attribute a response to a pane replaced while it ran.
  const current = observed ? await observeAgentModelLaunch(name) : null
  const sameProcess = !!observed && current?.running.identity === observed.running.identity
  const measured = current && sameProcess ? readSessionModelMeasurements(current.pid, current.procStart, current.configDir) : null
  const response = measured?.response ?? null
  if (endpoint.status === 'unmeasured' && response && current?.running.provider === target?.provider
    && current?.running.endpoint === target?.endpoint) {
    endpoint = { status: 'replied', checkedAt: response.at }
  }
  return {
    selectedModel: target?.model ?? resolveAgentModelDetailed(name).model,
    response,
    turn: measured?.turn ?? null,
    queue: getLastAgentQueueMeasurement(name),
    endpoint,
    context: modelContext(name, snapshot, sameProcess),
    capacity: {
      ...modelCapacityStatus(name),
      managed: sameProcess && current ? current.capacityManaged : null,
    },
  }
}

export async function readCurrentResponseModel(name: string): Promise<string | null> {
  const process = await observeAgentModelLaunch(name)
  if (!process) return null
  return readSessionModelMeasurements(process.pid, process.procStart, process.configDir)?.response?.model ?? null
}
