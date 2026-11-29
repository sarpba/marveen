// Shared by the Claude CLI launchers, the SDK and the installer before dist exists.
import { readFileSync } from 'node:fs'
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
export function localModelFor(model) {
  return mayaEnabled && (model.startsWith('claude-') || model === shippedModel) ? mayaModel : model
}
export const mayaBaseUrl = (process.env.MAYA_BASE_URL || settings.MAYA_BASE_URL || 'http://127.0.0.1:8079').replace(/\/+$/, '')

// The CLI needs an auth marker even for a local server that accepts anonymous requests.
const localEnv = {
  ANTHROPIC_BASE_URL: mayaBaseUrl,
  ANTHROPIC_AUTH_TOKEN: 'maya-local',
  ANTHROPIC_MODEL: mayaModel,
  ANTHROPIC_DEFAULT_OPUS_MODEL: mayaModel,
  ANTHROPIC_DEFAULT_SONNET_MODEL: mayaModel,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: mayaModel,
  CLAUDE_CODE_SUBAGENT_MODEL: mayaModel,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
}
const clear = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
]
export function mayaEnv(inherited) {
  const env = { ...inherited, ...localEnv }
  for (const key of clear) delete env[key]
  return env
}

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
export const mayaShellEnv = 'unset ' + clear.join(' ') + ' && export ' +
  Object.entries(localEnv).map(([key, value]) => key + '=' + quote(value)).join(' ')
