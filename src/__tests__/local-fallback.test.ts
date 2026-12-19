import { expect, it } from 'vitest'
import { decideLocalFallback, type LocalHealth } from '../model-fallback.js'

function sweep() {
  let prev = {}
  let backup = false
  let now = 1000000
  return (maya: LocalHealth, strata: LocalHealth = 'up', idle = true, elapsed = 60000, enabled = true) => {
    now += elapsed
    const next = decideLocalFallback({ enabled, backup, now, maya, strata, idle }, prev)
    prev = next.samples
    if (next.action === 'switch') backup = true
    if (next.action === 'restore') backup = false
    return next
  }
}

it('switches once after three failures, waits for idle and restores once after five stable minutes', () => {
  const tick = sweep()
  expect(tick('down').action).toBe('none')
  expect(tick('down').action).toBe('none')
  expect(tick('down', 'up', false).reason).toBe('busy')
  expect(tick('down').action).toBe('switch')
  expect(tick('down').action).toBe('none')
  for (let i = 0; i < 5; i++) expect(tick('up').action).toBe('none')
  expect(tick('up').action).toBe('restore')
  expect(tick('up').action).toBe('none')
})

it('does not switch when disabled, quota limited, busy, missing a model or both endpoints down', () => {
  const tick = sweep()
  for (let i = 0; i < 4; i++) expect(tick('down', 'up', true, 60000, false).action).toBe('none')
  tick('down')
  tick('down')
  expect(tick('unknown').action).toBe('none')
  expect(tick('down').action).toBe('none')
  expect(tick('down').action).toBe('none')
  expect(tick('down', 'down').reason).toBe('unavailable')
  expect(tick('down', 'unknown').action).toBe('none')
  expect(tick('down').action).toBe('switch')
  tick('up')
  expect(tick('up', 'up', true, 360000).action).toBe('none')
  tick('unknown')
  for (let i = 0; i < 5; i++) expect(tick('up').action).toBe('none')
  expect(tick('up', 'up', false).reason).toBe('busy')
  expect(tick('up').action).toBe('restore')
})
