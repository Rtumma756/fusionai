/**
 * Token estimation — always an ESTIMATE, labelled as such in the UI.
 * Roughly 4 characters per token for English prose. The meter never
 * claims exact usage: providers count tokens their own way.
 */
export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / 4);
}
