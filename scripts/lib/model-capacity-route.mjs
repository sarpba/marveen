import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

export const modelCapacityPrefix = '/_model-capacity/'
const storeDir = fileURLToPath(new URL('../../store', import.meta.url))
const agentId = /^[\p{L}\p{N}_.-]{1,128}$/u
const routePart = /^([A-Za-z0-9_-]{1,4096})\.([A-Za-z0-9_-]{43})$/

function installEnv() {
  try { return parseEnv(readFileSync(new URL('../../.env', import.meta.url), 'utf8')) }
  catch (err) { if (err.code === 'ENOENT') return {}; throw err }
}

export function mainCapacityAgent() {
  return installEnv().MAIN_AGENT_ID ?? 'marveen'
}

export function defaultCapacityOrigin() {
  const env = installEnv()
  const port = Number(env.WEB_PORT ?? 3420)
  let host = env.WEB_HOST ?? '127.0.0.1'
  if (host === '0.0.0.0') host = '127.0.0.1'
  if (host === '::') host = '::1'
  if (host.includes(':') && !host.startsWith('[')) host = '[' + host + ']'
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid model capacity port')
  return new URL(`http://${host}:${port}`).origin
}

function loadKey(directory, create) {
  const path = join(directory, '.model-capacity-key')
  try { return readFileSync(path) } catch (err) { if (!create || err.code !== 'ENOENT') throw err }
  mkdirSync(directory, { recursive: true })
  const tmp = path + '.' + randomBytes(8).toString('hex')
  writeFileSync(tmp, randomBytes(32), { flag: 'wx', mode: 0o600 })
  try {
    linkSync(tmp, path)
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
  } finally { unlinkSync(tmp) }
  return readFileSync(path)
}

function normalizeTarget(value) {
  if (!value || typeof value.agent !== 'string' || !agentId.test(value.agent) || !['maya', 'strata'].includes(value.provider)
    || typeof value.endpoint !== 'string' || value.endpoint.length > 2000) return null
  try {
    const url = new URL(value.endpoint)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
      || url.pathname.startsWith(modelCapacityPrefix)) return null
    return { agent: value.agent, provider: value.provider, endpoint: url.href.replace(/\/+$/, '') }
  } catch { return null }
}

function signature(payload, key) {
  if (key.length !== 32) throw new Error('Invalid model capacity signing key')
  return createHmac('sha256', key).update(payload).digest()
}

export function makeModelCapacityUrl(target, origin = defaultCapacityOrigin(), directory = storeDir) {
  const normalized = normalizeTarget(target)
  if (!normalized) throw new Error('Invalid model capacity target')
  const payload = Buffer.from(JSON.stringify(normalized)).toString('base64url')
  const mac = signature(payload, loadKey(directory, true)).toString('base64url')
  return origin + modelCapacityPrefix + payload + '.' + mac
}

export function readModelCapacityTarget(part, directory = storeDir) {
  const match = routePart.exec(part)
  if (!match) return null
  try {
    const [, payload, mac] = match
    if (!timingSafeEqual(Buffer.from(mac, 'base64url'), signature(payload, loadKey(directory, false)))) return null
    return normalizeTarget(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')))
  } catch { return null }
}

export function managedCapacityTarget(baseUrl) {
  try {
    const url = new URL(baseUrl)
    return url.pathname.startsWith(modelCapacityPrefix)
      ? readModelCapacityTarget(url.pathname.slice(modelCapacityPrefix.length)) : null
  } catch { return null }
}
