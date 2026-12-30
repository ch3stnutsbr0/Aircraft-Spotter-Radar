import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { makeFlightAwareFlight } from "../../../../../../packages/aviation-data/src/__tests__/fixtures.ts";
import { openHistoryDatabase } from "../database.ts";
import { HistoryStore } from "../history-store.ts";
import { createRecordedFlightAwareProvider } from "../recorded-pull.ts";

const NOW = new Date("2026-08-23T13:00:00Z");
const QUERY = {
  start: new Date("2026-08-23T14:00:00Z"),
  end: new Date("2026-08-23T17:00:00Z"),
  maxPages: 2,
};

function setup(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "flight-history-"));
  const path = join(directory, "history.db");
  const previous = process.env.FLIGHT_HISTORY_DB;
  process.env.FLIGHT_HISTORY_DB = path;
  context.after(() => {
    if (previous === undefined) delete process.env.FLIGHT_HISTORY_DB;
    else process.env.FLIGHT_HISTORY_DB = previous;
    rmSync(directory, { recursive: true });
  });
  const request = context.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const board = new URL(String(input)).pathname.split("/").at(-1)!;
    return Response.json({
      num_pages: 1, links: null, [board]: [makeFlightAwareFlight({ fa_flight_id: board })],
    });
  });
  const provider = createRecordedFlightAwareProvider({ apiKey: "test-key", now: () => NOW });
  return { path, request, provider };
}

test("a live pull is saved, and importing its saved run adds nothing", async (context) => {
  const { path, provider } = setup(context);
  const result = await provider.getAirportMovementsWithDiagnostics("KATL", QUERY);
  assert.equal(result.movements.length, 2);

  const store = new HistoryStore(openHistoryDatabase(path));
  assert.equal(store.coverage("KATL").rawFlights, 2);
  assert.equal(store.coverage("KATL").movements, 0);
  assert.equal(store.monthlySpendUsd(NOW), 0.01);
  assert.equal(store.importPull({
    airport: "KATL",
    board: "SCHEDULED",
    sourceRunId: "same-pull",
    windowStart: QUERY.start,
    windowEnd: QUERY.end,
    receivedAt: NOW,
    pages: 2,
    truncated: false,
    movements: result.movements,
  }, NOW), null);
  assert.equal(store.monthlySpendUsd(NOW), 0.01);
});

test("nothing is requested when the history cannot record it", async (context) => {
  const { path, request, provider } = setup(context);
  await assert.rejects(
    provider.getAirportMovementsWithDiagnostics("KJFK", QUERY), /time zone/,
  );
  writeFileSync(path, "this is not a database, so opening it has to fail".repeat(20));
  await assert.rejects(
    provider.getAirportMovementsWithDiagnostics("KATL", QUERY), /Could not open the flight history/,
  );
  assert.equal(request.mock.callCount(), 0);
});
