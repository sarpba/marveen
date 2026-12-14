/**
 * Local model sessions receive Telegram text through the message queue.
 * The Telegram plugin owns polling and pairing. It stores locally routed text
 * in a spool before acknowledging it, with a separate copy in its evidence log.
 *
 * The log also supports optional restart-window replay for sub-agents.
 *
 * Measured cause. A channel sub-agent runs the Telegram plugin (bun server.ts)
 * as an MCP server. On every Claude Code start the plugin begins long polling
 * right after `await mcp.connect(stdio)`, which returns when the transport
 * starts, not after the client handshake. Claude Code registers its
 * `notifications/claude/channel` handler only after the handshake (measured over
 * 5109 plugin MCP logs: 0.3 s median, 2 s p99, 94 s max after "Successfully
 * connected") and silently drops a notification that arrives before that. The
 * getUpdates offset is already confirmed by then, so Telegram never redelivers
 * it. On 10 channel agents 7 of 1407 inbound messages were lost this way, all 7
 * inside the window (the plugin wrote its evidence line at 09:42:32.253Z, Claude
 * Code registered at 09:42:32.797Z). Claude Code sends the plugin nothing when it
 * registers, so the plugin cannot wait for it.
 *
 * What we can do from here. The plugin DOES write every gate-approved inbound
 * message to <stateDir>/inbound-evidence.jsonl just before the notification
 * (scripts/patch-telegram-plugin.py, the `evid` patch; reader
 * write-evidence.ts). Once a minute this compares the last 15 minutes of that
 * log with the agent's session transcripts. A message whose channel tag is in no
 * transcript written since it arrived was never seen by the session, and is
 * queued once for the agent, framed like a coordinator hand-off (the same
 * <channel> block the channel-coordinator builds for the main agent).
 *
 * Sub-agent replay fails closed: an unreadable allowlist, a symlinked or foreign-owned
 * state file, a missing transcript dir or a transcript that has not been written
 * since the message ("blind") never causes a replay. Message text is never logged.
 *
 * Why sub-agent restart-window replay is off by default. The evidence log is written
 * by the agent's own OS user, so another agent or a script under the same user
 * can write a line into it, and that line reaches the agent framed as a channel
 * message. The sub-agent write gate (scripts/hooks/db-write-gate.mjs) denies
 * the command forms it recognises on the log, but that is a text brake, not an
 * OS boundary: a script file written earlier, or a path an interpreter puts
 * together at run time, passes it. TELEGRAM_INBOUND_REPLAY_ENABLED is therefore
 * '0' until the owner turns it on.
 */

