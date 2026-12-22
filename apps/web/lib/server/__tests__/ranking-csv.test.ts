import assert from "node:assert/strict";
import test from "node:test";
import type { RankedMovement } from "../../../../../packages/daily-spotlight/src/index.ts";
import {
  loadKnowledgeBase,
  MovementRetriever,
} from "../../../../../packages/spotter-ai/src/index.ts";
import { parseCsvObjects } from "../../../../../packages/spotter-interest-integration/src/index.ts";
import { makeRealMovement } from "../../../../../packages/spotter-interest-integration/src/__tests__/fixtures.ts";
import { rankingToCsv } from "../ranking-csv.ts";

function ranked(id: string, arrival: string, overrides: Partial<RankedMovement>): RankedMovement {
  return {
    movement: {
      ...makeRealMovement(),
      id,
      ident: id,
      movementType: "ARRIVAL",
      scheduledArrivalTime: new Date(arrival),
      estimatedArrivalTime: new Date(arrival),
    } as RankedMovement["movement"],
    rank: 1,
    score: 10,
    displayScore: 10,
    tier: "ROUTINE",
    reasons: [],
    rankerId: "ai",
    ...overrides,
  };
}

test("every movement is exported, picks first, with sourced and unchecked facts apart", () => {
  const late = ranked("LATE", "2026-12-22T20:50:00Z", {});
  const early = ranked("EARLY", "2026-12-22T20:05:00Z", {});
  const pick = ranked("PICK", "2026-12-22T20:30:00Z", {
    tier: "SPOTLIGHT",
    score: 80,
    reasons: [
      { code: "SPECIAL_LIVERY", label: "Special Livery", evidence: ["Listed, with a comma"], basis: "source" },
      { code: "RARE_TYPE", label: "Rare Aircraft Type", evidence: ["Few still fly."], basis: "model" },
    ],
  });
  const ai = [late, early, pick];
  const csv = rankingToCsv(ai, ai, new MovementRetriever(loadKnowledgeBase()), "KATL");
  assert.ok(csv.startsWith("\uFEFF"));
  const rows = parseCsvObjects(csv.slice(1));
  assert.deepEqual(rows.map((row) => row.flight), ["PICK", "EARLY", "LATE"]);
  assert.equal(rows[0].scheduled_local, "2026-12-22 15:30");
  assert.equal(rows[0].ai_reasons, "Special Livery, Rare Aircraft Type");
  assert.equal(rows[0].sourced_facts, "Listed, with a comma");
  assert.equal(rows[0].ai_own_knowledge_unchecked, "Few still fly.");
  assert.equal(rows[1].ai_score, "");
});
