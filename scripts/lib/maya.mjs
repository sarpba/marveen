// Shared by the Claude CLI launchers, the SDK and the installer before dist exists.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { fileURLToPath } from 'node:url'
import { isValidModelId } from './model-id.mjs'
import { makeModelCapacityUrl } from './model-capacity-route.mjs'

let settings = {}
try {
  settings = parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8'))
} catch (err) {
  if (err.code !== 'ENOENT') throw err
}
const backend = process.env.MARVEEN_MODEL_BACKEND || settings.MARVEEN_MODEL_BACKEND || 'maya'
if (!['maya', 'anthropic'].includes(backend)) throw new Error('Unknown MARVEEN_MODEL_BACKEND: ' + backend)
export const mayaEnabled = backend === 'maya'
const shippedModel = 'deepseek-v4.1-flash-unsloth-ud-q4_k_xl-kiwimaker-abliterated'
export const mayaModel = process.env.MAYA_MODEL || settings.MAYA_MODEL || shippedModel
export const mayaModelChoice = 'maya:default'
export const mayaFixedModelPrefix = 'maya:model:'
export function isKnownMayaModel(model) {
  return model === mayaModel || model === shippedModel
}
export function localModelFor(model) {
  return mayaEnabled && (model.startsWith('claude-') || isKnownMayaModel(model)) ? mayaModel : model
}
// The CLI needs an auth marker even for a local server that accepts anonymous requests.
export const legacyStrataModel = 'qwen3.8-flash-next-huihui-v2-abliterated-ud-q4_k_xl'
export const strataModel = process.env.STRATA_MODEL || settings.STRATA_MODEL || 'qwen4-35b-a3b-ud-q4_k_xl'
if (!isValidModelId(strataModel)) throw new Error('Invalid STRATA_MODEL')
// The selector must distinguish Strata from another endpoint serving the same model ID.
export const strataModelChoice = strataModel === legacyStrataModel ? 'strata:' + strataModel : 'strata:model:' + strataModel
export const strataFixedModelPrefix = 'strata:model:'
export const strataContextTokens = 262144

export const localModelEndpointDefaults = {
  MAYA_BASE_URL: 'http://127.0.0.1:8079',
  STRATA_BASE_URL: 'http://localhost:8080',
}

export function isLocalModelEndpointSetting(key) {
  return Object.hasOwn(localModelEndpointDefaults, key)
}

export function normalizeLocalModelEndpoint(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\s\\?#]/.test(raw)) return null
  try {
    const url = new URL(raw)
    if (url.username || url.password) return null
    return url.href.replace(/\/+$/, '')
  } catch {
    return null
  }
}

export function localModelEndpointFromEnv(key) {
  return process.env[key] || settings[key] || undefined
}

export function localModelBaseUrl(provider) {
  const key = provider === 'strata' ? 'STRATA_BASE_URL' : 'MAYA_BASE_URL'
  let overrides
  try {
    overrides = JSON.parse(readFileSync(new URL('../../store/config-overrides.json', import.meta.url), 'utf8'))
  } catch (err) {
    // Match the settings store's fallback when the override file is unreadable.
    if (!(err instanceof SyntaxError) && typeof err.code !== 'string') throw err
  }
  const endpoint = normalizeLocalModelEndpoint(overrides?.[key] ?? localModelEndpointFromEnv(key) ?? localModelEndpointDefaults[key])
  if (!endpoint) throw new Error('Invalid local model endpoint in ' + key)
  return endpoint
}

export const mayaBaseUrl = localModelBaseUrl('maya')
export const strataBaseUrl = localModelBaseUrl('strata')

/** Resolve a picker value or the separate provider and model fields saved by the dashboard. */
export function resolveLocalModelChoice(value, { provider, mode, baseUrl } = {}) {
  let model = value
  if (!provider && typeof value === 'string') {
    if (value === mayaModelChoice) {
      provider = 'maya'
      mode = 'inherit'
    } else if (value === 'strata:' + legacyStrataModel) {
      provider = 'strata'
      model = legacyStrataModel
    } else if (value.startsWith(mayaFixedModelPrefix)) {
      provider = 'maya'
      model = value.slice(mayaFixedModelPrefix.length)
    } else if (value.startsWith(strataFixedModelPrefix)) {
      provider = 'strata'
      model = value.slice(strataFixedModelPrefix.length)
    }
  }
  if (provider === 'maya' && mode === 'inherit') model = mayaModel
  if (!isValidModelId(model)) return null
  if (provider === 'maya') {
    const inherits = mode === 'inherit'
    return { provider, model, baseUrl: baseUrl ?? localModelBaseUrl(provider), contextTokens: null,
      mode: inherits ? 'inherit' : 'fixed', choice: inherits ? mayaModelChoice : mayaFixedModelPrefix + model }
  }
  if (provider === 'strata') {
    const standard = model === legacyStrataModel
    return { provider, model, baseUrl: baseUrl ?? localModelBaseUrl(provider), contextTokens: standard ? strataContextTokens : null,
      mode: 'fixed', choice: standard ? 'strata:' + legacyStrataModel : strataFixedModelPrefix + model }
  }
  return null
}

