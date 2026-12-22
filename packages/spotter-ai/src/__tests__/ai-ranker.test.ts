import assert from "node:assert/strict";
import test from "node:test";
import { LegacyRuleRanker } from "../../../daily-spotlight/src/index.ts";
import { AIRanker, type AIRankerDependencies } from "../ai-ranker.ts";
import { UnbilledRequestError, type RankerModelRequest } from "../types.ts";
import {
  config, context, domestic, FakeClient, MemoryCache, MemoryLedger, sas, teamUsa,
} from "./fixtures.ts";

const movements = [domestic, sas, teamUsa];

/** Finds evidence IDs in the prompt, as the model would. */
function pickNoteworthy({ user }: RankerModelRequest) {
  const evidenceId = (text: string) => {
    const line = user.split("\n").find((item) => item.includes(`"text"`) && item.includes(text));
    assert.ok(line, `no evidence mentions ${text}`);
    return (JSON.parse(line) as { id: string }).id;
  };
  return {
    picks: [
      { movementId: "m2", tier: "INTERESTING", score: 50, reasons: [{ code: "FOREIGN_CARRIER", evidenceIds: [evidenceId("foreign airline")], note: "" }] },
      { movementId: "m1", tier: "SPOTLIGHT", score: 92, reasons: [{ code: "SPECIAL_LIVERY", evidenceIds: [evidenceId("Team USA")], note: "" }] },
    ],
  };
}

function setup(overrides: Partial<AIRankerDependencies> = {}) {
  const client = new FakeClient(pickNoteworthy);
  const ledger = new MemoryLedger();
  const cache = new MemoryCache();
  const ranker = new AIRanker({ config, client, ledger, cache, ...overrides });
  return { ranker, client, ledger, cache };
}

test("picks are ranked first and every movement is kept", async () => {
  const { ranker, ledger } = setup();
  const ranked = await ranker.rank(movements, context);
  assert.deepEqual(ranked.map((item) => [item.movement.id, item.rank, item.tier]), [
    ["a", 1, "SPOTLIGHT"], ["b", 2, "INTERESTING"], ["c", 3, "ROUTINE"],
  ]);
  assert.equal(ranked[0].reasons[0].label, "Special Livery");
  assert.match(ranked[0].reasons[0].evidence?.[0] ?? "", /N521DN/);
  assert.equal(ranked[0].rankerId, "ai");
  // 1,000 input tokens at $0.10 and 1,000 output tokens at $0.50 per million.
  assert.ok(Math.abs(await ledger.spentUsd() - 0.0006) < 1e-9);
});

test("an identical request is answered from the cache at no cost", async () => {
  const { ranker, client, ledger } = setup();
  await ranker.rank(movements, context);
  const spent = await ledger.spentUsd();
  const again = await ranker.rank([...movements].reverse(), context);
  assert.equal(client.requests.length, 1);
  assert.equal(await ledger.spentUsd(), spent);
  assert.equal(again[0].metadata?.cached, true);
});

async function assertFallsBack(
  overrides: Partial<AIRankerDependencies>,
  reason: string,
): Promise<ReturnType<typeof setup>> {
  const reported: string[] = [];
  const parts = setup({ onFallback: (value) => reported.push(value), ...overrides });
  const ranked = await parts.ranker.rank(movements, context);
  const rules = await new LegacyRuleRanker().rank(movements, context);
  assert.deepEqual(
    ranked.map((item) => [item.movement.id, item.score, item.rankerId]),
    rules.map((item) => [item.movement.id, item.score, "legacy-rule"]),
  );
  assert.equal(ranked[0].metadata?.fallbackReason, reason);
  assert.deepEqual(reported, [reason]);
  return parts;
}

test("a failed request falls back and keeps its worst-case reservation", async () => {
  const { ledger } = await assertFallsBack({
    client: new FakeClient(() => { throw new Error("timeout"); }),
  }, "MODEL_ERROR");
  assert.ok(await ledger.spentUsd() > 0.016);
});

test("a rejected request falls back and releases its reservation", async () => {
  const { ledger } = await assertFallsBack({
    client: new FakeClient(() => { throw new UnbilledRequestError("invalid key"); }),
  }, "MODEL_ERROR");
  assert.equal(await ledger.spentUsd(), 0);
});

test("early stops and unusable answers fall back and are not cached", async () => {
  const stopped = await assertFallsBack({
    client: new FakeClient(pickNoteworthy, "max_tokens"),
  }, "INCOMPLETE_RESPONSE");
  assert.equal(stopped.cache.values.size, 0);
  const invalid = await assertFallsBack({ client: new FakeClient(() => "not json") }, "INVALID_RESPONSE");
  assert.equal(invalid.cache.values.size, 0);
});

test("budget limits stop the call before it is sent", async () => {
  const perRun = new FakeClient(pickNoteworthy);
  await assertFallsBack({ client: perRun, config: { ...config, runBudgetUsd: 0.001 } }, "RUN_BUDGET");
  const monthly = new FakeClient(pickNoteworthy);
  await assertFallsBack({ client: monthly, config: { ...config, monthlyBudgetUsd: 0.001 } }, "MONTHLY_BUDGET");
  assert.equal(perRun.requests.length + monthly.requests.length, 0);
});

test("a storage failure falls back instead of breaking the page", async () => {
  const cache = new MemoryCache();
  cache.get = async () => { throw new Error("disk"); };
  await assertFallsBack({ cache }, "INTERNAL_ERROR");
});

test("the model may find nothing noteworthy", async () => {
  const client = new FakeClient(() => ({ picks: [] }));
  const { ranker } = setup({ client });
  const [item] = await ranker.rank([domestic], context);
  assert.equal(item.tier, "ROUTINE");
  assert.equal(item.rankerId, "ai");
  assert.equal(client.requests.length, 1);
});

test("an empty window makes no request", async () => {
  const { ranker, client } = setup();
  assert.deepEqual(await ranker.rank([], context), []);
  assert.equal(client.requests.length, 0);
});
