import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDb, getLastAgentQueueMeasurement, initDatabase } from '../db.js'
import { measureSessionTranscript, projectsDirFor, readSessionModelMeasurements } from '../web/active-model.js'

const sessionId = 'c0a80101-0000-4000-8000-0123456789ab'
const response = (at: number, model: string, extra: object = {}) => ({
  sessionId, type: 'assistant', timestamp: new Date(at).toISOString(),
  message: { model, usage: { output_tokens: 40 }, content: ['unsent private text'] }, ...extra,
})
const turn = (at: number, durationMs: number) => ({
  sessionId, type: 'system', subtype: 'turn_duration', timestamp: new Date(at).toISOString(), durationMs,
})
const jsonl = (...rows: object[]) => rows.map(row => JSON.stringify(row)).join('\n')

it('drops answers from the same transcript before the process restarted and rejects stale PID metadata', () => {
  const configDir = mkdtempSync(join(tmpdir(), 'model-performance-'))
  try {
    const cwd = '/test/workdir'
    const dir = projectsDirFor(cwd, configDir)
    mkdirSync(dir, { recursive: true })
    mkdirSync(join(configDir, 'sessions'))
    const file = join(dir, sessionId + '.jsonl')
    writeFileSync(join(configDir, 'sessions', '42.json'), JSON.stringify({ cwd, sessionId, pid: 42, procStart: '123', startedAt: 3000 }))
    writeFileSync(file, jsonl(response(1500, 'old-model'), turn(2000, 1000)))
    expect(readSessionModelMeasurements(42, '123', configDir)).toEqual({ response: null, turn: null })
    expect(readSessionModelMeasurements(42, '124', configDir)).toBeNull()
    writeFileSync(file, jsonl(
      response(1500, 'old-model'), turn(2000, 1000),
      response(5000, 'current-model'), turn(5500, 2000),
      response(6000, 'side-agent', { isSidechain: true }),
      response(7000, 'error-model', { isApiErrorMessage: true }),
      response(8000, 'other-session', { sessionId: 'other' }),
    ))
    expect(readSessionModelMeasurements(42, '123', configDir)).toEqual({
      response: { model: 'current-model', at: 5000, outputTokens: 40, tokensPerSecond: null },
      turn: { at: 5500, ms: 2000 },
    })
  } finally { rmSync(configDir, { recursive: true, force: true }) }
})

it('uses only explicit generation duration with a matching output count for throughput', () => {
  const withTiming = (tokens: number) => response(5000, 'local-model', {
    message: { model: 'local-model', usage: { output_tokens: 40 }, timings: { predicted_ms: 500, predicted_n: tokens } },
  })
  const row = withTiming(40)
  expect(measureSessionTranscript(jsonl(row, turn(5200, 1000)), sessionId, 3000)).toEqual({
    response: { model: 'local-model', at: 5000, outputTokens: 40, tokensPerSecond: 80 },
    turn: { ms: 1000, at: 5200 },
  })
  expect(measureSessionTranscript(jsonl(withTiming(45), turn(5200, 1000)), sessionId, 3000).response?.tokensPerSecond).toBeNull()
  expect(measureSessionTranscript(jsonl(turn(7000, 1000)), sessionId, 3000).turn).toBeNull()
})

it('measures queue delivery separately using the last receipt-backed sample', () => {
  initDatabase(':memory:')
  const insert = getDb().prepare(`INSERT INTO agent_messages
    (from_agent, to_agent, content, created_at, delivered_at, seen_at, status, requeued_at)
    VALUES ('sender', ?, 'private', ?, ?, ?, ?, ?)`)
  insert.run('agent', 900, 902, 902, 'delivered', null)
  insert.run('agent', 902, 905, null, 'done', null)
  insert.run('agent', 906, 907, 908, 'done', 906)
  insert.run('agent', 906, 908, 908, 'failed', null)
  insert.run('another', 906, 908, 908, 'done', null)
  expect(getLastAgentQueueMeasurement('agent')).toEqual({ ms: 2000, at: 902000 })
  expect(getLastAgentQueueMeasurement('missing')).toBeNull()
})
