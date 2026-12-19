#!/usr/bin/env node
import { localModelShellEnv, mayaEnabled, readMainModelChoice, resolveMainModelChoice } from './lib/maya.mjs'
import { mainCapacityAgent } from './lib/model-capacity-route.mjs'

const option = process.argv[2]
if (option === '--backend') {
  process.stdout.write(readMainModelChoice() !== 'install' || mayaEnabled ? 'maya' : 'anthropic')
} else if (option === '--model' || option === '--shell' || option === '--managed-shell') {
  const selected = resolveMainModelChoice(readMainModelChoice())
  if (selected) process.stdout.write(option === '--model' ? selected.model :
    localModelShellEnv(selected, option === '--managed-shell' ? mainCapacityAgent() : undefined))
} else if (option === '--check') {
  const selected = resolveMainModelChoice(readMainModelChoice())
  if (!selected) throw new Error('No local model selected')
  const { baseUrl, model, provider } = selected
  const label = provider === 'strata' ? 'Strata' : 'Maya'
  try {
    const response = await fetch(baseUrl + '/v1/messages', {
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + provider + '-local', 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 32, messages: [{ role: 'user', content: 'Reply OK.' }] }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const message = await response.json()
    if (message.type !== 'message' || !message.content?.some(block => block.type === 'text' && block.text?.trim())) {
      throw new Error('empty model reply')
    }
    console.log(label + ' OK (' + baseUrl + ', ' + model + ')')
  } catch (err) {
    console.error(label + ' (' + baseUrl + ', ' + model + '): ' + err.message)
    process.exitCode = 1
  }
} else {
  console.error('Usage: node scripts/maya.mjs --check | --shell | --managed-shell | --model | --backend')
  process.exitCode = 2
}
