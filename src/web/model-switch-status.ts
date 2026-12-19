import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AGENT_LOCAL_BASE_URL, CHANNEL_PROVIDER, MAIN_AGENT_ID, STORE_DIR, SUBAGENT_INBOX_TEE } from '../config.js'
import { channelStateDir, readChannelToken } from '../channel-provider.js'
import { getClaudePidForSessionAsync, probeChannelPluginLivenessAsync, type PluginLiveness } from '../channel-coordinator/liveness.js'
import { isValidModelId } from '../model-id.js'
import { managedCapacityTarget, modelCapacityPrefix } from '../../scripts/lib/model-capacity-route.mjs'
import {
  agentDir, readAgentCustomProvider, readAgentEngineConfigSafe, readAgentExtraChannels, resolveAgentModelDetailed,
} from './agent-config.js'
import { agentSessionName, agentTmuxTarget, resolveAgentProvider } from './agent-process.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { readConfiguredMainModel, readExtraChannelPluginIds } from './channel-monitor.js'
import { listCustomProviders, loadCustomProvider } from './custom-providers.js'
import { launchableInstallDefault } from './default-model-guard.js'
import { mainChannelUnconfigured } from './main-channel-configured.js'
import { MAIN_CHANNELS_SESSION } from './main-agent.js'
import { mainLocalModel } from './main-local-model.js'
import { resolveOpenRouterModel } from './openrouter-models.js'
import { logger } from '../logger.js'
import { builtInModelEndpoint, legacyModelProvider } from './model-provider.js'

type Provider = 'maya' | 'strata' | 'claude' | 'gateway'
type TelegramMode = 'local' | 'native'
type Model = { model: string | null; provider: Provider; providerLabel?: string }
type Target = Model & { model: string; endpoint: string; telegram: TelegramMode | null }
type ProcessModel = Model & { identity: string; endpoint: string; telegram: TelegramMode }
type Observation = { pid: number; procStart: string; configDir?: string; contextTokens: number | null; capacityManaged: boolean; running: ProcessModel }
type Attempt = { target: string; before: string | null; until: number; failed: boolean }

export type ModelSwitchPhase = 'ready' | 'pending' | 'checking' | 'stopped' | 'failed' | 'channel-down' | 'unverified'
export type ModelSwitchState = { saved: Model; running: Model | null; phase: ModelSwitchPhase }
export type ModelSwitchSnapshot = { state: ModelSwitchState; target: Target; observed: Observation | null | undefined }

const VERIFY_WINDOW_MS = 120_000
const inFlight = new Set<string>()
const main = (name: string) => name === MAIN_AGENT_ID
const sessionFor = (name: string) => main(name) ? MAIN_CHANNELS_SESSION : agentSessionName(name)
const trimEndpoint = (url: string) => url.replace(/\/+$/, '')
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const attemptDir = () => join(STORE_DIR, 'model-switches')
const attemptFile = (name: string) => join(attemptDir(), digest(name) + '.json')
const targetId = ({ model, provider, endpoint, telegram }: Target) => digest(JSON.stringify([model, provider, endpoint, telegram]))

function readAttempt(name: string, target: Target): Attempt | null {
  try {
    const raw = JSON.parse(readFileSync(attemptFile(name), 'utf8')) as Attempt
    return raw.target === targetId(target) && Number.isFinite(raw.until) ? raw : null
  } catch { return null }
}

function writeAttempt(name: string, attempt: Attempt): void {
  mkdirSync(attemptDir(), { recursive: true, mode: 0o700 })
  atomicWriteFileSync(attemptFile(name), JSON.stringify(attempt), { mode: 0o600 })
}

function verificationSupported(name: string): boolean {
  if (process.platform !== 'linux') return false
  if (main(name)) return true
  const { host, runAsUser } = agentTmuxTarget(name)
  return !host && !runAsUser && readAgentEngineConfigSafe(name).engine === 'claude'
}

function gatewayLabel(endpoint: string): string | undefined {
  const configured = listCustomProviders().filter(provider => trimEndpoint(provider.baseUrl) === endpoint)
  if (configured.length === 1) return configured[0]!.label
  if (endpoint === builtInModelEndpoint('deepseek')) return 'DeepSeek'
  if (endpoint === builtInModelEndpoint('minimax')) return 'MiniMax'
  if (endpoint === builtInModelEndpoint('openrouter')) return 'OpenRouter'
  if (endpoint === trimEndpoint(AGENT_LOCAL_BASE_URL)) return 'Ollama'
  return undefined
}

