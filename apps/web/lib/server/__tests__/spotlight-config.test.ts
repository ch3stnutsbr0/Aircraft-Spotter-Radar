import assert from "node:assert/strict";
import test from "node:test";
import { DailySpotlightError } from "../../../../../packages/daily-spotlight/src/index.ts";
import { readFlightAwareApiKey, readSpotlightConfig } from "../spotlight-config.ts";

test("mock is the safe default and requires no FlightAware credential", () => {
  const config = readSpotlightConfig({});
  assert.equal(config.dataSource, "MOCK");
  assert.equal(config.ranker, "legacy-rule");
  assert.equal(config.windowMinutes, 60);
  assert.equal(config.cacheSeconds, 300);
  assert.equal(config.maxPagesPerEndpoint, 1);
});

test("ranker configuration defaults to legacy and accepts AI", () => {
  assert.equal(readSpotlightConfig({}).ranker, "legacy-rule");
  const ai = readSpotlightConfig({ SPOTLIGHT_RANKER: "ai" });
  assert.equal(ai.ranker, "ai");
  assert.equal(ai.ai.modelId, "claude-haiku-5-5");
  assert.equal(ai.ai.monthlyBudgetUsd, 20);
  assert.throws(
    () => readSpotlightConfig({ SPOTLIGHT_RANKER: "unknown" }),
    /must be legacy-rule or ai/,
  );
});

test("AI settings reject unpriced models and unusable budgets", () => {
  assert.throws(
    () => readSpotlightConfig({ SPOTLIGHT_AI_MODEL: "some-other-model" }),
    /SPOTLIGHT_AI_MODEL must be one of/,
  );
  for (const value of ["0", "-1", "abc", "1000"]) {
    assert.throws(
      () => readSpotlightConfig({ SPOTLIGHT_AI_MONTHLY_BUDGET_USD: value }),
      /SPOTLIGHT_AI_MONTHLY_BUDGET_USD must be a dollar amount/,
    );
  }
});

test("flightaware configuration selects the live source explicitly", () => {
  const config = readSpotlightConfig({ SPOTLIGHT_DATA_SOURCE: "flightaware" });
  assert.equal(config.dataSource, "FLIGHTAWARE");
});

test("missing FlightAware key has a readable controlled error", () => {
  assert.throws(
    () => readFlightAwareApiKey({}),
    (error: unknown) => error instanceof DailySpotlightError
      && error.code === "CONFIGURATION"
      && error.userMessage.includes("FLIGHTAWARE_AEROAPI_KEY"),
  );
});

test("configuration never includes secret-bearing values", () => {
  const secret = "secret-test-key";
  const config = readSpotlightConfig({
    SPOTLIGHT_DATA_SOURCE: "flightaware",
    FLIGHTAWARE_AEROAPI_KEY: secret,
  });
  assert.equal(JSON.stringify(config).includes(secret), false);
});
