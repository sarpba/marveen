export type ModelCapacityTarget = { agent: string; provider: 'maya' | 'strata'; endpoint: string }
export const modelCapacityPrefix: string
export function mainCapacityAgent(): string
export function defaultCapacityOrigin(): string
export function makeModelCapacityUrl(target: ModelCapacityTarget, origin?: string, directory?: string): string
export function readModelCapacityTarget(part: string, directory?: string): ModelCapacityTarget | null
export function managedCapacityTarget(baseUrl: string): ModelCapacityTarget | null
