import assert from "node:assert/strict";
import test from "node:test";
import { loadKnowledgeBase } from "../knowledge-base.ts";
import { buildRankingRequest, type RankingRequest } from "../ranking-request.ts";
import type { AIReasonCode } from "../reasons.ts";
import { MovementRetriever } from "../retrieval.ts";
import { validateResponse } from "../validate-response.ts";
import { domestic, sas, teamUsa } from "./fixtures.ts";

const request = buildRankingRequest(
  [teamUsa, sas, domestic],
  new MovementRetriever(loadKnowledgeBase()),
);

function evidenceId(source: RankingRequest, movementId: string, code: AIReasonCode): string {
  for (const [id, evidence] of source.candidates.get(movementId)?.evidenceById ?? []) {
    if (evidence.supports.includes(code)) return id;
  }
  throw new Error(`No ${code} evidence for ${movementId}.`);
}

const livery = evidenceId(request, "m1", "SPECIAL_LIVERY");
const foreign = evidenceId(request, "m2", "FOREIGN_CARRIER");
const pick = (movementId: string, tier: string, score: number, code: string, ids: string[]) =>
  ({ movementId, tier, score, reasons: [{ code, evidenceIds: ids }] });
const validate = (...picks: unknown[]) =>
  validateResponse(JSON.stringify({ picks }), request.candidates);

const good = pick("m1", "SPOTLIGHT", 90, "SPECIAL_LIVERY", [livery]);

test("a grounded pick keeps its tier and evidence text", () => {
  const { picks, issues } = validate(good);
  assert.equal(picks[0].tier, "SPOTLIGHT");
  assert.match(picks[0].reasons[0].evidence[0], /Team USA/);
  assert.deepEqual(issues, []);
});

test("invented, borrowed and mismatched evidence is rejected", () => {
  const { picks } = validate(
    good,
    pick("m2", "SPOTLIGHT", 90, "SPECIAL_LIVERY", ["e99"]),
  );
  assert.throws(() => validate(pick("m2", "SPOTLIGHT", 90, "SPECIAL_LIVERY", [livery])), /None of/);
  assert.deepEqual(picks.map((item) => item.movementId), ["m1"]);
  assert.throws(() => validate(pick("m2", "SPOTLIGHT", 90, "SPECIAL_LIVERY", [foreign])), /None of/);
  assert.throws(() => validate(pick("m1", "SPOTLIGHT", 90, "SPECIAL_LIVERY", [])), /None of/);
});

test("a regular foreign visitor cannot be SPOTLIGHT", () => {
  const { picks } = validate(pick("m2", "SPOTLIGHT", 95, "FOREIGN_CARRIER", [foreign]));
  assert.equal(picks[0].tier, "INTERESTING");
  assert.equal(picks[0].score, 59);
});

test("unknown movements and duplicates are ignored", () => {
  const { picks, issues } = validate(good, good, pick("m9", "SPOTLIGHT", 90, "SPECIAL_LIVERY", [livery]));
  assert.equal(picks.length, 1);
  assert.equal(issues.length, 2);
});

test("an empty list is valid and malformed output is not", () => {
  assert.deepEqual(validate().picks, []);
  assert.throws(() => validateResponse("not json", request.candidates));
  assert.throws(() => validateResponse("{}", request.candidates), /no picks array/);
});
