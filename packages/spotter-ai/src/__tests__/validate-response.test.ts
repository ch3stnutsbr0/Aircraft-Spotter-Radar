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
const pick = (movementId: string, tier: string, score: number, code: string, ids: string[], note = "") =>
  ({ movementId, tier, score, reasons: [{ code, evidenceIds: ids, note }] });
/** Without the owner's rules, so that each test sees only the model's own picks. */
const candidates = new Map([...request.candidates].map(
  ([id, candidate]) => [id, { ...candidate, minimumTier: null }],
));
const validate = (...picks: unknown[]) =>
  validateResponse(JSON.stringify({ picks }), candidates);

const good = pick("m1", "SPOTLIGHT", 90, "SPECIAL_LIVERY", [livery]);

test("a grounded pick keeps its tier and evidence text", () => {
  const { picks, issues } = validate(good);
  assert.equal(picks[0].tier, "SPOTLIGHT");
  assert.equal(picks[0].reasons[0].basis, "source");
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

test("a reason from the model's own knowledge is kept and marked as unchecked", () => {
  const { picks, issues } = validate(pick("m3", "SPOTLIGHT", 70, "RARE_TYPE", [], "Few of these still fly."));
  assert.deepEqual(issues, []);
  assert.equal(picks[0].tier, "SPOTLIGHT");
  assert.deepEqual(picks[0].reasons, [{
    code: "RARE_TYPE",
    basis: "model",
    evidence: ["Claude's own knowledge, not checked: Few of these still fly."],
  }]);
  assert.throws(() => validate(pick("m3", "SPOTLIGHT", 70, "RARE_TYPE", [], " ")), /None of/);
  assert.throws(() => validate(pick("m3", "SPOTLIGHT", 70, "RARE_TYPE", ["e99"], "Rare.")), /None of/);
});

test("being foreign is not enough for SPOTLIGHT without a rule", () => {
  const { picks } = validate(pick("m2", "SPOTLIGHT", 95, "FOREIGN_CARRIER", [foreign]));
  assert.equal(picks[0].tier, "INTERESTING");
  assert.equal(picks[0].score, 59);
});

test("unknown movements and duplicates are ignored", () => {
  const { picks, issues } = validate(good, good, pick("m9", "SPOTLIGHT", 90, "SPECIAL_LIVERY", [livery]));
  assert.equal(picks.length, 1);
  assert.equal(issues.length, 2);
});

test("the owner's rules add and raise picks, and never lower one", () => {
  const withRules = (...picks: unknown[]) =>
    validateResponse(JSON.stringify({ picks }), request.candidates).picks
      .map((item) => [item.movementId, item.tier, item.score, item.reasons[0].code]);
  const added = [["m1", "SPOTLIGHT", 60, "SPECIAL_LIVERY"], ["m2", "SPOTLIGHT", 60, "FOREIGN_CARRIER"]];
  assert.deepEqual(withRules(), added);
  const low = pick("m1", "INTERESTING", 40, "SPECIAL_LIVERY", [livery]);
  assert.deepEqual(withRules(low), added);
  assert.deepEqual(withRules(good)[0], ["m1", "SPOTLIGHT", 90, "SPECIAL_LIVERY"]);
  const special = pick("m2", "SPOTLIGHT", 75, "RARE_VISITOR", [], "This aircraft rarely visits.");
  assert.deepEqual(withRules(special)[0], ["m2", "SPOTLIGHT", 75, "RARE_VISITOR"]);
  const everyday = pick("m2", "SPOTLIGHT", 70, "FOREIGN_CARRIER", [foreign]);
  assert.deepEqual(withRules(everyday)[0], ["m2", "SPOTLIGHT", 70, "FOREIGN_CARRIER"]);
});

test("an empty list is valid and malformed output is not", () => {
  assert.deepEqual(validate().picks, []);
  assert.throws(() => validateResponse("not json", request.candidates));
  assert.throws(() => validateResponse("{}", request.candidates), /no picks array/);
});
