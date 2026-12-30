import assert from "node:assert/strict";
import test from "node:test";
import type { AircraftMovement } from "../../../../../../packages/domain/src/index.ts";
import { openHistoryDatabase } from "../database.ts";
import { HistoryStore, type PullWindow } from "../history-store.ts";
import { flights } from "../schema.ts";

const RECEIVED = new Date("2026-12-22T21:30:00Z");
const DAY_MS = 86_400_000;
const WINDOW: PullWindow = {
  airport: "KATL",
  board: "COMPLETED",
  windowStart: new Date("2026-12-22T20:00:00Z"),
  windowEnd: new Date("2026-12-22T21:00:00Z"),
};

function movement(overrides: Partial<AircraftMovement> = {}): AircraftMovement {
  return {
    id: "flightaware:DAL835:ARRIVAL",
    provider: "flightaware",
    providerFlightId: "DAL835",
    ident: "DAL835",
    operatorIcao: "DAL",
    registration: "N391DN",
    aircraftType: "A321",
    originAirport: "KSLC",
    destinationAirport: "KATL",
    movementType: "ARRIVAL",
    scheduledDepartureTime: new Date("2026-12-22T16:00:00Z"),
    scheduledArrivalTime: new Date("2026-12-22T20:26:00Z"),
    estimatedDepartureTime: null,
    estimatedArrivalTime: null,
    actualDepartureTime: new Date("2026-12-22T16:05:00Z"),
    actualArrivalTime: new Date("2026-12-22T20:19:00Z"),
    status: "ARRIVED",
    cancelled: false,
    diverted: false,
    providerStatus: "Arrived",
    observedAt: RECEIVED,
    lastUpdatedAt: null,
    ...overrides,
  };
}

function setup() {
  const db = openHistoryDatabase(":memory:");
  const store = new HistoryStore(db);
  let run = 0;
  const add = (
    movements: AircraftMovement[],
    receivedAt = new Date(RECEIVED.getTime() + run * 1_000),
    sourceRunId = `run-${run}`,
  ) => {
    run += 1;
    return store.importPull({
      ...WINDOW, movements, receivedAt, sourceRunId, pages: 2, truncated: false,
    }, receivedAt);
  };
  return { db, store, add };
}

const seen = (store: HistoryStore) => store.sightings("KATL", { registration: "N391DN" });

test("a scheduled flight is stored but only counted once it is confirmed", () => {
  const { db, store, add } = setup();
  const planned = movement({
    actualDepartureTime: null, actualArrivalTime: null, status: "SCHEDULED",
  });
  assert.deepEqual(add([planned], new Date("2026-12-22T02:40:00Z")), { flights: 1, counted: 0 });
  assert.equal(seen(store).daysSeen, 0);

  assert.deepEqual(add([movement()]), { flights: 1, counted: 1 });
  assert.deepEqual(add([movement()]), { flights: 1, counted: 0 });
  assert.deepEqual(seen(store), {
    daysSeen: 1, arrivals: 1, departures: 0, firstSeen: "2026-12-22", lastSeen: "2026-12-22",
  });

  const row = db.select().from(flights).get()!;
  assert.equal(row.status, "ARRIVED");
  assert.equal(row.firstReceivedAt.toISOString(), "2026-12-22T02:40:00.000Z");
});

test("an arrival still in the air, cancelled or diverted is not a visit", () => {
  const { store, add } = setup();
  assert.equal(add([
    movement({ id: "a", actualArrivalTime: null, status: "ENROUTE" }),
    movement({ id: "b", cancelled: true }),
    movement({ id: "c", diverted: true }),
  ])?.counted, 0);
  assert.equal(seen(store).daysSeen, 0);
});

test("the swapped aircraft that really flew is the one counted", () => {
  const { store, add } = setup();
  add([movement({ actualArrivalTime: null, status: "SCHEDULED" })], new Date("2026-12-22T02:40:00Z"));
  add([movement({ registration: "N500DN" })]);
  assert.equal(seen(store).arrivals, 0);
  assert.equal(store.sightings("KATL", { registration: "N500DN" }).arrivals, 1);
});

test("days follow the airport's clock, and repeat visits add up", () => {
  const { store, add } = setup();
  add([
    movement({ id: "1", actualArrivalTime: new Date("2026-12-22T04:30:00Z") }),
    movement({ id: "2", actualArrivalTime: new Date("2026-12-22T20:19:00Z") }),
    movement({
      id: "3", movementType: "DEPARTURE", actualDepartureTime: new Date("2026-12-22T21:10:00Z"),
    }),
  ]);
  assert.deepEqual(seen(store), {
    daysSeen: 2, arrivals: 2, departures: 1, firstSeen: "2026-12-21", lastSeen: "2026-12-22",
  });
  assert.equal(
    store.sightings("KATL", { aircraftType: "A321" }, "2026-12-22").daysSeen, 1,
  );
});

test("flights without a registration still count towards their type", () => {
  const { store, add } = setup();
  add([
    movement({ id: "1", registration: null }),
    movement({ id: "2", registration: null }),
  ]);
  assert.equal(store.sightings("KATL", { aircraftType: "A321" }).arrivals, 2);
});

test("raw records are deleted at 30 days and the counts stay", () => {
  const { store, add } = setup();
  add([movement()]);
  assert.equal(store.purgeExpiredFlights(new Date(RECEIVED.getTime() + 30 * DAY_MS - 1)), 0);
  assert.equal(store.purgeExpiredFlights(new Date(RECEIVED.getTime() + 30 * DAY_MS)), 1);
  assert.equal(store.coverage("KATL").rawFlights, 0);
  assert.equal(seen(store).arrivals, 1);
});

test("a later pull does not extend how long a raw record is kept", () => {
  const { store, add } = setup();
  add([movement()]);
  add([movement()], new Date(RECEIVED.getTime() + 5 * DAY_MS));
  assert.equal(store.purgeExpiredFlights(new Date(RECEIVED.getTime() + 30 * DAY_MS)), 1);
});

test("an older run imported late does not replace newer details", () => {
  const { db, add } = setup();
  add([movement()]);
  add([movement({ status: "SCHEDULED", actualArrivalTime: null })], new Date("2026-12-22T02:40:00Z"));
  assert.equal(db.select().from(flights).get()!.status, "ARRIVED");
});

test("a run is imported once, and old or sample runs are refused", () => {
  const { store, add } = setup();
  assert.ok(add([movement()], RECEIVED, "same"));
  assert.equal(add([movement()], RECEIVED, "same"), null);
  assert.throws(() => store.importPull({
    ...WINDOW, movements: [movement()], receivedAt: RECEIVED, sourceRunId: "old", pages: 1, truncated: false,
  }, new Date(RECEIVED.getTime() + 19 * DAY_MS)), /18 days/);
  assert.throws(() => add([movement({ provider: "mock" })]), /real FlightAware/);
});
