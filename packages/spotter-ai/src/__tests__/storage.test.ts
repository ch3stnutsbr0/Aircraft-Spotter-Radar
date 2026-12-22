import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FileResponseCache, FileSpendLedger } from "../storage.ts";

async function withDirectory(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "spotter-ai-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true });
  }
}

const december = new Date("2026-12-22T12:00:00Z");
const january = new Date("2027-01-01T00:00:00Z");

test("actual cost replaces the reservation and survives a restart", () => withDirectory(async (directory) => {
  const ledger = new FileSpendLedger(directory);
  const id = await ledger.reserve({ maximumUsd: 5, limitUsd: 20, at: december });
  assert.ok(id);
  assert.equal(await ledger.spentUsd(december), 5);
  await ledger.settle({ id, actualUsd: 1, at: december });
  assert.equal(await new FileSpendLedger(directory).spentUsd(december), 1);
}));

test("concurrent reservations cannot pass the limit, and each month starts at zero", () => withDirectory(async (directory) => {
  const ledger = new FileSpendLedger(directory);
  const results = await Promise.all([1, 2, 3].map(() =>
    ledger.reserve({ maximumUsd: 8, limitUsd: 20, at: december })
  ));
  assert.equal(results.filter((id) => id !== null).length, 2);
  assert.ok(await ledger.reserve({ maximumUsd: 8, limitUsd: 20, at: january }));
}));

test("cached responses round-trip and unknown keys are absent", () => withDirectory(async (directory) => {
  const cache = new FileResponseCache(directory);
  assert.equal(await cache.get("key"), null);
  await cache.set("key", "value");
  assert.equal(await cache.get("key"), "value");
}));
