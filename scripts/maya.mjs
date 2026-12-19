#!/usr/bin/env node
import { localModelShellEnv, mayaEnabled, mayaModelChoice, readMainModelChoice, resolveLocalModelChoice, resolveMainModelChoice } from './lib/maya.mjs'
import { mainCapacityAgent } from './lib/model-capacity-route.mjs'

const option = process.argv[2]
if (option === '--backend') {
  process.stdout.write(mayaEnabled ? 'maya' : 'anthropic')
} else if (option === '--model' || option === '--shell' || option === '--managed-shell') {
  const selected = resolveMainModelChoice(readMainModelChoice())
  if (selected) process.stdout.write(option === '--model' ? selected.model :
    localModelShellEnv(selected, option === '--managed-shell' ? mainCapacityAgent() : undefined))
} else if (option === '--check') {
  const { baseUrl: mayaBaseUrl, model: mayaModel } = resolveLocalModelChoice(mayaModelChoice)
  try {
    const response = await fetch(mayaBaseUrl + '/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: mayaModel, max_tokens: 32, messages: [{ role: 'user', content: 'Reply OK.' }] }),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    const message = await response.json()
    if (message.type !== 'message' || !message.content?.some(block => block.type === 'text' && block.text?.trim())) {
      throw new Error('empty model reply')
    }
    console.log('Maya OK (' + mayaBaseUrl + ', ' + mayaModel + ')')
  } catch (err) {
    console.error('Maya (' + mayaBaseUrl + ', ' + mayaModel + '): ' + err.message)
    process.exitCode = 1
  }
} else {
  console.error('Usage: node scripts/maya.mjs --check | --shell | --managed-shell | --model | --backend')
  process.exitCode = 2
}
