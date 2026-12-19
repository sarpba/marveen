export function readOutputTokens(usage: { output_tokens?: unknown } | null | undefined): number | null {
  const tokens = usage?.output_tokens
  return typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens >= 0 ? tokens : null
}

/** Generation timing must correspond to the same output count as the assistant message. */
export function measuredTokensPerSecond(tokens: number | null, timing: { predicted_ms?: unknown; predicted_n?: unknown } | undefined): number | null {
  const duration = timing?.predicted_ms
  if (!tokens || timing?.predicted_n !== tokens || typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return null
  const rate = tokens * 1_000 / duration
  return Number.isFinite(rate) ? rate : null
}
