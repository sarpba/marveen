// Shared by the Claude CLI launchers, the SDK and the installer before dist exists.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'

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
export const mayaBaseUrl = (process.env.MAYA_BASE_URL || settings.MAYA_BASE_URL || 'http://127.0.0.1:8079').replace(/\/+$/, '')

// The CLI needs an auth marker even for a local server that accepts anonymous requests.
export const strataModel = 'qwen3.8-flash-next-huihui-v2-abliterated-ud-q4_k_xl'
export const strataBaseUrl = (process.env.STRATA_BASE_URL || settings.STRATA_BASE_URL || 'http://localhost:8080').replace(/\/+$/, '')
// The selector must distinguish Strata from another endpoint serving the same model ID.
export const strataModelChoice = 'strata:' + strataModel
export const strataContextTokens = 262144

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

const mayaSettings = localModelEnv(mayaBaseUrl, mayaModel, 'maya-local')
const clear = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
]
export function mayaEnv(inherited) {
  const env = { ...inherited, ...mayaSettings }
  for (const key of clear) delete env[key]
  return env
}

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
function shellEnv(settings) {
  return 'unset ' + clear.join(' ') + ' && export ' +
    Object.entries(settings).map(([key, value]) => key + '=' + quote(value)).join(' ') +
    ' && export MARVEEN_LOCAL_TELEGRAM_INBOX=1'
}

export const mayaShellEnv = shellEnv(mayaSettings)
export function mayaShellEnvFor(model) {
  return model === mayaModel ? mayaShellEnv : shellEnv(localModelEnv(mayaBaseUrl, model, 'maya-local'))
}
const strataSettings = {
  ...localModelEnv(strataBaseUrl, strataModel, 'strata-local'),
  CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(strataContextTokens),
}
export const strataShellEnv = shellEnv(strataSettings)
export function readMainModelChoice(storeDir) {
  const path = storeDir ? join(storeDir, 'main-local-model.json') : new URL('../../store/main-local-model.json', import.meta.url)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))?.choice === 'strata' ? 'strata' : 'install'
  } catch (err) {
    if (err.code === 'ENOENT') return 'install'
    throw err
  }
}
