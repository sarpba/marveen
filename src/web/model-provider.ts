import { AGENT_LOCAL_BASE_URL } from '../config.js'
import { localModelBaseUrl, mayaEnabled, mayaModel, strataModelChoice } from '../../scripts/lib/maya.mjs'

export type BuiltInModelProvider = 'maya' | 'strata' | 'claude' | 'deepseek' | 'minimax' | 'openrouter' | 'ollama'

export const claudeModelPrefix = 'claude:'

export function explicitModelChoice(raw: string): { provider: BuiltInModelProvider; model: string } | null {
  if (raw.startsWith(claudeModelPrefix)) return { provider: 'claude', model: raw.slice(claudeModelPrefix.length) }
  const match = /^provider:(deepseek|minimax|openrouter|ollama):(.*)$/.exec(raw)
  return match ? { provider: match[1] as BuiltInModelProvider, model: match[2]! } : null
}

/** The convention used by the legacy picker. Explicit selections bypass it. */
export function legacyModelProvider(model: string): BuiltInModelProvider {
  if (model === strataModelChoice) return 'strata'
  if (mayaEnabled && model === mayaModel) return 'maya'
  if (model.startsWith('claude-')) return 'claude'
  if (model.startsWith('deepseek-')) return 'deepseek'
  if (model.startsWith('minimax-')) return 'minimax'
  if (model.startsWith('openrouter-auto:') || model.includes('/')) return 'openrouter'
  return 'ollama'
}

export function builtInModelEndpoint(provider: BuiltInModelProvider, ollama = AGENT_LOCAL_BASE_URL): string {
  switch (provider) {
    case 'maya':
    case 'strata': return localModelBaseUrl(provider)
    case 'claude': return 'https://api.anthropic.com'
    case 'deepseek': return 'https://api.deepseek.com/anthropic'
    case 'minimax': return 'https://api.minimax.io/anthropic'
    case 'openrouter': return 'https://openrouter.ai/api'
    case 'ollama': return ollama
  }
}