import { constants, lstatSync, readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { logger } from '../logger.js'
import { PROJECT_ROOT, MAIN_AGENT_ID } from '../config.js'
import { makeLazyBinResolver } from '../platform.js'
import { isSettingOn } from '../setting-flag.js'
import { channelStateDir } from '../channel-provider.js'
import { buildHandoffContent } from '../channel-coordinator.js'
import { COORDINATOR_AGENT_ID } from '../channel-coordinator/ingest.js'
import { createAgentMessage, enqueueTelegramButtonAnswer, enqueueTelegramText, hasAgentMessageContaining } from '../db.js'
import { agentDir, listAgentNames } from './agent-config.js'
import { agentSessionName, isAgentRunning, resolveAgentProvider } from './agent-process.js'
import { MAIN_CHANNELS_SESSION } from './main-agent.js'
import { transcriptDirsFor as intakeTranscriptDirsFor } from './channel-intake-monitor.js'
import { EVIDENCE_FILE } from './write-evidence.js'

// Entries older than the lookback are not replayed (a stale message answered
// minutes late is worse than none); entries younger than the grace are left
// alone so a session that is merely slow to write its transcript is not
// second-guessed.
export const REPLAY_LOOKBACK_MS = 15 * 60 * 1000
export const REPLAY_GRACE_MS = 45 * 1000

const CHECK_INTERVAL_MS = 60 * 1000
const INITIAL_DELAY_MS = 90 * 1000
const LOCAL_INBOX_INTERVAL_MS = 2_000
// File mtimes and the plugin's Date.now() come from different writers; a
// transcript touched this much before the evidence line may still hold the turn.
const MTIME_SLACK_MS = 2000
// How far back the queue is searched for an earlier replay of the same message.
const REPLAY_DEDUP_WINDOW_S = 24 * 3600

export interface EvidenceEntry {
  chatId: string
  messageId: string
  text: string
  senderId?: string
  forwarded?: boolean
  threadId?: number
  /** Epoch ms, the plugin's Date.now() when it handed the message to Claude Code. */
  at: number
}

export type TranscriptStatus = 'seen' | 'missing' | 'blind'

export type ReplayOutcome = {
  agent: string
  chatId: string
  messageId: string
  result: 'replayed' | 'seen' | 'blind' | 'already-replayed' | 'chat-not-allowed'
}

export interface ReplayDeps {
  now: () => number
  enabled: () => boolean
  listAgents: () => string[]
  isTelegramAgent: (name: string) => boolean
  acceptsAgent: (name: string) => boolean
  isRunning: (name: string) => boolean
  stateDirFor: (name: string) => string
  /** The state files replay reads may be trusted (stateFilesTrustedIn); false skips the agent. */
  stateFilesTrusted: (name: string, stateDir: string) => boolean
  transcriptDirsFor: (name: string) => string[]
  alreadyReplayed: (agent: string, e: EvidenceEntry) => boolean
  enqueue: (agent: string, content: string) => number
}

function idString(v: unknown, pattern: RegExp): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const s = String(v)
  return pattern.test(s) ? s : null
}

function evidenceEntry(r: Record<string, unknown>): EvidenceEntry | null {
  const chatId = idString(r.chat_id, /^-?\d{1,20}$/)
  const messageId = idString(r.message_id, /^\d{1,12}$/)
  const { text, at } = r
  if (chatId === null || messageId === null || typeof text !== 'string'
      || typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return null
  const senderId = idString(r.user_id, /^\d{1,16}$/)
  const threadId = Number(idString(r.message_thread_id, /^\d{1,16}$/))
  return {
    chatId, messageId, text, at,
    ...(senderId !== null ? { senderId } : {}),
    ...(typeof r.forwarded === 'boolean' ? { forwarded: r.forwarded } : {}),
    ...(Number.isSafeInteger(threadId) && threadId > 0 ? { threadId } : {}),
  }
}

/**
 * One JSON object per line; blank and invalid lines are skipped. The plugin
 * currently writes each message twice, so a (chat, message) pair is kept once,
 * with its EARLIEST `at`. Sorted by `at`, oldest first.
 */
export function parseEvidenceLines(raw: string): EvidenceEntry[] {
  const byKey = new Map<string, EvidenceEntry>()
  const inSpool = new Set<string>()
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let rec: unknown
    try { rec = JSON.parse(trimmed) } catch { continue }
    if (rec === null || typeof rec !== 'object' || Array.isArray(rec)) continue
    const r = rec as Record<string, unknown>
    const entry = evidenceEntry(r)
    if (!entry) continue
    const key = `${entry.chatId}:${entry.messageId}`
    if (r.local_inbox === true) {
      inSpool.add(key)
      byKey.delete(key)
    }
    if (inSpool.has(key)) continue
    const prev = byKey.get(key)
    if (!prev || entry.at < prev.at) byKey.set(key, entry)
  }
  return [...byKey.values()].sort((a, b) => a.at - b.at)
}

function readFileOrEmpty(path: string): string {
  try { return readFileSync(path, 'utf-8') } catch { return '' }
}

