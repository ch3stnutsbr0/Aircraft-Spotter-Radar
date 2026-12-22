import assert from "node:assert/strict";
import test from "node:test";
import { KnowledgeBase, loadKnowledgeBase } from "../knowledge-base.ts";

test("the shipped knowledge base loads and resolves both code systems", () => {
  const knowledge = loadKnowledgeBase();
  assert.equal(knowledge.findOperator("SAS")?.name, "SAS Scandinavian Airlines");
  assert.equal(knowledge.findOperator("sk")?.icao, "SAS");
  assert.equal(knowledge.findLivery("n521dn")?.operatorIcao, "DAL");
  assert.equal(knowledge.findLivery("N340DN"), undefined);
  assert.equal(knowledge.toIcaoAirport("ICN"), "RKSI");
});

test("records without a known source and duplicate records are rejected", () => {
  const { data } = loadKnowledgeBase();
  const livery = data.specialLiveries[0];
  assert.throws(
    () => new KnowledgeBase({ ...data, specialLiveries: [{ ...livery, sourceIds: ["nowhere"] }] }),
    /unknown source/,
  );
  assert.throws(
    () => new KnowledgeBase({ ...data, specialLiveries: [{ ...livery, sourceIds: [] }] }),
    /needs a source/,
  );
  assert.throws(
    () => new KnowledgeBase({ ...data, specialLiveries: [livery, livery] }),
    /duplicate/,
  );
});