export function validMainModelChoice(choice) {
  return choice === 'install' || choice === 'strata' || resolveLocalModelChoice(choice) !== null
}

export function resolveMainModelChoice(choice, hasCustomProvider = false) {
  if (choice === 'install') return mayaEnabled && !hasCustomProvider ? resolveLocalModelChoice(mayaModelChoice) : null
  return resolveLocalModelChoice(choice === 'strata' ? strataModelChoice : choice)
}

export function resolveWorkerModelChoice(override, useMaya = mayaEnabled) {
  if (!override) {
    const main = readMainModelChoice()
    if (main !== 'install') return { ...resolveMainModelChoice(main), ignored: false }
  }
  const explicit = (override === 'strata' ? resolveMainModelChoice(override) : resolveLocalModelChoice(override)) ??
    (isKnownMayaModel(override) ? resolveLocalModelChoice(mayaModelChoice) : null)
  const selection = explicit ?? (useMaya ? resolveLocalModelChoice(mayaModelChoice) : null)
  return selection ? { ...selection, ignored: !!override && !explicit } : null
}

function localModelEnv(baseUrl, model, authToken) {
  return {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: authToken,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  }
}

const clear = [
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'ANTHROPIC_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
]
function settingsFor(selection) {
  const settings = localModelEnv(selection.baseUrl, selection.model, selection.provider + '-local')
  if (selection.contextTokens !== null) settings.CLAUDE_CODE_MAX_CONTEXT_TOKENS = String(selection.contextTokens)
  return settings
}

export function localModelProcessEnv(selection, inherited, capacityAgent) {
  const env = { ...inherited }
  for (const key of clear) delete env[key]
  const resolved = settingsFor(selection)
  if (capacityAgent && process.platform === 'linux') {
    resolved.ANTHROPIC_BASE_URL = makeModelCapacityUrl({ agent: capacityAgent, provider: selection.provider, endpoint: selection.baseUrl })
  }
  return { ...env, ...resolved }
}

export function mayaEnv(inherited) {
  return localModelProcessEnv(resolveLocalModelChoice(mayaModelChoice), inherited)
}

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
const capacityHelper = fileURLToPath(new URL('../model-capacity-url.mjs', import.meta.url))
export function localModelShellEnv(selection, capacityAgent) {
  const capacityEnv = capacityAgent && process.platform === 'linux'
    ? ' && _marveen_model_url="$(' +
      [process.execPath, capacityHelper, capacityAgent, selection.provider, selection.baseUrl].map(quote).join(' ') +
      ')" && export ANTHROPIC_BASE_URL="$_marveen_model_url" && unset _marveen_model_url'
    : ''
  return 'unset ' + clear.join(' ') + ' && export ' +
    Object.entries(settingsFor(selection)).map(([key, value]) => key + '=' + quote(value)).join(' ') + capacityEnv +
    ' && export MARVEEN_LOCAL_TELEGRAM_INBOX=1'
}

export const mayaShellEnv = localModelShellEnv(resolveLocalModelChoice(mayaModelChoice))
export function mayaShellEnvFor(model) {
  return localModelShellEnv(resolveLocalModelChoice(model, { provider: 'maya' }))
}
export const strataShellEnv = localModelShellEnv(resolveLocalModelChoice(strataModelChoice))
export function readMainModelChoice(storeDir) {
  const path = storeDir ? join(storeDir, 'main-local-model.json') : new URL('../../store/main-local-model.json', import.meta.url)
  try {
    const choice = JSON.parse(readFileSync(path, 'utf8'))?.choice
    if (choice == null) return 'install'
    if (!validMainModelChoice(choice)) throw new Error('Invalid saved main local model choice')
    return choice
  } catch (err) {
    if (err.code === 'ENOENT') return 'install'
    throw err
  }
}