/** The plugin's log, rotated file first, then the current one; duplicates across the two are merged. */
export function readEvidence(stateDir: string): EvidenceEntry[] {
  const raw = readFileOrEmpty(join(stateDir, `${EVIDENCE_FILE}.1`)) + '\n' + readFileOrEmpty(join(stateDir, EVIDENCE_FILE))
  return parseEvidenceLines(raw)
}

function readAccess(stateDir: string): Record<string, unknown> | null {
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(join(stateDir, 'access.json'), 'utf-8')) } catch { return null }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  return parsed as Record<string, unknown>
}

/** The chats eligible for the sub-agent's restart-window replay. */
export function allowedChatIds(stateDir: string): Set<string> | null {
  const access = readAccess(stateDir)
  if (!access) return null
  const out = new Set<string>()
  const allowFrom = access['allowFrom']
  if (Array.isArray(allowFrom)) for (const x of allowFrom) out.add(String(x))
  const groups = access['groups']
  if (groups !== null && typeof groups === 'object' && !Array.isArray(groups)) {
    for (const k of Object.keys(groups)) out.add(k)
  }
  return out
}

/** Recheck the current pairing. The plugin writes evidence only after its own gate accepted the update. */
function stillAllowedForLocalInbox(access: Record<string, unknown>, e: EvidenceEntry): boolean {
  if (access.dmPolicy === 'disabled') return false
  if (!Number.isSafeInteger(Number(e.chatId)) || Number(e.chatId) === 0) return false
  if (e.senderId !== undefined && (!Number.isSafeInteger(Number(e.senderId)) || Number(e.senderId) <= 0)) return false
  if (!e.chatId.startsWith('-')) {
    return (e.senderId === undefined || e.senderId === e.chatId)
      && Array.isArray(access.allowFrom) && access.allowFrom.some(value => String(value) === e.chatId)
  }
  const group = (access.groups as Record<string, { allowFrom?: unknown }> | undefined)?.[e.chatId]
  if (!e.senderId || !group || typeof group !== 'object') return false
  const allowed = group.allowFrom
  return allowed === undefined
    || (Array.isArray(allowed) && (allowed.length === 0 || allowed.some(value => String(value) === e.senderId)))
}

function pathEntryExists(path: string): boolean {
  try { lstatSync(path); return true } catch { return false }
}

/**
 * True when `path` lies below `root` and every path component from `root`
 * (exclusive) down to the file exists and is not a symlink; with a `uid`, each
 * of them must also be owned by it. lstat, never stat: a symlink is refused, not
 * followed. Checked before the reads, so a swap in between is not covered.
 */
export function ownedWithoutSymlinks(root: string, path: string, uid: number | null): boolean {
  const rel = relative(root, path)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
  let cur = root
  for (const part of rel.split(sep)) {
    cur = join(cur, part)
    let st
    try { st = lstatSync(cur) } catch { return false }
    if (st.isSymbolicLink()) return false
    if (uid !== null && st.uid !== uid) return false
  }
  return true
}

/**
 * May a replay read this agent's state files? The dashboard user can read every
 * agent's 0600 state files, an agent under its own OS user cannot read another
 * agent's; a symlinked evidence log would replay that other agent's messages to
 * it. So no component from the agent dir down may be a symlink, and the evidence
 * logs (current and rotated), file and directories, must be owned by the
 * dashboard's own user: a plugin under another OS user writes them as that user.
 * access.json is checked for symlinks only: it only narrows which logged
 * messages are replayed, and an install may hand it to an admin user so the
 * agent cannot widen its own allowlist.
 */
export function stateFilesTrustedIn(root: string, stateDir: string, uid: number | null, allowMissingEvidence = false): boolean {
  const current = join(stateDir, EVIDENCE_FILE)
  const evidence = !allowMissingEvidence || pathEntryExists(current) ? [current] : []
  const rotated = join(stateDir, `${EVIDENCE_FILE}.1`)
  if (pathEntryExists(rotated)) evidence.push(rotated)
  const access = join(stateDir, 'access.json')
  try {
    return evidence.every(p => ownedWithoutSymlinks(root, p, uid) && lstatSync(p).isFile())
      && ownedWithoutSymlinks(root, access, null) && lstatSync(access).isFile()
  } catch {
    return false
  }
}

