import { join } from 'node:path'
import { mayaBaseUrl, mayaEnabled, mayaModel, readMainModelChoice, strataBaseUrl, strataModel } from '../../scripts/lib/maya.mjs'
import { MAIN_AGENT_ID, STORE_DIR } from '../config.js'
import { readAgentCustomProvider } from './agent-config.js'
import { atomicWriteFileSync } from './atomic-write.js'

export type MainLocalModelChoice = 'install' | 'strata'

const choicePath = (storeDir: string) => join(storeDir, 'main-local-model.json')

export function readMainLocalModelChoice(storeDir = STORE_DIR): MainLocalModelChoice {
  return readMainModelChoice(storeDir)
}

export function writeMainLocalModelChoice(choice: MainLocalModelChoice, storeDir = STORE_DIR): void {
  atomicWriteFileSync(choicePath(storeDir), JSON.stringify({ choice }) + '\n')
}

export function mainLocalModel(choice = readMainLocalModelChoice()) {
  if (choice === 'strata') return { label: 'Strata', baseUrl: strataBaseUrl, model: strataModel }
  if (mayaEnabled && !readAgentCustomProvider(MAIN_AGENT_ID)) {
    return { label: 'Maya', baseUrl: mayaBaseUrl, model: mayaModel }
  }
  return null
}

export function mainLocalModelMenu() {
  const choice = readMainLocalModelChoice()
  const current = mainLocalModel(choice)
  return { choice, current, install: mainLocalModel('install'), strata: mainLocalModel('strata') }
}
