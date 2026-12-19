import { join } from 'node:path'
import { readMainModelChoice, resolveMainModelChoice, type MainLocalModelChoice } from '../../scripts/lib/maya.mjs'
import { MAIN_AGENT_ID, STORE_DIR } from '../config.js'
import { readAgentCustomProvider } from './agent-config.js'
import { atomicWriteFileSync } from './atomic-write.js'

export type { MainLocalModelChoice } from '../../scripts/lib/maya.mjs'

const choicePath = (storeDir: string) => join(storeDir, 'main-local-model.json')

export function readMainLocalModelChoice(storeDir = STORE_DIR): MainLocalModelChoice {
  return readMainModelChoice(storeDir)
}

export function writeMainLocalModelChoice(choice: MainLocalModelChoice, storeDir = STORE_DIR): void {
  atomicWriteFileSync(choicePath(storeDir), JSON.stringify({ choice }) + '\n')
}

export function mainLocalModel(choice = readMainLocalModelChoice(), customProvider = readAgentCustomProvider(MAIN_AGENT_ID)) {
  const resolved = resolveMainModelChoice(choice, !!customProvider)
  return resolved ? { ...resolved, label: resolved.provider === 'strata' ? 'Strata' : 'Maya' } : null
}

export function mainLocalModelMenu() {
  const choice = readMainLocalModelChoice()
  const current = mainLocalModel(choice)
  return { choice, current, install: mainLocalModel('install'), strata: mainLocalModel('strata'), maya: mainLocalModel('maya:default') }
}
