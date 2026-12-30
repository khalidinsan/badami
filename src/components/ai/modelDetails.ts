import type { AiModel } from "@/lib/aiProviders";

function formatPrice(perToken: number): string {
  const perMillion = perToken * 1_000_000;
  if (perMillion === 0) return "Free";
  if (perMillion < 0.01) return "<$0.01";
  return `$${perMillion.toFixed(2)}`;
}

function formatTokens(count: number): string {
  return count >= 1_000_000
    ? `${+(count / 1_000_000).toFixed(1)}M`
    : `${Math.round(count / 1000)}k`;
}

/** "200k, $3.00 / $15.00": what it can read and what it costs, as far as the provider says */
export const modelDetails = (model: AiModel | undefined): string =>
  [
    model?.contextLength && formatTokens(model.contextLength),
    model?.pricing && `${formatPrice(model.pricing.prompt)} / ${formatPrice(model.pricing.completion)}`,
  ]
    .filter(Boolean)
    .join(", ");