async function savedModel(name: string): Promise<Target> {
  const customId = readAgentCustomProvider(name)
  const custom = customId ? loadCustomProvider(customId) : null
  if (main(name)) {
    const local = mainLocalModel()
    const telegram = (CHANNEL_PROVIDER === 'telegram' || readExtraChannelPluginIds().includes('telegram@claude-plugins-official'))
      && !mainChannelUnconfigured('telegram')
    return {
      model: local?.model ?? (customId ? resolveAgentModelDetailed(name).model : readConfiguredMainModel()),
      provider: local ? local.label === 'Strata' ? 'strata' : 'maya' : customId ? 'gateway' : 'claude',
      providerLabel: local ? undefined : custom?.label,
      endpoint: trimEndpoint(local?.baseUrl ?? custom?.baseUrl ?? ''),
      telegram: telegram ? local && CHANNEL_PROVIDER === 'telegram' ? 'local' : 'native' : null,
    }
  }
  const resolved = resolveAgentModelDetailed(name)
  const builtIn = resolved.provider ?? legacyModelProvider(resolved.model)
  const provider = customId ? 'gateway' : builtIn === 'maya' || builtIn === 'strata' || builtIn === 'claude' ? builtIn : 'gateway'
  const rawModel = resolved.source === 'default' && provider !== 'maya' && provider !== 'strata'
    ? await launchableInstallDefault(`agent:${name}`) : resolved.model
  const model = provider === 'gateway' && !customId && builtIn === 'openrouter' ? resolveOpenRouterModel(rawModel) : rawModel
  const endpoint = provider === 'claude' ? '' : customId ? custom?.baseUrl ?? '' : builtInModelEndpoint(builtIn)
  const telegram = (resolveAgentProvider(name) === 'telegram' || readAgentExtraChannels(name).includes('telegram'))
    && !!readChannelToken('telegram', join(channelStateDir('telegram', agentDir(name)), '.env'))
  return {
    model, provider, endpoint: trimEndpoint(endpoint),
    providerLabel: provider === 'gateway' ? custom?.label ?? gatewayLabel(trimEndpoint(endpoint)) : undefined,
    telegram: telegram ? provider === 'strata' && !SUBAGENT_INBOX_TEE ? 'local' : 'native' : null,
  }
}

/** Only the model fields are returned. The process environment may contain credentials. */
export function processModelFromLaunch(environ: string, cmdline: string) {
  const entries = environ.split('\0')
  const value = (key: string) => entries.find(entry => entry.startsWith(key + '='))?.slice(key.length + 1) ?? ''
  const transport = trimEndpoint(value('ANTHROPIC_BASE_URL'))
  const endpoint = managedCapacityTarget(transport)?.endpoint ?? transport
  const localAuth = value('ANTHROPIC_AUTH_TOKEN')
  const provider: Provider = endpoint && localAuth === 'strata-local' ? 'strata'
    : endpoint && localAuth === 'maya-local' ? 'maya'
    : endpoint && endpoint !== 'https://api.anthropic.com' ? 'gateway' : 'claude'
  const args = cmdline.split('\0')
  const flagIndex = args.indexOf('--model')
  const flag = flagIndex >= 0 ? args[flagIndex + 1] : args.find(arg => arg.startsWith('--model='))?.slice(8)
  const launch = flag || value('MARVEEN_LAUNCHED_MODEL')
  const model = (provider !== 'claude' && value('ANTHROPIC_MODEL')) || launch || value('ANTHROPIC_MODEL')
  const telegram: TelegramMode = value('MARVEEN_TELEGRAM_BUTTON_QUEUE') === '1' ? 'local' : 'native'
  return { model: isValidModelId(model) ? model : null, provider, endpoint: provider === 'claude' ? '' : endpoint, telegram }
}

async function observeProcess(name: string): Promise<Observation | null | undefined> {
  const pid = await getClaudePidForSessionAsync(sessionFor(name))
  if (pid === null) return null
  try {
    const proc = `/proc/${pid}`
    const [environ, cmdline, stat] = await Promise.all([
      readFile(join(proc, 'environ'), 'utf8'), readFile(join(proc, 'cmdline'), 'utf8'), readFile(join(proc, 'stat'), 'utf8'),
    ])
    // Field 22, process start time. The executable name in parentheses can contain spaces.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const started = fields[19]
    if (fields[0] === 'Z' || !started || !/^\d+$/.test(started) || !environ) return undefined
    const configDir = /(?:^|\0)CLAUDE_CONFIG_DIR=([^\0]+)/.exec(environ)?.[1]
    const contextTokens = Number(/(?:^|\0)CLAUDE_CODE_MAX_CONTEXT_TOKENS=(\d+)(?:\0|$)/.exec(environ)?.[1])
    const transport = /(?:^|\0)ANTHROPIC_BASE_URL=([^\0]+)/.exec(environ)?.[1] ?? ''
    const running = processModelFromLaunch(environ, cmdline)
    return {
      pid, procStart: started, configDir,
      contextTokens: Number.isSafeInteger(contextTokens) && contextTokens > 0 ? contextTokens : null,
      capacityManaged: transport.includes(modelCapacityPrefix) && !!running.endpoint && transport !== running.endpoint,
      running: { identity: `${pid}:${started}`, ...running },
    }
  } catch { return undefined }
}

