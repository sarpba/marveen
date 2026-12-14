export const mayaEnabled: boolean
export const mayaModel: string
export const mayaBaseUrl: string
export function localModelFor(model: string): string
export const mayaShellEnv: string
export function mayaEnv(inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv
export const strataModel: string
export const strataBaseUrl: string
export const strataModelChoice: string
export const strataContextTokens: number
export const strataShellEnv: string
export function readMainModelChoice(storeDir?: string): 'install' | 'strata'
