import { makeModelCapacityUrl } from './lib/model-capacity-route.mjs'

const [agent, provider, endpoint] = process.argv.slice(2)
try {
  process.stdout.write(makeModelCapacityUrl({ agent, provider, endpoint }))
} catch (err) {
  console.error('Cannot prepare the local model capacity route: ' + err.message)
  process.exitCode = 1
}
