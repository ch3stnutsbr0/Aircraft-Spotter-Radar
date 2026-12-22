import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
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
import { mockMovementInputs } from "../lib/mock-movements.ts";
import { rankingToCsv } from "../lib/server/ranking-csv.ts";
import { createAIRanker } from "../lib/server/ai-ranker.ts";
import { readSpotlightConfig } from "../lib/server/spotlight-config.ts";

const USAGE = [
  "Usage: pnpm rank:saved -- <run-directory | --mock> [options]",
  "",
  "Ranks a saved FlightAware run, or the app's sample flights, with the rules and",
  "with the AI ranker.",
  "It never calls FlightAware. Without --dry-run it makes at most one paid model",
  "call. A cached request is free.",
  "",
  "--mock         Rank the app's sample flights instead of a saved run.",
  "--all-fetched  Also rank fetched flights scheduled outside the run's window,",
  "               such as a delayed flight that lands inside it.",
  "--csv FILE     Save every flight with its result and reasons.",
  "--dry-run      Print the exact model request and its maximum cost. No model call.",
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

async function loadRun(path: string | null, includeAllFetched: boolean) {
  if (path === null) {
    return {
      runId: "sample flights",
      movements: mockMovementInputs,
      context: {
        airport: "KATL",
        windowStart: new Date("2026-08-19T18:00:00.000Z"),
        windowEnd: new Date("2026-08-19T22:00:00.000Z"),
      },
    };
  }
  const run = await rescoreAudit(path, { includeAllFetched });
  return {
    runId: run.runId,
    movements: run.scoredMovements.map((item) => item.movement),
    context: { airport: run.airport, windowStart: run.windowStart, windowEnd: run.windowEnd },
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((argument) => argument !== "--");
  const takeFlag = (flag: string): boolean => {
    const index = args.indexOf(flag);
    if (index >= 0) args.splice(index, 1);
    return index >= 0;
  };
  const dryRun = takeFlag("--dry-run");
  const mock = takeFlag("--mock");
  const includeAllFetched = takeFlag("--all-fetched");
  const csvIndex = args.indexOf("--csv");
  const csvPath = csvIndex >= 0 ? args.splice(csvIndex, 2)[1] : null;
  if (
    args.length !== (mock ? 0 : 1)
    || args[0]?.startsWith("--")
    || (csvIndex >= 0 && (!csvPath || csvPath.startsWith("--")))
  ) throw new Error(USAGE);

  const { runId, movements, context } = await loadRun(mock ? null : args[0], includeAllFetched);
  if (movements.length === 0) throw new Error("This run has no movements in its window.");
  const config = readSpotlightConfig();
  const ranker = createAIRanker(config.ai);
  const retriever = new MovementRetriever(loadKnowledgeBase());

  if (dryRun) {
    const request = buildRankingRequest(movements, retriever);
    console.log([
      `Run: ${runId}`,
      `Model: ${config.ai.modelId} (${config.ai.effort} effort)`,
      `Movements: ${movements.length}`,
      `Maximum cost: $${ranker.maximumCostUsd(request).toFixed(4)}`,
      "",
      request.system,
      request.user,
    ].join("\n"));
    return;
  }

  const rules = await new LegacyRuleRanker().rank(movements, context);
  const ai = await ranker.rank(movements, context);
  console.log(`Run: ${runId}\n`);
  console.log(formatRanking("Rules", rules));
  const metadata = ai[0].metadata ?? {};
  if (metadata.fallbackReason) {
    console.log(`\nAI: no result (${String(metadata.fallbackReason)})`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n${formatRanking("AI", ai)}`);
  if (metadata.validationIssues) {
    console.log(`\nCorrections made to the model's answer: ${String(metadata.validationIssues)}`);
  }
  console.log(`\nCost: $${Number(metadata.costUsd).toFixed(4)}${metadata.cached ? " (cached)" : ""}`);
  if (csvPath) {
    const file = resolve(csvPath);
    await writeFile(file, rankingToCsv(ai, rules, retriever, context.airport));
    console.log(`Saved ${ai.length} flights to ${file}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