function positiveId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

async function readInboxRecord(path: string, uid: number | null, maxBytes: number): Promise<Record<string, unknown> | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || (uid !== null && info.uid !== uid) || info.size > maxBytes) return null
    const record: unknown = JSON.parse(await file.readFile('utf8'))
    return record && typeof record === 'object' && !Array.isArray(record) ? record as Record<string, unknown> : null
  } finally { await file.close() }
}

/** Transfer the plugin's durable button answers into the SQLite delivery queue. */
export async function drainTelegramButtonInbox(agent: string, root: string, stateDir: string, access: Record<string, unknown> | null): Promise<void> {
  if (!access || access.dmPolicy === 'disabled' || !Array.isArray(access.allowFrom)) return
  const uid = process.getuid?.() ?? null
  const dir = join(stateDir, 'button-inbox')
  if (!ownedWithoutSymlinks(root, dir, uid) || !lstatSync(dir).isDirectory()) return
  for (const name of await readdir(dir)) {
    if (!/^[1-9]\d{0,15}-[1-9]\d{0,15}-[1-9]\d{0,15}\.json$/.test(name)) continue
    const path = join(dir, name)
    try {
      const answer = await readInboxRecord(path, uid, 4096)
      if (!answer || answer.kind !== 'keyboard_answer') continue
      const { bot_id: bot, chat_id: chat, question_id: question, callback_id: callback, text, at } = answer
      if (!positiveId(bot) || !positiveId(chat) || !positiveId(question) || !positiveId(at) || at > Date.now() + 60_000
          || name !== `${bot}-${chat}-${question}.json` || typeof callback !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(callback)
          || typeof text !== 'string' || text.length === 0 || text.length > 512) continue
      if (!access.allowFrom.some(value => String(value) === String(chat))) {
        await rename(path, path + '.rejected')
        continue
      }
      const content = buildHandoffContent({
        kind: 'keyboard_answer', chat_id: chat, user_id: chat, username: null,
        message_id: null, tg_date: Math.floor(at / 1000),
        content: text.replace(/[\u200b\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu, ''),
        meta: { reply_to_message_id: question, message_thread_id: answer.thread_id },
      })
      enqueueTelegramButtonAnswer(COORDINATOR_AGENT_ID, agent, bot, chat, question, content)
      await rename(path, path + '.done')
    } catch (err) {
      logger.debug({ agent, code: (err as NodeJS.ErrnoException)?.code }, 'telegram-inbox: could not transfer a reply button')
    }
  }
}

/** Drain messages accepted by the local poller even if its session is now down or native. */
export async function drainTelegramTextInbox(
  agent: string, root: string, stateDir: string, access: Record<string, unknown> | null, now: number,
): Promise<ReplayOutcome[]> {
  const outcomes: ReplayOutcome[] = []
  if (!access) return outcomes
  const uid = process.getuid?.() ?? null
  const dir = join(stateDir, 'text-inbox')
  if (!ownedWithoutSymlinks(root, dir, uid) || !lstatSync(dir).isDirectory()) return outcomes
  const names = (await readdir(dir)).filter(name => /^[1-9]\d{0,15}_-?[1-9]\d{0,15}_[1-9]\d{0,11}\.json$/.test(name))
  // Telegram assigns increasing message IDs in each chat. Preserve that order.
  names.sort((a, b) => Number.parseInt(a.split('_')[2]!, 10) - Number.parseInt(b.split('_')[2]!, 10))
  for (const name of names) {
    const path = join(dir, name)
    try {
      const record = await readInboxRecord(path, uid, 64 * 1024)
      if (!record || record.kind !== 'text_message' || !positiveId(record.bot_id)) continue
      const e = evidenceEntry(record)
      if (!e?.senderId || !positiveId(e.at) || e.at > now + 60_000
          || name !== `${record.bot_id}_${e.chatId}_${e.messageId}.json`) continue
      const allowed = stillAllowedForLocalInbox(access, e)
      if (!allowed) {
        await rename(path, path + '.rejected')
      } else {
        const inserted = enqueueTelegramText(
          COORDINATOR_AGENT_ID, agent, record.bot_id, Number(e.chatId), Number(e.messageId), buildReplayContent(e, true),
        )
        outcomes.push({ agent, chatId: e.chatId, messageId: e.messageId, result: inserted ? 'replayed' : 'already-replayed' })
        await unlink(path)
      }
    } catch (err) {
      logger.debug({ agent, code: (err as NodeJS.ErrnoException)?.code }, 'telegram-inbox: could not transfer a text message')
    }
  }
  return outcomes
}

/**
 * The substring a message's channel tag leaves INSIDE a transcript JSONL line,
 * where the quotes are JSON-escaped. The closing quote after the message id
 * keeps 4 from matching 42 or 421. Both the plugin's tag and a replayed
 * coordinator block contain it.
 */
export function transcriptKey(chatId: string, messageId: string): string {
  return `chat_id=\\"${chatId}\\" message_id=\\"${messageId}\\"`
}

const TAG_START = Buffer.from('chat_id=\\"', 'latin1')
// The ids as parseEvidenceLines accepts them; the longest match is 61 bytes.
const TAG_AT_START = /^chat_id=\\"(-?\d{1,20})\\" message_id=\\"(\d{1,12})\\"/
const TAG_SLICE_BYTES = 80

/**
 * Every transcriptKey a transcript holds, in one pass over its bytes: a native
 * indexOf per tag, then a regex over a short slice. Searching the whole file once
 * per logged message would cost entries x bytes on the event loop (measured: 10
 * ms per message on a 31 MB transcript, up to 89 messages per agent per minute).
 */
export function transcriptKeysIn(buf: Buffer): Set<string> {
  const keys = new Set<string>()
  for (let i = buf.indexOf(TAG_START); i !== -1; i = buf.indexOf(TAG_START, i + 1)) {
    const m = TAG_AT_START.exec(buf.toString('latin1', i, Math.min(buf.length, i + TAG_SLICE_BYTES)))
    if (m) keys.add(transcriptKey(m[1]!, m[2]!))
  }
  return keys
}

/**
 * Was each message seen by the session? Keyed by `${chatId}:${messageId}`.
 * Only transcripts written at or after the message can hold it; when there are
 * none the answer is 'blind' (we are not looking where the session writes, or it
 * has written nothing since), never 'missing'. A relevant file that cannot be
 * read also makes the answer 'blind' unless another file shows the tag.
 * Async I/O only: this runs on the dashboard's event loop.
 */
export async function scanTranscripts(dirs: string[], entries: EvidenceEntry[]): Promise<Map<string, TranscriptStatus>> {
  const result = new Map<string, TranscriptStatus>()
  if (entries.length === 0) return result

  const files: { path: string; mtimeMs: number }[] = []
  for (const dir of dirs) {
    let names: string[]
    try { names = await readdir(dir) } catch { continue }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const path = join(dir, name)
      try {
        const st = await stat(path)
        if (st.isFile()) files.push({ path, mtimeMs: st.mtimeMs })
      } catch { /* vanished between readdir and stat */ }
    }
  }

  // null = the read failed; cached so each file is read and scanned at most
  // once per call. Read as raw bytes: the tag is ASCII, and decoding a live
  // transcript (tens of MB) to a string would block the event loop for hundreds of ms.
  const keysByFile = new Map<string, Set<string> | null>()
  async function keysOf(path: string): Promise<Set<string> | null> {
    if (keysByFile.has(path)) return keysByFile.get(path) ?? null
    let keys: Set<string> | null
    try { keys = transcriptKeysIn(await readFile(path)) } catch { keys = null }
    keysByFile.set(path, keys)
    return keys
  }

  for (const e of entries) {
    const key = `${e.chatId}:${e.messageId}`
    const relevant = files.filter(f => f.mtimeMs >= e.at - MTIME_SLACK_MS)
    if (relevant.length === 0) { result.set(key, 'blind'); continue }
    const needle = transcriptKey(e.chatId, e.messageId)
    let seen = false
    let unreadable = false
    for (const f of relevant) {
      const keys = await keysOf(f.path)
      if (keys === null) { unreadable = true; continue }
      if (keys.has(needle)) { seen = true; break }
    }
    result.set(key, seen ? 'seen' : unreadable ? 'blind' : 'missing')
  }
  return result
}

