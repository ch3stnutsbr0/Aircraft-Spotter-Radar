import {
  DailySpotlightError,
  LegacyRuleRanker,
  type MovementRanker,
  type SpotlightDataSource,
} from "../../../../packages/daily-spotlight/src/index.ts";
import {
  PRICED_MODELS,
  type AIEffort,
  type AIRankerConfig,
} from "../../../../packages/spotter-ai/src/index.ts";
import { createAIRanker } from "./ai-ranker.ts";

export interface SpotlightRuntimeConfig {
  dataSource: SpotlightDataSource;
  ranker: "legacy-rule" | "ai";
  ai: AIRankerConfig;
  airport: "KATL";
  windowMinutes: number;
  cacheSeconds: number;
  maxPagesPerEndpoint: number;
  auditFreshLiveRuns: boolean;
}

export function createSpotlightRanker(
  config: Pick<SpotlightRuntimeConfig, "ranker" | "ai">,
): MovementRanker {
  switch (config.ranker) {
    case "legacy-rule":
      return new LegacyRuleRanker();
    case "ai":
      return createAIRanker(config.ai);
  }
}

const numberSetting = (
  value: string | undefined,
  fallback: number,
  name: string,
  minimum: number,
  maximum: number,
): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new DailySpotlightError(
      "CONFIGURATION",
      `${name} must be a whole number from ${minimum} to ${maximum}.`,
    );
  }
  return parsed;
};

const usdSetting = (
  value: string | undefined,
  fallback: number,
  name: string,
  maximum: number,
): number => {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > maximum) {
    throw new DailySpotlightError(
      "CONFIGURATION",
      `${name} must be a dollar amount above 0 and up to ${maximum}.`,
    );
  }
  return parsed;
};

const AI_EFFORTS: readonly AIEffort[] = ["low", "medium", "high"];

function readAIRankerConfig(
  environment: Readonly<Record<string, string | undefined>>,
): AIRankerConfig {
  const modelId = environment.SPOTLIGHT_AI_MODEL?.trim() || "claude-haiku-5-5";
  if (!PRICED_MODELS.includes(modelId)) {
    throw new DailySpotlightError(
      "CONFIGURATION",
      `SPOTLIGHT_AI_MODEL must be one of: ${PRICED_MODELS.join(", ")}.`,
    );
  }
  const rawEffort = environment.SPOTLIGHT_AI_EFFORT?.trim().toLowerCase() || "medium";
  const effort = AI_EFFORTS.find((value) => value === rawEffort);
  if (!effort) {
    throw new DailySpotlightError(
      "CONFIGURATION",
      `SPOTLIGHT_AI_EFFORT must be one of: ${AI_EFFORTS.join(", ")}.`,
    );
  }
  return {
    modelId,
    effort,
    maxOutputTokens: 16_000,
    timeoutMs: 60_000,
    runBudgetUsd: usdSetting(
      environment.SPOTLIGHT_AI_RUN_BUDGET_USD,
      0.05,
      "SPOTLIGHT_AI_RUN_BUDGET_USD",
      5,
    ),
    monthlyBudgetUsd: usdSetting(
      environment.SPOTLIGHT_AI_MONTHLY_BUDGET_USD,
      20,
      "SPOTLIGHT_AI_MONTHLY_BUDGET_USD",
      100,
    ),
  };
}

const booleanSetting = (value: string | undefined, name: string): boolean => {
  if (value === undefined || value.trim() === "") return false;
  if (["1", "true", "yes"].includes(value.trim().toLowerCase())) return true;
  if (["0", "false", "no"].includes(value.trim().toLowerCase())) return false;
  throw new DailySpotlightError(
    "CONFIGURATION",
    `${name} must be true or false.`,
  );
};

export function readSpotlightConfig(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): SpotlightRuntimeConfig {
  const rawSource = environment.SPOTLIGHT_DATA_SOURCE?.trim().toLowerCase()
    || "mock";
  if (rawSource !== "mock" && rawSource !== "flightaware") {
    throw new DailySpotlightError(
      "CONFIGURATION",
      "SPOTLIGHT_DATA_SOURCE must be mock or flightaware.",
    );
  }
  const rawRanker = environment.SPOTLIGHT_RANKER?.trim().toLowerCase()
    || "legacy-rule";
  if (rawRanker !== "legacy-rule" && rawRanker !== "ai") {
    throw new DailySpotlightError(
      "CONFIGURATION",
      "SPOTLIGHT_RANKER must be legacy-rule or ai.",
    );
  }

  return {
    dataSource: rawSource === "mock" ? "MOCK" : "FLIGHTAWARE",
    ranker: rawRanker,
    ai: readAIRankerConfig(environment),
    airport: "KATL",
    windowMinutes: numberSetting(
      environment.SPOTLIGHT_WINDOW_MINUTES,
      60,
      "SPOTLIGHT_WINDOW_MINUTES",
      15,
      180,
    ),
    cacheSeconds: numberSetting(
      environment.SPOTLIGHT_CACHE_SECONDS,
      300,
      "SPOTLIGHT_CACHE_SECONDS",
      60,
      3600,
    ),
    maxPagesPerEndpoint: numberSetting(
      environment.SPOTLIGHT_MAX_PAGES,
      1,
      "SPOTLIGHT_MAX_PAGES",
      1,
      5,
    ),
    auditFreshLiveRuns: booleanSetting(
      environment.SPOTLIGHT_WEB_AUDIT,
      "SPOTLIGHT_WEB_AUDIT",
    ),
  };
}

export function readFlightAwareApiKey(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const key = environment.FLIGHTAWARE_AEROAPI_KEY?.trim();
  if (!key) {
    throw new DailySpotlightError(
      "CONFIGURATION",
      "FlightAware mode requires FLIGHTAWARE_AEROAPI_KEY in .env.local.",
    );
  }
  return key;
}
