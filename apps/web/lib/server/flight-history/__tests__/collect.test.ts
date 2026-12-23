import assert from "node:assert/strict";
import test from "node:test";
import {
  FlightAwareAviationDataProvider,
  FlightAwareClient,
} from "../../../../../../packages/aviation-data/src/index.ts";
import { makeFlightAwareFlight } from "../../../../../../packages/aviation-data/src/__tests__/fixtures.ts";
import { collect, planCollection } from "../collect.ts";
import { openHistoryDatabase } from "../database.ts";
import { HistoryStore } from "../history-store.ts";

const NOW = new Date("2026-12-22T21:20:00Z");

function setup(respond?: (url: URL) => Response) {
  const store = new HistoryStore(openHistoryDatabase(":memory:"));
  const urls: URL[] = [];
  const provider = new FlightAwareAviationDataProvider({
    now: () => NOW,
    client: new FlightAwareClient({
      apiKey: "test-key",
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        urls.push(url);
        if (respond) return respond(url);
        const board = url.pathname.split("/").at(-1)!;
        return Response.json({
          num_pages: 1,
          links: null,
          [board]: [makeFlightAwareFlight({
            fa_flight_id: `${board}-${url.searchParams.get("start")}`,
            actual_off: "2026-12-22T20:10:00Z",
            actual_on: board === "arrivals" ? "2026-12-22T20:30:00Z" : null,
          })],
        });
      },
    }),
  });
  const run = (plan: ReturnType<typeof planCollection>) =>
    collect(store, provider, { airport: "KATL", plan, now: () => NOW, pauseMs: 0 });
  return { store, urls, run };
}

test("collects the last full hour of completed flights, once", async () => {
  const { store, urls, run } = setup();
  const plan = planCollection(store, { airport: "KATL", hours: 1, now: NOW });
  assert.equal(plan.maximumUsd, 0.08);
  assert.equal(urls.length, 0);
  await run(plan);

  assert.deepEqual(urls.map((url) => url.pathname), [
    "/aeroapi/airports/KATL/flights/arrivals",
    "/aeroapi/airports/KATL/flights/departures",
  ]);
  assert.equal(urls[0].searchParams.get("start"), "2026-12-22T20:00:00Z");
  assert.equal(urls[0].searchParams.get("end"), "2026-12-22T21:00:00Z");
  const coverage = store.coverage("KATL");
  assert.equal(coverage.hours, 1);
  assert.equal(coverage.movements, 2);
  assert.equal(store.monthlySpendUsd(NOW), 0.01);

  const again = planCollection(store, { airport: "KATL", hours: 1, now: NOW });
  assert.deepEqual([again.hours.length, again.alreadySaved], [0, 1]);
});

test("a failed request keeps its full reservation and is not coverage", async () => {
  const { store, run } = setup(() => new Response("{}", { status: 500 }));
  const plan = planCollection(store, { airport: "KATL", hours: 2, now: NOW });
  await assert.rejects(run(plan), /HTTP 500/);
  assert.equal(store.monthlySpendUsd(NOW), 0.08);
  assert.equal(store.coverage("KATL").hours, 0);
  assert.equal(planCollection(store, { airport: "KATL", hours: 2, now: NOW }).hours.length, 2);
});

test("stops before the free monthly allowance could be passed", async () => {
  const { store, urls, run } = setup();
  store.reservePull({
    airport: "KATL", board: "COMPLETED", windowStart: NOW, windowEnd: NOW,
  }, 985, NOW, true);
  await assert.rejects(
    run(planCollection(store, { airport: "KATL", hours: 1, now: NOW })),
    /free \$5/,
  );
  assert.equal(urls.length, 0);
});

test("refuses hours that are not over, too old or not on the hour", () => {
  const { store } = setup();
  const plan = (start: string) => () =>
    planCollection(store, { airport: "KATL", hours: 1, now: NOW, start: new Date(start) });
  assert.throws(plan("2026-12-22T21:00:00Z"), /past hours/);
  assert.throws(plan("2026-12-01T21:00:00Z"), /10 days/);
  assert.throws(plan("2026-12-22T19:30:00Z"), /start of an hour/);
  assert.throws(plan("nonsense"), /start of an hour/);
});
