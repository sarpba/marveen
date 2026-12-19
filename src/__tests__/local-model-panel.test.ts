import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'

const source = readFileSync('web/app.js', 'utf8')
function load(name: string, context: object) {
  const start = source.indexOf('function ' + name + '(')
  return runInNewContext('(' + source.slice(start, source.indexOf('\n}', start) + 2) + ')', context)
}

it('keeps an open panel in sync when the model changes in another window', async () => {
  const nodes: Record<string, { dataset: object; textContent?: string }> = {}
  let check!: () => Promise<void>
  let state = { phase: 'ready', saved: 'maya', running: 'maya' }
  const refresh = load('refreshModelSwitchState', {
    currentAgent: { name: 'test' }, modelSwitchRequest: 0, modelSwitchTimer: null,
    document: { getElementById: (id: string) => nodes[id] ??= { dataset: {} } },
    agentDetailOverlay: { classList: { contains: () => true } },
    renderModelPerformance() {}, modelSwitchLabel: String, t: String,
    setTimeout(callback: typeof check) { check = callback },
    fetch: async () => ({ ok: true, json: async () => ({ state, performance: {} }) }),
  })
  refresh('test')
  await new Promise(resolve => setImmediate(resolve))
  expect(nodes.agentModelSwitchMessage.textContent).toBe('agents.model_switch.ready')
  state = { phase: 'pending', saved: 'strata', running: 'maya' }
  await check()
  expect(nodes.agentModelSaved.textContent).toBe('strata')
  expect(nodes.agentModelSwitchMessage.textContent).toBe('agents.model_switch.pending')
  state = { ...state, phase: 'stopped', running: '' }
  await check()
  expect(nodes.agentModelSwitchMessage.textContent).toBe('agents.model_switch.stopped')
  expect(nodes.agentModelRunning.textContent).toBe('')
})

it('clears the Strata warning when the default appears in the refreshed list', () => {
  const status = { textContent: '' }
  const render = load('renderLocalModelCatalogStatus', {
    document: { getElementById: () => status }, t: String, localModelLabel: String,
  })
  const catalog = { maya: { status: 'ok' }, strata: { status: 'ok', models: [{ model: 'other' }] } }
  const standard = { model: 'qwen4' }
  render({}, catalog, standard)
  expect(status.textContent).toContain('missing_default')
  catalog.strata.models.push(standard)
  render({}, catalog, standard)
  expect(status.textContent).toBe('')
})