/**
 * The block queued for the agent: exactly what the channel-coordinator hands the
 * main agent (buildHandoffContent), so the receiving session answers it like a
 * native message. The text is neutralized there, no second <channel> tag can be
 * formed from it.
 */
export function buildReplayContent(e: EvidenceEntry, localDelivery = false): string {
  return buildHandoffContent({
    kind: 'message',
    chat_id: Number(e.chatId),
    user_id: localDelivery ? Number(e.senderId ?? e.chatId) : null,
    username: null,
    message_id: Number(e.messageId),
    content: localDelivery ? e.text.replace(/[\u200b\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu, '') : e.text,
    tg_date: Math.floor(e.at / 1000),
    meta: localDelivery ? { forwarded: e.forwarded !== false, message_thread_id: e.threadId } : undefined,
  }, localDelivery ? undefined : false)
}

// `${agent}|${chatId}|${messageId}` -> the evidence `at`: messages already
// decided this process lifetime, so a tick re-reads no transcript for them.
const settled = new Map<string, number>()

/** Test seam: forget which messages were already decided. */
export function resetReplayState(): void {
  settled.clear()
}

function resolveDeps(over: Partial<ReplayDeps> | undefined, localDelivery: boolean): ReplayDeps {
  const d: ReplayDeps = {
    now: () => Date.now(),
    enabled: () => isSettingOn('TELEGRAM_INBOUND_REPLAY_ENABLED'),
    listAgents: () => listAgentNames(),
    acceptsAgent: localDelivery ? name => name === MAIN_AGENT_ID : name => name !== MAIN_AGENT_ID,
    // resolveAgentProvider, not the raw per-agent field: an agent without a
    // channelProvider in its agent-config.json runs on the install's provider.
    isTelegramAgent: name => resolveAgentProvider(name) === 'telegram',
    isRunning: name => isAgentRunning(name),
    stateDirFor: name => channelStateDir('telegram', agentDir(name)),
    stateFilesTrusted: (name, stateDir) => stateFilesTrustedIn(
      agentDir(name), stateDir, typeof process.getuid === 'function' ? process.getuid() : null,
    ),
    transcriptDirsFor: name => intakeTranscriptDirsFor(name, PROJECT_ROOT),
    alreadyReplayed: (agent, e) => hasAgentMessageContaining(
      COORDINATOR_AGENT_ID, agent, `chat_id="${e.chatId}" message_id="${e.messageId}"`,
      Math.floor(d.now() / 1000) - REPLAY_DEDUP_WINDOW_S,
    ),
    enqueue: (agent, content) => createAgentMessage(COORDINATOR_AGENT_ID, agent, content, 'telegram inbound replay (restart window)').id,
    ...over,
  }
  return d
}

/** One tick: the outcome for every message that was decided or looked at this time. */
export async function replayMissedInbound(deps?: Partial<ReplayDeps>, localDelivery = false): Promise<ReplayOutcome[]> {
  const d = resolveDeps(deps, localDelivery)
  if (!d.enabled()) return []
  const now = d.now()
  for (const [k, at] of settled) {
    if (now - at > REPLAY_LOOKBACK_MS + 60_000) settled.delete(k)
  }

  const outcomes: ReplayOutcome[] = []
  for (const agent of d.listAgents()) {
    try {
      const acceptsText = d.acceptsAgent(agent)
      if (!acceptsText && !localDelivery) continue
      if (!d.isTelegramAgent(agent) || (!localDelivery && !d.isRunning(agent))) continue
      const stateDir = d.stateDirFor(agent)
      const hasButtonInbox = localDelivery && pathEntryExists(join(stateDir, 'button-inbox'))
      const hasTextInbox = localDelivery && pathEntryExists(join(stateDir, 'text-inbox'))
      if (!acceptsText && !hasButtonInbox && !hasTextInbox) continue
      // Checked on the files, not on the agent's config: an agent under its own
      // OS user may be able to write that config too.
      if (!d.stateFilesTrusted(agent, stateDir)) {
        logger.debug({ agent }, 'telegram-inbound-replay: state files not trusted (symlink or other owner), agent skipped')
        continue
      }
      const access = localDelivery ? readAccess(stateDir) : null
      const root = agent === MAIN_AGENT_ID ? dirname(stateDir) : agentDir(agent)
      if (hasTextInbox) outcomes.push(...await drainTelegramTextInbox(agent, root, stateDir, access, now))
      if (hasButtonInbox) {
        await drainTelegramButtonInbox(agent, root, stateDir, access)
      }
      if (!acceptsText) continue
      const fresh = readEvidence(stateDir).filter(e =>
        now - e.at <= REPLAY_LOOKBACK_MS
        && now - e.at >= (localDelivery ? 0 : REPLAY_GRACE_MS)
        && !settled.has(`${agent}|${e.chatId}|${e.messageId}`))
      if (fresh.length === 0 || (localDelivery && !d.isRunning(agent))) continue

      const allowed = localDelivery ? null : allowedChatIds(stateDir)
      if (!access && !allowed) {
        logger.debug({ agent }, 'telegram-inbound-replay: access.json unreadable, agent skipped')
        continue
      }
      const settle = (e: EvidenceEntry, result: ReplayOutcome['result']): void => {
        settled.set(`${agent}|${e.chatId}|${e.messageId}`, e.at)
        outcomes.push({ agent, chatId: e.chatId, messageId: e.messageId, result })
      }
      const toScan: EvidenceEntry[] = []
      for (const e of fresh) {
        if (access ? stillAllowedForLocalInbox(access, e) : allowed?.has(e.chatId)) toScan.push(e)
        else settle(e, 'chat-not-allowed')
      }
      if (toScan.length === 0) continue

      const status = await scanTranscripts(d.transcriptDirsFor(agent), toScan)
      for (const e of toScan) {
        const s = status.get(`${e.chatId}:${e.messageId}`) ?? 'blind'
        if (s === 'seen') { settle(e, 'seen'); continue }
        if (s === 'blind' && !localDelivery) {
          // Not settled: re-checked next tick, when the session may have written something.
          outcomes.push({ agent, chatId: e.chatId, messageId: e.messageId, result: 'blind' })
          continue
        }
        if (d.alreadyReplayed(agent, e)) { settle(e, 'already-replayed'); continue }
        d.enqueue(agent, buildReplayContent(e, localDelivery))
        settle(e, 'replayed')
        // Never the message text.
        logger.warn(
          { agent, chatId: e.chatId, messageId: e.messageId, ageMs: now - e.at },
          localDelivery ? 'telegram-inbox: handed off an inbound Telegram message to the local model session'
            : 'telegram-inbound-replay: re-delivered a Telegram message the session never received (restart window)',
        )
      }
    } catch (err) {
      logger.debug({ err, agent }, 'telegram-inbound-replay: agent check error')
    }
  }
  return outcomes
}

export function localTelegramInboxSessions(panes: string): Set<string> {
  const sessions = new Set<string>()
  for (const line of panes.split('\n')) {
    const [session, dead, local] = line.split('\t')
    if (session && dead === '0' && local === '1') sessions.add(session)
  }
  return sessions
}

const execFileAsync = promisify(execFile)
const tmuxBin = makeLazyBinResolver('tmux')

async function runningLocalTelegramInboxSessions(): Promise<Set<string> | null> {
  try {
    // Let tmux match the launcher marker. Only the session name and flags
    // cross the process boundary, even when the command includes launch credentials.
    const { stdout } = await execFileAsync(tmuxBin(), [
      'list-panes', '-a', '-F', '#{session_name}\t#{pane_dead}\t#{m:*export MARVEEN_TELEGRAM_BUTTON_QUEUE=1 &&*,#{pane_start_command}}',
    ], { encoding: 'utf8', timeout: 1_000 })
    return localTelegramInboxSessions(stdout)
  } catch { return null }
}

export async function deliverRunningLocalTelegramInbox(
  readSessions = runningLocalTelegramInboxSessions, deps?: Partial<ReplayDeps>,
): Promise<ReplayOutcome[]> {
  const checkedAt = Date.now()
  const sessions = await readSessions()
  const usesInbox = (name: string) => sessions?.has(name === MAIN_AGENT_ID ? MAIN_CHANNELS_SESSION : agentSessionName(name)) === true
  return replayMissedInbound({
    enabled: () => true,
    now: () => checkedAt,
    listAgents: () => [MAIN_AGENT_ID, ...listAgentNames()],
    acceptsAgent: usesInbox,
    isTelegramAgent: () => true,
    isRunning: usesInbox,
    stateDirFor: name => channelStateDir('telegram', name === MAIN_AGENT_ID ? undefined : agentDir(name)),
    stateFilesTrusted: (name, stateDir) => stateFilesTrustedIn(
      name === MAIN_AGENT_ID ? dirname(stateDir) : agentDir(name), stateDir, process.getuid?.() ?? null, true,
    ),
    ...deps,
  }, true)
}

/** The Telegram plugin owns pairing and polling; the router delivers its accepted messages to the local model. */
export function startLocalTelegramInbox(): () => void {
  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void deliverRunningLocalTelegramInbox().catch(err => logger.warn({ err }, 'telegram-inbox: local handoff failed'))
      .finally(() => { busy = false })
  }, LOCAL_INBOX_INTERVAL_MS)
  return () => clearInterval(timer)
}

