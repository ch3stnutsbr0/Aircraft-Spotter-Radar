import { resolve } from "node:path";
import {
  AIRanker,
  FileResponseCache,
  FileSpendLedger,
  type AIRankerConfig,
} from "../../../../packages/spotter-ai/src/index.ts";
import { DEFAULT_AUDIT_ROOT } from "../../../../packages/spotter-interest-integration/src/index.ts";
import { AnthropicRankerClient } from "./anthropic-ranker-client.ts";

/** Sits beside the saved probe runs, outside the repository. */
export const AI_RANKER_DATA_ROOT = resolve(DEFAULT_AUDIT_ROOT, "../../ai-ranker");

const ledger = new FileSpendLedger(resolve(AI_RANKER_DATA_ROOT, "spend"));
const cache = new FileResponseCache(resolve(AI_RANKER_DATA_ROOT, "cache"));

export function createAIRanker(config: AIRankerConfig): AIRanker {
  return new AIRanker({
    config,
    client: new AnthropicRankerClient(),
    ledger,
    cache,
    onFallback(reason, error) {
      const cause = error instanceof Error && error.cause instanceof Error
        ? ` ${error.cause.message}`
        : "";
      console.warn(
        `AI ranker fell back to rules (${reason}): ${error instanceof Error ? error.message : "Unknown error"}${cause}`,
      );
    },
  });
}
