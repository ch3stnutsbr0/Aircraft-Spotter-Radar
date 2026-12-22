import {
  LegacyRuleRanker,
  type RankedMovement,
} from "../../../packages/daily-spotlight/src/index.ts";
import {
  buildRankingRequest,
  loadKnowledgeBase,
  MovementRetriever,
} from "../../../packages/spotter-ai/src/index.ts";
import { rescoreAudit } from "../../../packages/spotter-interest-integration/src/index.ts";
import { createAIRanker } from "../lib/server/ai-ranker.ts";
import { readSpotlightConfig } from "../lib/server/spotlight-config.ts";

const USAGE = [
  "Usage: pnpm rank:saved -- <run-directory> [--dry-run]",
  "",
  "Ranks a saved FlightAware run with the rules and with the AI ranker.",
  "It never calls FlightAware. Without --dry-run it makes at most one paid model",
  "call. A cached request, or a window with only routine traffic, is free.",
  "",
  "--dry-run  Print the exact model request and its maximum cost. No model call.",
].join("\n");

function formatRanking(title: string, ranked: readonly RankedMovement[]): string {
  const noteworthy = ranked.filter((item) => item.tier !== "ROUTINE");
  const lines = noteworthy.flatMap((item) => {
    const { movement } = item;
    const airport = movement.movementType === "ARRIVAL"
      ? `from ${movement.originAirport}`
      : `to ${movement.destinationAirport}`;
    return [
      `${String(item.rank).padStart(3)}. ${item.tier.padEnd(11)} ${String(item.score).padStart(5)}  ${movement.ident} ${movement.aircraftType ?? "?"} ${movement.registration ?? "?"} ${airport}`,
      `     ${item.reasons.map((reason) => reason.label).join(", ")}`,
      ...item.reasons.flatMap((reason) => reason.evidence ?? []).map((text) => `       - ${text}`),
    ];
  });
  return [
    `${title}: ${noteworthy.length} noteworthy of ${ranked.length}`,
    ...lines,
  ].join("\n");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((argument) => argument !== "--");
  const dryRun = args.includes("--dry-run");
  const paths = args.filter((argument) => argument !== "--dry-run");
  if (paths.length !== 1 || paths[0].startsWith("--")) throw new Error(USAGE);

  const run = await rescoreAudit(paths[0]);
  const movements = run.scoredMovements.map((item) => item.movement);
  if (movements.length === 0) throw new Error("This run has no movements in its window.");
  const config = readSpotlightConfig();
  const ranker = createAIRanker(config.ai);

  if (dryRun) {
    const request = buildRankingRequest(movements, new MovementRetriever(loadKnowledgeBase()));
    console.log([
      `Run: ${run.runId}`,
      `Model: ${config.ai.modelId} (${config.ai.effort} effort)`,
      `Movements with evidence: ${request.candidates.size}/${movements.length}`,
      request.candidates.size > 0
        ? `Maximum cost: $${ranker.maximumCostUsd(request).toFixed(4)}`
        : "Every movement is routine, so no model call would be made.",
      "",
      request.system,
      request.user,
    ].join("\n"));
    return;
  }

  const context = {
    airport: run.airport,
    windowStart: run.windowStart,
    windowEnd: run.windowEnd,
  };
  const rules = await new LegacyRuleRanker().rank(movements, context);
  const ai = await ranker.rank(movements, context);
  console.log(`Run: ${run.runId}\n`);
  console.log(formatRanking("Rules", rules));
  const metadata = ai[0].metadata ?? {};
  if (metadata.fallbackReason) {
    console.log(`\nAI: no result (${String(metadata.fallbackReason)})`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n${formatRanking("AI", ai)}`);
  console.log(`\nCost: $${Number(metadata.costUsd).toFixed(4)}${metadata.cached ? " (cached)" : ""}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
