export const legacyStrataModel: string
export const mayaEnabled: boolean
export const mayaModel: string
export const mayaModelChoice: string
export const mayaFixedModelPrefix: string
export function isKnownMayaModel(model: string): boolean
export const mayaBaseUrl: string
export function localModelFor(model: string): string
export const mayaShellEnv: string
export function mayaShellEnvFor(model: string): string
export function mayaEnv(inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv
export const strataModel: string
export const strataBaseUrl: string
export const strataModelChoice: string
export const strataFixedModelPrefix: string
export const strataContextTokens: number
export const strataShellEnv: string
export type LocalModelProvider = 'maya' | 'strata'
export type LocalModelEndpointSetting = 'MAYA_BASE_URL' | 'STRATA_BASE_URL'
export const localModelEndpointDefaults: Record<LocalModelEndpointSetting, string>
export function isLocalModelEndpointSetting(key: string): key is LocalModelEndpointSetting
export function normalizeLocalModelEndpoint(value: unknown): string | null
export function localModelEndpointFromEnv(key: LocalModelEndpointSetting): string | undefined
export function localModelBaseUrl(provider: LocalModelProvider): string
export type LocalModelSelection = {
  provider: LocalModelProvider
  model: string
  baseUrl: string
  contextTokens: number | null
  mode: 'inherit' | 'fixed'
  choice: string
}
export type MainLocalModelChoice = 'install' | 'strata' | 'maya:default' | `maya:model:${string}` | `strata:${string}`
export function resolveLocalModelChoice(value: unknown, fields?: { provider?: LocalModelProvider; mode?: unknown; baseUrl?: string }): LocalModelSelection | null
export function validMainModelChoice(choice: unknown): choice is MainLocalModelChoice
export function resolveMainModelChoice(choice: MainLocalModelChoice, hasCustomProvider?: boolean): LocalModelSelection | null
export function resolveWorkerModelChoice(override: string | null, useMaya?: boolean): (LocalModelSelection & { ignored: boolean }) | null
export function localModelShellEnv(selection: LocalModelSelection, capacityAgent?: string): string
export function localModelProcessEnv(selection: LocalModelSelection, inherited: NodeJS.ProcessEnv, capacityAgent?: string): NodeJS.ProcessEnv
export function readMainModelChoice(storeDir?: string): MainLocalModelChoice
