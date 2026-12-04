import type { ProviderConfig, TokenUsage } from "./types";

/** Provider usage shapes vary; missing fields are simply zero. */
export interface RawUsage {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  outputTokenDetails?: { reasoningTokens?: number | null } | null;
  inputTokenDetails?: { cacheReadTokens?: number | null } | null;
}

export function normaliseUsage(raw: RawUsage | undefined): TokenUsage | undefined {
  if (!raw) return undefined;
  const inputTokens = raw.inputTokens ?? 0;
  const outputTokens = raw.outputTokens ?? 0;
  const totalTokens = raw.totalTokens ?? inputTokens + outputTokens;
  if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0) return undefined;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(raw.outputTokenDetails?.reasoningTokens
      ? { reasoningTokens: raw.outputTokenDetails.reasoningTokens }
      : {}),
    ...(raw.inputTokenDetails?.cacheReadTokens
      ? { cachedInputTokens: raw.inputTokenDetails.cacheReadTokens }
      : {}),
  };
}

/** Compact token counts for footers: 950, 1.2k, 15k, 1.1M. */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  const thousands = count / 1000;
  if (thousands < 100) {
    return `${thousands.toFixed(1).replace(/\.0$/, "")}k`;
  }
  if (count < 1_000_000) return `${Math.round(thousands)}k`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** USD for one turn, or null when the provider has no prices configured. */
export function estimateCost(
  usage: TokenUsage | undefined,
  pricing: ProviderConfig["pricing"] | undefined,
): number | null {
  if (!usage || !pricing) return null;
  const cost =
    (usage.inputTokens / 1_000_000) * pricing.inputPerMillion +
    (usage.outputTokens / 1_000_000) * pricing.outputPerMillion;
  return Number.isFinite(cost) ? cost : null;
}

export function formatCost(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

/** Adds two turns' usage, keeping whichever side exists when one is missing. */
export function combineUsage(
  first: TokenUsage | undefined,
  second: TokenUsage | undefined,
): TokenUsage | undefined {
  if (!first) return second;
  if (!second) return first;
  return sumUsage([first, second]);
}

/** Sums usage across messages for a chat-level total. */
export function sumUsage(usages: (TokenUsage | undefined)[]): TokenUsage {
  return usages.reduce<TokenUsage>(
    (total, usage) => {
      if (!usage) return total;
      return {
        inputTokens: total.inputTokens + usage.inputTokens,
        outputTokens: total.outputTokens + usage.outputTokens,
        totalTokens: total.totalTokens + usage.totalTokens,
        ...(total.reasoningTokens || usage.reasoningTokens
          ? { reasoningTokens: (total.reasoningTokens ?? 0) + (usage.reasoningTokens ?? 0) }
          : {}),
      };
    },
    { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
  );
}
