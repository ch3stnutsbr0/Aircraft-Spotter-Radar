import { createHash } from "node:crypto";
import type { AircraftMovement } from "../../domain/src/index.ts";
import {
  LegacyRuleRanker,
  type MovementRanker,
  type RankedMovement,
  type RankingContext,
} from "../../daily-spotlight/src/index.ts";
import { loadKnowledgeBase } from "./knowledge-base.ts";
import { costUsd, estimateInputTokens } from "./pricing.ts";
import {
  buildRankingRequest,
  PROMPT_VERSION,
  type RankingRequest,
} from "./ranking-request.ts";
import { AI_REASON_LABELS } from "./reasons.ts";
import { MovementRetriever } from "./retrieval.ts";
import type { ResponseCache, SpendLedger } from "./storage.ts";
import {
  UnbilledRequestError,
  type AIFallbackReason,
  type AIRankerConfig,
  type RankerModelClient,
} from "./types.ts";
import { validateResponse, type ValidationResult } from "./validate-response.ts";

const MAXIMUM_ROUTINE_SCORE = 24;

class RankingFailure extends Error {
  readonly reason: AIFallbackReason;

  constructor(reason: AIFallbackReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RankingFailure";
    this.reason = reason;
  }
}

export interface AIRankerDependencies {
  config: AIRankerConfig;
  client: RankerModelClient;
  ledger: SpendLedger;
  cache: ResponseCache;
  retriever?: MovementRetriever;
  /** Used on any failure, and as the order of routine traffic. */
  fallback?: MovementRanker;
  now?: () => Date;
  onFallback?: (reason: AIFallbackReason, error: unknown) => void;
}

interface ModelResult extends ValidationResult {
  cached: boolean;
  costUsd: number;
}

/**
 * Looks up sourced evidence for each movement, then asks a hosted model to pick
 * the noteworthy ones. Any failure returns the rule ranker's result instead.
 */
export class AIRanker implements MovementRanker {
  readonly id = "ai";
  private readonly dependencies: AIRankerDependencies;
  private readonly retriever: MovementRetriever;
  private readonly fallback: MovementRanker;
  private readonly now: () => Date;

  constructor(dependencies: AIRankerDependencies) {
    this.dependencies = dependencies;
    this.retriever = dependencies.retriever ?? new MovementRetriever(loadKnowledgeBase());
    this.fallback = dependencies.fallback ?? new LegacyRuleRanker();
    this.now = dependencies.now ?? (() => new Date());
  }

  async rank(
    movements: readonly AircraftMovement[],
    context: RankingContext,
  ): Promise<RankedMovement[]> {
    const ruleRanked = await this.fallback.rank(movements, context);
    if (movements.length === 0) return ruleRanked;
    try {
      const request = buildRankingRequest(movements, this.retriever);
      const result = request.candidates.size > 0
        ? await this.askModel(request)
        : { picks: [], issues: [], cached: false, costUsd: 0 };
      return this.applyPicks(ruleRanked, request, result);
    } catch (error) {
      const reason = error instanceof RankingFailure ? error.reason : "INTERNAL_ERROR";
      this.dependencies.onFallback?.(reason, error);
      return ruleRanked.map((item) => ({
        ...item,
        metadata: { ...item.metadata, requestedRanker: this.id, fallbackReason: reason },
      }));
    }
  }

  /** The most one request can cost, counting every attempt the client may make. */
  maximumCostUsd(request: RankingRequest): number {
    const { client, config } = this.dependencies;
    const inputTokens = estimateInputTokens(
      request.system + request.user + JSON.stringify(request.outputSchema),
    );
    return costUsd(config.modelId, inputTokens, config.maxOutputTokens) * client.maxAttempts;
  }

  private cacheKey(request: RankingRequest): string {
    const { modelId, effort } = this.dependencies.config;
    return createHash("sha256")
      .update(JSON.stringify([
        PROMPT_VERSION,
        modelId,
        effort,
        request.system,
        request.user,
        request.outputSchema,
      ]))
      .digest("hex");
  }

  private async askModel(request: RankingRequest): Promise<ModelResult> {
    const { cache, client, config, ledger } = this.dependencies;
    const key = this.cacheKey(request);
    const cachedText = await cache.get(key);
    if (cachedText !== null) {
      return { ...this.validate(cachedText, request), cached: true, costUsd: 0 };
    }

    const maximumUsd = this.maximumCostUsd(request);
    if (maximumUsd > config.runBudgetUsd) {
      throw new RankingFailure(
        "RUN_BUDGET",
        `This ranking could cost $${maximumUsd.toFixed(4)}, above the $${config.runBudgetUsd} limit per run.`,
      );
    }
    const at = this.now();
    const reservation = await ledger.reserve({
      maximumUsd,
      limitUsd: config.monthlyBudgetUsd,
      at,
    });
    if (reservation === null) {
      throw new RankingFailure(
        "MONTHLY_BUDGET",
        `The $${config.monthlyBudgetUsd} monthly AI budget is used up.`,
      );
    }

    let response;
    try {
      response = await client.complete({
        modelId: config.modelId,
        effort: config.effort,
        maxOutputTokens: config.maxOutputTokens,
        timeoutMs: config.timeoutMs,
        system: request.system,
        user: request.user,
        outputSchema: request.outputSchema,
      });
    } catch (error) {
      if (error instanceof UnbilledRequestError) {
        await ledger.settle({ id: reservation, actualUsd: 0, at });
      }
      throw new RankingFailure("MODEL_ERROR", "The model request failed.", { cause: error });
    }

    const actualUsd = costUsd(config.modelId, response.inputTokens, response.outputTokens);
    await ledger.settle({ id: reservation, actualUsd, at });
    if (!response.complete) {
      throw new RankingFailure(
        "INCOMPLETE_RESPONSE",
        `The model stopped early (${response.stopReason ?? "unknown reason"}).`,
      );
    }
    const validated = this.validate(response.text, request);
    await cache.set(key, response.text);
    return { ...validated, cached: false, costUsd: actualUsd };
  }

  private validate(text: string, request: RankingRequest): ValidationResult {
    try {
      return validateResponse(text, request.candidates);
    } catch (error) {
      throw new RankingFailure("INVALID_RESPONSE", "The model response was not usable.", {
        cause: error,
      });
    }
  }

  private applyPicks(
    ruleRanked: readonly RankedMovement[],
    request: RankingRequest,
    result: ModelResult,
  ): RankedMovement[] {
    const pickByMovement = new Map(result.picks.map((pick) => [
      request.candidates.get(pick.movementId)?.movement.id,
      pick,
    ]));
    const metadata = {
      modelId: this.dependencies.config.modelId,
      promptVersion: PROMPT_VERSION,
      cached: result.cached,
      costUsd: result.costUsd,
      validationIssues: result.issues.length,
    };

    // Sorting is stable, so equal scores keep the rule ranker's order.
    return ruleRanked
      .map((item): RankedMovement => {
        const pick = pickByMovement.get(item.movement.id);
        const score = pick?.score ?? Math.min(item.score, MAXIMUM_ROUTINE_SCORE);
        return {
          movement: item.movement,
          rank: 0,
          score,
          displayScore: score,
          tier: pick?.tier ?? "ROUTINE",
          reasons: pick?.reasons.map(({ code, evidence }) => ({
            code,
            label: AI_REASON_LABELS[code],
            evidence,
          })) ?? [],
          rankerId: this.id,
          metadata,
        };
      })
      .sort((first, second) => second.score - first.score)
      .map((item, index) => ({ ...item, rank: index + 1 }));
  }
}
