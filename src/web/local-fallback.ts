import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { localModelBaseUrl, strataModel, strataModelChoice, validMainModelChoice } from '../../scripts/lib/maya.mjs'
import { MAIN_AGENT_ID, STORE_DIR } from '../config.js'
import { decideLocalFallback, type LocalHealth, type LocalSamples } from '../model-fallback.js'
import { logger } from '../logger.js'
import { agentDir, readJsonObjectForWrite, resolveAgentModelDetailed, resolveSavedAgentModel, writeAgentModel } from './agent-config.js'
import { agentSessionName, agentTmuxTarget, restartAgentProcess } from './agent-process.js'
import { atomicWriteFileSync } from './atomic-write.js'
import { hardRestartMarveenChannels } from './channel-monitor.js'
import { readBoundedBody } from './federation/http.js'
import { isFleetFrozen } from './fleet-freeze.js'
import { MAIN_CHANNELS_SESSION } from './main-agent.js'
import { mainLocalModel, readMainLocalModelChoice, writeMainLocalModelChoice } from './main-local-model.js'
import { gateManualRestart } from './manual-restart-gate.js'
import { modelCapacity } from './model-capacity-service.js'
import { readModelSwitchSnapshot, restartWithModelVerification } from './model-switch-status.js'
import { cancelRestartWake } from './restart-wake.js'

type Decision = ReturnType<typeof decideLocalFallback>
type State = {
  revision: string
  enabled: boolean
  backup: boolean
  primary: string
  original: Record<string, unknown>
  maya: string
  strata: string
  secondary: string
  reason: Decision['reason'] | 'manual' | 'failed'
  change?: { at: number; reason: 'outage' | 'recovered' | 'manual' }
}

const directory = () => join(STORE_DIR, 'local-fallback')
const file = (name: string) => join(directory(), createHash('sha256').update(name).digest('hex') + '.json')
const samples = new Map<string, LocalSamples>()
const running = new Set<string>()
const fields = ['model', 'modelMode', 'modelProvider', 'modelProfile']
const configFile = (name: string) => join(agentDir(name), 'agent-config.json')

function read(name: string): State | null {
  if (!existsSync(file(name))) return null
  const state: State = JSON.parse(readFileSync(file(name), 'utf8'))
  if (!state?.revision || typeof state.enabled !== 'boolean' || typeof state.backup !== 'boolean') throw new Error('Invalid local fallback state')
  return state
}

function save(name: string, state: State) {
  mkdirSync(directory(), { recursive: true, mode: 0o700 })
  atomicWriteFileSync(file(name), JSON.stringify(state), { mode: 0o600 })
}

export function forgetLocalFallback(name: string) {
  samples.delete(name)
  if (existsSync(file(name))) unlinkSync(file(name))
}

function loopback(endpoint: string) {
  const host = new URL(endpoint).hostname
  return host === 'localhost' || host === '[::1]' || host.startsWith('127.') && /^127\.\d+\.\d+\.\d+$/.test(host)
}

function selection(name: string) {
  if (name === MAIN_AGENT_ID) {
    const choice = readMainLocalModelChoice()
    const local = mainLocalModel(choice)
    return local && { provider: local.provider, model: local.model, fields: { choice } }
  }
  const { host, runAsUser } = agentTmuxTarget(name)
  if (host || runAsUser) return null
  const resolved = resolveAgentModelDetailed(name)
  if (resolved.launchError || !resolved.choice) return null
  const cfg = readJsonObjectForWrite(configFile(name))
  return { provider: resolved.provider, model: resolved.model,
    fields: Object.fromEntries(fields.filter(key => key in cfg).map(key => [key, cfg[key]])) }
}

function matches(name: string, state: State) {
  if (state.maya !== localModelBaseUrl('maya') || state.strata !== localModelBaseUrl('strata')
    || state.secondary !== strataModel || !loopback(state.maya) || !loopback(state.strata)) return false
  const current = selection(name)
  return state.backup
    ? current?.provider === 'strata' && current.model === state.secondary
    : current?.provider === 'maya' && current.model === state.primary
      && JSON.stringify(current.fields) === JSON.stringify(state.original)
}

export function localFallbackStatus(name: string) {
  try {
    const state = read(name)
    if (!state) return { enabled: false, backup: false, reason: 'disabled' }
    return { enabled: state.enabled, backup: state.backup, primary: state.primary, secondary: state.secondary,
      reason: matches(name, state) ? state.reason : 'changed', change: state.change }
  } catch { return { enabled: false, backup: false, reason: 'failed' } }
}

export function configureLocalFallback(name: string, enabled: boolean) {
  if (running.has(name) && enabled) return false
  const old = read(name)
  if (old?.backup && matches(name, old)) {
    save(name, { ...old, revision: randomUUID(), enabled, reason: enabled ? 'backup' : 'disabled' })
    samples.delete(name)
    return true
  }
  if (!enabled) { forgetLocalFallback(name); return true }
  const current = selection(name)
  const maya = localModelBaseUrl('maya')
  const strata = localModelBaseUrl('strata')
  if (process.platform !== 'linux' || current?.provider !== 'maya' || maya === strata || !loopback(maya) || !loopback(strata)) return false
  save(name, { revision: randomUUID(), enabled, backup: false, primary: current.model, original: current.fields,
    maya, strata, secondary: strataModel, reason: 'monitoring' })
  samples.delete(name)
  return true
}

