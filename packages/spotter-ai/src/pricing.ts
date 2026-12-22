interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
  /** Some models charge more for the whole request above a prompt length. */
  longPrompt?: {
    aboveInputTokens: number;
    inputPerMillion: number;
    outputPerMillion: number;
  };
}

/** Anthropic list prices in USD, checked 2026-12-22. Update when prices change. */
const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-haiku-5-5": {
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    longPrompt: { aboveInputTokens: 100_000, inputPerMillion: 0.5, outputPerMillion: 2.5 },
  },
  "claude-sonnet-5-6": { inputPerMillion: 2, outputPerMillion: 10 },
  "claude-opus-5-6": { inputPerMillion: 4, outputPerMillion: 20 },
};

/** The budget guard needs a price, so only priced models can be selected. */
export const PRICED_MODELS = Object.keys(MODEL_PRICES);

export function costUsd(modelId: string, inputTokens: number, outputTokens: number): number {
  const price = MODEL_PRICES[modelId];
  if (!price) throw new Error(`No price is configured for model '${modelId}'.`);
  const rate = price.longPrompt && inputTokens > price.longPrompt.aboveInputTokens
    ? price.longPrompt
    : price;
  return (inputTokens * rate.inputPerMillion + outputTokens * rate.outputPerMillion) / 1_000_000;
}

/** Deliberately high. Dense JSON runs near three characters per token. */
export function estimateInputTokens(text: string): number {
  return Math.ceil(text.length / 2);
}
