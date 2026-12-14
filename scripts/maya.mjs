#!/usr/bin/env node
import { mayaEnabled, mayaBaseUrl, mayaModel, mayaShellEnv, readMainModelChoice, strataModel } from './lib/maya.mjs'

if (process.argv[2] === '--backend') {
  process.stdout.write(mayaEnabled ? 'maya' : 'anthropic')
} else if (process.argv[2] === '--model') {
  if (readMainModelChoice() === 'strata') process.stdout.write(strataModel)
  else if (mayaEnabled) process.stdout.write(mayaModel)
} else if (process.argv[2] === '--shell') {
  if (mayaEnabled) process.stdout.write(mayaShellEnv)
} else if (process.argv[2] === '--check') {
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
  console.error('Usage: node scripts/maya.mjs --check | --shell | --model | --backend')
  process.exitCode = 2
}
