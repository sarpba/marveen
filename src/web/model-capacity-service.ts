import { localModelBaseUrl } from '../../scripts/lib/maya.mjs'
import { readModelCapacityTarget } from '../../scripts/lib/model-capacity-route.mjs'
import { MAIN_AGENT_ID, STORE_DIR } from '../config.js'
import { getEffectiveSettingValue } from '../settings-store.js'
import { ModelCapacity } from './model-capacity.js'

const endpointKeys = { maya: 'MAYA_MAX_CONCURRENT', strata: 'STRATA_MAX_CONCURRENT' } as const
const providers = ['maya', 'strata'] as const

function positiveInt(key: string, fallback: number): number {
  try {
    const number = Number(getEffectiveSettingValue(key))
    return Number.isSafeInteger(number) && number > 0 ? number : fallback
  } catch { return fallback }
}

function sharesEndpoint(provider: typeof providers[number], endpoint: string): boolean {
  try { return localModelBaseUrl(provider) === endpoint } catch { return false }
}

export const modelCapacity = new ModelCapacity({
  endpoint: target => {
    const limits = providers.filter(provider => provider === target.provider || sharesEndpoint(provider, target.endpoint))
    return Math.min(...limits.map(provider => positiveInt(endpointKeys[provider], 1)))
  },
  agent: () => positiveInt('MODEL_AGENT_MAX_CONCURRENT', 1),
  waitMs: () => positiveInt('MODEL_CAPACITY_QUEUE_TIMEOUT_SEC', 120) * 1000,
})

export const modelCapacityProxyDependencies = {
  capacity: modelCapacity,
  readTarget: (part: string) => readModelCapacityTarget(part, STORE_DIR),
  runTimeoutMs: () => positiveInt('MODEL_CAPACITY_RUN_TIMEOUT_SEC', 900) * 1000,
}

export function modelCapacityStatus(agent: string) {
  return modelCapacity.status(agent, providers.map(provider => ({ provider, endpoint: localModelBaseUrl(provider), agent })), agent === MAIN_AGENT_ID)
}

export function resumeCapacityAfterSettingChange(key: string): void {
  if (key === 'MODEL_AGENT_MAX_CONCURRENT' || providers.some(provider => endpointKeys[provider] === key)) modelCapacity.pump()
}