let running = false

/**
 * Starts the ticks; the returned function stops them (the first one too, if it
 * has not run yet). `run` is a test seam.
 */
async function replayNativeTelegramSessions(): Promise<ReplayOutcome[]> {
  if (!isSettingOn('TELEGRAM_INBOUND_REPLAY_ENABLED')) return []
  const local = await runningLocalTelegramInboxSessions()
  if (!local) return []
  return replayMissedInbound({
    acceptsAgent: name => name !== MAIN_AGENT_ID && !local.has(agentSessionName(name)),
  })
}

export function startTelegramInboundReplay(run: () => Promise<unknown> = replayNativeTelegramSessions): () => void {
  const tick = (): void => {
    // A slow tick (big transcripts) must not overlap the next one.
    if (running) return
    running = true
    void run()
      .catch(err => logger.debug({ err }, 'telegram-inbound-replay: tick failed'))
      .finally(() => { running = false })
  }

  // First tick after the boot burst; the 90s offset also keeps it off the 45s/100s ticks of the channel monitors.
  // The interval starts there too, so no tick comes before it.
  let interval: NodeJS.Timeout | undefined
  const first = setTimeout(() => {
    tick()
    interval = setInterval(tick, CHECK_INTERVAL_MS)
  }, INITIAL_DELAY_MS)
  return () => {
    clearTimeout(first)
    if (interval) clearInterval(interval)
  }
}
