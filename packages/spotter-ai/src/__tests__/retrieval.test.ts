import assert from "node:assert/strict";
import test from "node:test";
import type { AircraftMovement } from "../../../domain/src/index.ts";
import { loadKnowledgeBase } from "../knowledge-base.ts";
import { buildRankingRequest } from "../ranking-request.ts";
import { MovementRetriever } from "../retrieval.ts";
import { domestic, movement, sas, teamUsa } from "./fixtures.ts";

const retriever = new MovementRetriever(loadKnowledgeBase());
const supportsOf = (item: AircraftMovement) =>
  retriever.retrieve(item).evidence.flatMap((evidence) => evidence.supports).sort();

test("a special livery is retrieved by registration", () => {
  assert.deepEqual(supportsOf(teamUsa), ["SPECIAL_LIVERY", "WIDEBODY"]);
});

test("the SAS A350 has no rarity evidence", () => {
  assert.deepEqual(supportsOf(sas), ["FOREIGN_CARRIER", "WIDEBODY"]);
});

test("routine domestic traffic has no evidence", () => {
  assert.deepEqual(retriever.retrieve(domestic).evidence, []);
});

test("an unusual type on a known route is flagged", () => {
  const lufthansa747 = movement({
    operatorIcao: "DLH", registration: "D-ABYA", aircraftType: "B748", originAirport: "EDDF",
  });
  assert.deepEqual(supportsOf(lufthansa747), [
    "FOREIGN_CARRIER", "FOUR_ENGINE_HEAVY", "UNLISTED_TYPE", "UNUSUAL_TYPE_FOR_ROUTE", "WIDEBODY",
  ]);
});

test("unlisted operators are flagged, but business jets are not", () => {
  const cargo = movement({
    operatorIcao: "CLX", registration: "LX-VCA", aircraftType: "B748", originAirport: "ELLX",
  });
  assert.ok(supportsOf(cargo).includes("UNLISTED_OPERATOR"));
  for (const aircraftType of ["CL35", "E35L", "GLF6", "C56X"]) {
    const jet = movement({ operatorIcao: "EJA", registration: "N729QS", aircraftType, originAirport: "KGPT" });
    assert.deepEqual(supportsOf(jet), []);
  }
});

test("missing fields produce no claims", () => {
  const unknown = movement({
    operatorIcao: null, registration: null, aircraftType: null, originAirport: null,
  });
  assert.deepEqual(retriever.retrieve(unknown).evidence, []);
});

test("unverified v0.1 registration fixtures are never applied to real flights", () => {
  const fields = { operatorIcao: "DAL", registration: "N509DN", aircraftType: "A359", originAirport: "KLAX" };
  assert.deepEqual(supportsOf(movement(fields)), ["WIDEBODY"]);
  assert.ok(supportsOf(movement({ ...fields, provider: "mock" })).includes("ONE_OFF_LIVERY"));
});

test("the request does not depend on provider order", () => {
  const first = buildRankingRequest([teamUsa, sas, domestic], retriever);
  const second = buildRankingRequest([domestic, teamUsa, sas], retriever);
  assert.equal(first.user, second.user);
  assert.match(first.user, /has 3 movements/);
});

test("the owner's rules set a minimum tier", () => {
  const tierOf = (fields: Partial<AircraftMovement>) =>
    retriever.retrieve(movement(fields)).minimumTier?.tier ?? null;
  const thankYou = { operatorIcao: "DAL", registration: "N391DN", aircraftType: "A321", originAirport: "KSLC" };
  assert.equal(tierOf(thankYou), "SPOTLIGHT");
  assert.equal(tierOf(teamUsa), "SPOTLIGHT");
  assert.equal(tierOf({ ...thankYou, registration: "N810NW", aircraftType: "A333", originAirport: "KSEA" }), "INTERESTING");
  assert.equal(tierOf({ operatorIcao: "SWA", registration: "N945WN", aircraftType: "B737", originAirport: "KMDW" }), null);
  assert.equal(tierOf(sas), "SPOTLIGHT");
  const westJet = { operatorIcao: "WJA", registration: "C-GGWJ", aircraftType: "B737", originAirport: "CYYC" };
  assert.equal(tierOf(westJet), "INTERESTING");
  const dornier = { operatorIcao: "LYM", registration: null, aircraftType: "J328", originAirport: "KGLH" };
  assert.equal(tierOf(dornier), "SPOTLIGHT");
  assert.equal(tierOf({ ...dornier, operatorIcao: "SKW", aircraftType: "CRJ2" }), null);
  const unlistedForeign = { operatorIcao: "ANA", registration: "JA795A", aircraftType: "B77W", originAirport: "RJTT" };
  assert.equal(tierOf(unlistedForeign), "SPOTLIGHT");
  assert.equal(tierOf({ ...unlistedForeign, operatorIcao: "GTI", registration: "N408MC", aircraftType: "B763" }), "INTERESTING");
  assert.equal(tierOf(domestic), null);
});

test("movements without evidence are still sent for the model to judge", () => {
  const request = buildRankingRequest([domestic], retriever);
  assert.equal(request.candidates.size, 1);
  assert.match(request.user, /N340DN.*"evidenceIds":\[\]/);
});

test("catalog names without an ICAO alias still compare as ICAO codes", () => {
  const speedbird = movement({
    operatorIcao: "BAW", registration: "G-YMMR", aircraftType: "B777-200ER", originAirport: "EGLL",
  });
  const supports = supportsOf(speedbird);
  assert.ok(!supports.includes("UNLISTED_TYPE"));
  assert.ok(!supports.includes("UNUSUAL_TYPE_FOR_ROUTE"));
});