export async function readRunningModelEndpoint(name: string): Promise<string | null> {
  if (!verificationSupported(name)) return null
  const process = await observeProcess(name)
  if (!process) return null
  return process.running.endpoint || builtInModelEndpoint('claude')
}

function matchesTarget(target: Target, running: ProcessModel): boolean {
  return target.model === running.model && target.provider === running.provider
    && target.endpoint === running.endpoint && (!target.telegram || target.telegram === running.telegram)
}

export function modelSwitchPhase(
  target: Target, running: ProcessModel | null | undefined, receiver: PluginLiveness,
  attempt: Attempt | null, now: number,
): ModelSwitchPhase {
  const newProcess = !attempt || attempt.before !== running?.identity
  if (running && newProcess && matchesTarget(target, running) && receiver === 'alive') return 'ready'
  if (attempt && !attempt.failed && now < attempt.until) return 'checking'
  if (running === undefined || running?.model === null) return 'unverified'
  if (!running) return 'stopped'
  if (attempt && (!newProcess || !matchesTarget(target, running))) return 'failed'
  if (!matchesTarget(target, running)) return 'pending'
  return receiver === 'down' ? 'channel-down' : 'unverified'
}

export async function readModelSwitchSnapshot(name: string, verifyReceiver = true): Promise<ModelSwitchSnapshot | null> {
  if (!verificationSupported(name)) return null
  const target = await savedModel(name)
  const attempt = readAttempt(name, target)
  let observed = await observeProcess(name)
  let receiver: PluginLiveness = 'unknown'
  if (observed && matchesTarget(target, observed.running) && (verifyReceiver || !target.telegram)) {
    receiver = target.telegram ? await probeChannelPluginLivenessAsync(
      observed.pid, 'telegram', main(name) ? undefined : name, { strictTree: true, requireTelegramPoll: true },
    ) : 'alive'
    // A replacement while the receiver probe ran cannot confirm the old process.
    const after = await observeProcess(name)
    if (after?.running.identity !== observed.running.identity) {
      observed = after
      receiver = 'unknown'
    }
  }
  const running = observed === null ? null : observed?.running
  const state = {
    saved: { model: target.model, provider: target.provider, providerLabel: target.providerLabel },
    running: running ? {
      model: running.model, provider: running.provider,
      providerLabel: running.provider === 'gateway' ? gatewayLabel(running.endpoint) : undefined,
    } : null,
    phase: modelSwitchPhase(target, running, receiver, attempt, Date.now()),
  }
  return { state, target, observed }
}

export async function readModelSwitchStatus(name: string): Promise<ModelSwitchState | null> {
  return (await readModelSwitchSnapshot(name))?.state ?? null
}

export async function observeAgentModelLaunch(name: string): Promise<Observation | null | undefined> {
  return verificationSupported(name) ? observeProcess(name) : undefined
}

/** Keep the verification request across dashboard restarts. A failed launch
 * leaves the saved choice intact and is reported alongside the observed process. */
export async function restartWithModelVerification(
  name: string, restart: () => { ok: boolean; error?: string } | Promise<{ ok: boolean; error?: string }>,
): Promise<{ ok: boolean; error?: string; modelVerification?: true }> {
  if (!verificationSupported(name)) return restart()
  if (inFlight.has(name)) return { ok: false, error: 'A model restart is already in progress.' }
  inFlight.add(name)
  try {
    const target = await savedModel(name)
    const observed = await observeProcess(name)
    const attempt: Attempt = {
      target: targetId(target), before: observed?.running.identity ?? null, until: Date.now() + VERIFY_WINDOW_MS, failed: false,
    }
    writeAttempt(name, attempt)
    try {
      const result = await restart()
      if (!result.ok) writeAttempt(name, { ...attempt, failed: true })
      return { ...result, modelVerification: true }
    } catch (err) {
      writeAttempt(name, { ...attempt, failed: true })
      throw err
    }
  } catch (err) {
    logger.warn({ agent: name, code: (err as NodeJS.ErrnoException)?.code }, 'Model restart or verification could not start')
    return { ok: false, error: 'Could not start the verified model restart.' }
  } finally { inFlight.delete(name) }
}