export async function probeLocalModel(endpoint: string, model: string): Promise<LocalHealth> {
  if (!loopback(endpoint)) return 'unknown'
  try {
    const res = await fetch(endpoint + '/v1/models', { redirect: 'error', signal: AbortSignal.timeout(3000) })
    if (!res.ok) {
      await res.body?.cancel()
      return [502, 503, 504].includes(res.status) ? 'down' : 'unknown'
    }
    const data = JSON.parse(await readBoundedBody(res, 512 * 1024))?.data
    return Array.isArray(data) && data.some(row => row?.id === model) ? 'up' : 'unknown'
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code
    return code && ['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET'].includes(code) ? 'down' : 'unknown'
  }
}

// Verify inference with a new, tool-free request. Never replay any conversation.
async function confirmTarget(name: string, state: State) {
  const provider = state.backup ? 'maya' : 'strata'
  const endpoint = state[provider]
  const model = state.backup ? state.primary : state.secondary
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  let release: (() => void) | undefined
  try {
    release = (await modelCapacity.acquire({ agent: name, provider, endpoint }, controller.signal, () => controller.abort())).release
    const response = await fetch(endpoint + '/v1/messages', {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01', Authorization: 'Bearer ' + provider + '-local' },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'OK' }] }),
    })
    if (!response.ok) { await response.body?.cancel(); return false }
    return JSON.parse(await readBoundedBody(response, 65536))?.type === 'message'
  } catch { return false }
  finally { clearTimeout(timer); release?.() }
}

function writeChoice(name: string, state: State, backup: boolean) {
  if (name === MAIN_AGENT_ID) {
    const choice = backup ? strataModelChoice : state.original.choice
    if (!validMainModelChoice(choice)) throw new Error('Invalid local choice')
    const local = mainLocalModel(choice)
    if (local?.provider !== (backup ? 'strata' : 'maya') || local.model !== (backup ? state.secondary : state.primary)) throw new Error('Local model changed')
    writeMainLocalModelChoice(choice)
  } else if (backup) writeAgentModel(name, strataModelChoice)
  else {
    const cfg = readJsonObjectForWrite(configFile(name))
    for (const key of fields) {
      if (Object.hasOwn(state.original, key)) cfg[key] = state.original[key]
      else delete cfg[key]
    }
    const restored = resolveSavedAgentModel(name, cfg)
    if (restored.provider !== 'maya' || restored.model !== state.primary || restored.launchError) throw new Error('Maya selection changed')
    atomicWriteFileSync(configFile(name), JSON.stringify(cfg, null, 2))
  }
}

export async function checkLocalFallback(name: string, manual = false): Promise<boolean> {
  if (running.has(name) || !existsSync(file(name))) return false
  running.add(name)
  try {
    const state = read(name)
    if (!state || (manual ? !state.backup : !state.enabled)) return false
    const current = () => read(name)?.revision === state.revision && matches(name, state) && !isFleetFrozen()
    if (!current()) { samples.delete(name); return false }
    const note = (reason: State['reason']) => {
      if (state.reason !== reason && current()) save(name, { ...state, reason })
      return false
    }
    const maya = await probeLocalModel(state.maya, state.primary)
    const previous = samples.get(name)
    const needStrata = state.backup || (maya === 'down' && (previous?.failures ?? 0) >= 2)
    const strata = !manual && needStrata ? await probeLocalModel(state.strata, state.secondary) : 'unknown'
    if (!current()) return false
    if (manual) {
      if (maya !== 'up') return note('unavailable')
    } else {
      const decision = decideLocalFallback({ enabled: state.enabled, backup: state.backup, now: Date.now(), maya, strata, idle: true }, previous)
      samples.set(name, decision.samples)
      if (decision.action === 'none') return note(decision.reason)
    }
    const free = () => !modelCapacity.status(name, [], name === MAIN_AGENT_ID).tasks.length
    if (!free()) return note('busy')
    const snapshot = await readModelSwitchSnapshot(name)
    if (snapshot?.state.phase !== 'ready' || !snapshot.observed || !current()) return note('busy')
    if (!await confirmTarget(name, state)) return note('unavailable')
    if (!current()) return false
    const session = name === MAIN_AGENT_ID ? MAIN_CHANNELS_SESSION : agentSessionName(name)
    const gate = await gateManualRestart(session)
    if (gate.reason !== 'idle' || !free() || !current()) return note('busy')
    const after = await readModelSwitchSnapshot(name, false)
    if (after?.observed?.running.identity !== snapshot.observed.running.identity || !free() || !current()) return note('busy')

    const reason = manual ? 'manual' : state.backup ? 'recovered' : 'outage'
    const next: State = { ...state, revision: randomUUID(), backup: !state.backup, reason, change: { reason, at: Date.now() } }
    // Record the original selection before changing it. A mismatch after a
    // crash is inert, and an intervening manual save invalidates the revision.
    save(name, next)
    samples.delete(name)
    try { writeChoice(name, state, next.backup) }
    catch (error) { save(name, { ...state, reason: 'failed' }); throw error }
    const result = await restartWithModelVerification(name, () => {
      if (read(name)?.revision !== next.revision || !matches(name, next) || !free() || isFleetFrozen()) return { ok: false }
      if (name === MAIN_AGENT_ID) return hardRestartMarveenChannels()
      cancelRestartWake(name)
      return restartAgentProcess(name, { fresh: false, ownsResume: true })
    })
    if (!result.ok && read(name)?.revision === next.revision && matches(name, next)) {
      writeChoice(name, state, state.backup)
      save(name, { ...state, reason: 'failed' })
    }
    logger.info({ name, reason, ok: result.ok }, 'Local model fallback')
    return result.ok
  } catch (err) {
    logger.warn({ name, err }, 'Local model fallback check failed')
    return false
  } finally { running.delete(name) }
}
