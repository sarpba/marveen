import { join } from 'node:path'
import { resolveLocalModelChoice, legacyStrataModel, type LocalModelSelection } from '../../scripts/lib/maya.mjs'
import { isValidModelId } from '../model-id.js'
import { agentDir, readJsonObjectForWrite } from './agent-config.js'
import { loadCustomProvider } from './custom-providers.js'
import type { BuiltInModelProvider } from './model-provider.js'

export type ModelMigrationPreview =
  | { status: 'preserved' | 'choose'; model: string | null }
  | { status: 'unreadable'; model: null }
  | {
      status: 'proposal'
      model: string
      proposed: { model: string; modelProvider: BuiltInModelProvider; modelMode: 'fixed' | 'inherit' }
      choice: string
    }

/** Only explicit provider evidence can produce a proposal. A model name alone may be shared by several backends. */
export function previewAgentModelConfig(config: Record<string, unknown>): ModelMigrationPreview {
  const legacySelection = !config.modelProvider && resolveLocalModelChoice(config.model)
  const model = typeof config.model === 'string' && (isValidModelId(config.model) || legacySelection) ? config.model : null
  const custom = typeof config.customProvider === 'string' ? config.customProvider.trim() : ''
  if (config.engine === 'codex') return { status: 'preserved', model }
  if (custom) return { status: loadCustomProvider(custom) ? 'preserved' : 'choose', model }
  if (!model) return { status: config.model ? 'choose' : 'preserved', model }

  const proposal = (selection: LocalModelSelection): ModelMigrationPreview => ({
    status: 'proposal', model, choice: selection.choice,
    proposed: { model: selection.model, modelProvider: selection.provider, modelMode: selection.mode },
  })

  if (config.modelProvider === 'maya') {
    const selection = resolveLocalModelChoice(model, { provider: 'maya', mode: config.modelMode })
    if (!selection) return { status: 'choose', model }
    if (config.modelMode === 'inherit' || config.modelMode === 'fixed') return { status: 'preserved', model }
    return proposal(selection)
  }
  if (config.modelProvider === 'strata') {
    if (model === legacyStrataModel || config.modelMode === 'fixed') return { status: 'preserved', model }
    return { status: 'choose', model }
  }
  if (config.modelProvider === 'claude') return { status: model.startsWith('claude-') ? 'preserved' : 'choose', model }
  if (config.modelProvider === 'deepseek' || config.modelProvider === 'minimax'
      || config.modelProvider === 'openrouter' || config.modelProvider === 'ollama') return { status: 'preserved', model }
  return legacySelection ? proposal(legacySelection) : { status: 'choose', model }
}

export function previewAgentModelMigration(name: string): ModelMigrationPreview {
  try { return previewAgentModelConfig(readJsonObjectForWrite(join(agentDir(name), 'agent-config.json'))) }
  catch { return { status: 'unreadable', model: null } }
}
