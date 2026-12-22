import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  FlightAwareAviationDataProvider,
  FlightAwareClient,
} from "../../../packages/aviation-data/src/index.ts";
import { rescoreAudit } from "../../../packages/spotter-interest-integration/src/index.ts";
import {
  collect,
  MAX_PAGES_PER_BOARD,
  planCollection,
} from "../lib/server/flight-history/collect.ts";
import {
  DEFAULT_HISTORY_DATABASE,
  openHistoryDatabase,
} from "../lib/server/flight-history/database.ts";
import {
  HistoryStore,
  MONTHLY_ALLOWANCE_USD,
  RAW_RETENTION_DAYS,
} from "../lib/server/flight-history/history-store.ts";

const USAGE = [
  "Usage: pnpm history <command> [options]",
  "",
  "status                    What the database holds.",
  "import <run-directory>    Add a saved FlightAware run. No network use.",
  "collect                   Show the FlightAware requests for the last full hour.",
  "  --start 2026-12-22T20:00:00Z   Start at this hour instead (up to 10 days ago).",
  "  --hours 3                      Collect this many hours (1-24).",
  "  --confirm                      Make the requests. Without it nothing is sent.",
  "show --registration N391DN       How often this aircraft was seen.",
  "show --type A359                 How often this type was seen.",
  "  --since 2026-12-01             Count from this date.",
  "",
  "--airport KATL            Default: KATL.",
  "",
  `Every command first deletes flight records received ${RAW_RETENTION_DAYS} or more days ago.`,
].join("\n");

async function importRun(store: HistoryStore, directory: string, now: Date): Promise<void> {
  const run = await rescoreAudit(directory, { includeAllFetched: true });
  const manifest = JSON.parse(await readFile(join(run.runDirectory, "run.json"), "utf8")) as {
    observedAt: string;
    resultPages: number;
    arrivalsTruncated: boolean;
    departuresTruncated: boolean;
  };
  const receivedAt = new Date(manifest.observedAt);
  if (Number.isNaN(receivedAt.getTime()) || !Number.isInteger(manifest.resultPages)) {
    throw new Error("run.json has no valid observedAt or resultPages.");
  }
  const saved = store.importPull({
    airport: run.airport,
    board: "SCHEDULED",
    sourceRunId: run.runId,
    windowStart: run.windowStart,
    windowEnd: run.windowEnd,
    receivedAt,
    pages: manifest.resultPages,
    truncated: manifest.arrivalsTruncated || manifest.departuresTruncated,
    movements: run.scoredMovements.map((item) => item.movement),
  }, now);
  console.log(saved
    ? `Imported ${saved.flights} flights from ${run.runId}. ${saved.counted} are confirmed visits.`
    : `${run.runId} is already imported.`);
}

async function runCollect(
  store: HistoryStore,
  options: { airport: string; start?: string; hours: number; confirm: boolean; now: Date },
): Promise<void> {
  const { airport, now } = options;
  const plan = planCollection(store, {
    airport,
    now,
    hours: options.hours,
    start: options.start === undefined ? undefined : new Date(options.start),
  });
  if (plan.alreadySaved) console.log(`Already saved: ${plan.alreadySaved} hour(s), skipped.`);
  if (!plan.hours.length) return;
  for (const { start, end } of plan.hours) {
    for (const board of ["arrivals", "departures"]) {
      console.log(
        `GET /airports/${airport}/flights/${board}?start=${start.toISOString()}&end=${end.toISOString()}&max_pages=${MAX_PAGES_PER_BOARD}`,
      );
    }
  }
  console.log(
    `Most this can cost: $${plan.maximumUsd.toFixed(2)}. Recorded here this month: $${store.monthlySpendUsd(now).toFixed(2)} of $${MONTHLY_ALLOWANCE_USD} free.`,
  );
  if (!options.confirm) {
    console.log("Nothing was sent. Add --confirm to make these requests.");
    return;
  }
  const provider = new FlightAwareAviationDataProvider({
    client: new FlightAwareClient({ apiKey: process.env.FLIGHTAWARE_AEROAPI_KEY ?? "" }),
  });
  console.log(`This takes about ${plan.hours.length * 2 - 1} minute(s), to stay under the rate limit.`);
  await collect(store, provider, { airport, plan, onSaved: console.log });
}

function printStatus(store: HistoryStore, airport: string, now: Date): void {
  const coverage = store.coverage(airport);
  console.log([
    `${airport}: ${coverage.movements} confirmed movements, from ${coverage.hours} fully collected hour(s) on ${coverage.days} day(s)`,
    coverage.firstDate ? `Dates: ${coverage.firstDate} to ${coverage.lastDate}` : "No confirmed visits yet.",
    `Raw flight records: ${coverage.rawFlights}${coverage.oldestRawReceivedAt ? `, oldest received ${coverage.oldestRawReceivedAt.toISOString()}` : ""}`,
    `FlightAware use recorded here this month: $${store.monthlySpendUsd(now).toFixed(2)} of $${MONTHLY_ALLOWANCE_USD} free`,
  ].join("\n"));
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter((argument) => argument !== "--"),
    allowPositionals: true,
    options: {
      airport: { type: "string", default: "KATL" },
      start: { type: "string" },
      hours: { type: "string", default: "1" },
      confirm: { type: "boolean", default: false },
      registration: { type: "string" },
      type: { type: "string" },
      since: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  const [command, directory] = positionals;
  if (values.help || !["status", "import", "collect", "show"].includes(command)) {
    console.log(USAGE);
    if (!values.help) process.exitCode = 1;
    return;
  }

  const airport = values.airport.trim().toUpperCase();
  const now = new Date();
  const path = resolve(process.env.FLIGHT_HISTORY_DB?.trim() || DEFAULT_HISTORY_DATABASE);
  const store = new HistoryStore(openHistoryDatabase(path));
  const purged = store.purgeExpiredFlights(now);
  if (purged) console.log(`Deleted ${purged} flight records past the ${RAW_RETENTION_DAYS}-day limit.`);

  if (command === "status") {
    console.log(`Database: ${path}`);
    printStatus(store, airport, now);
  } else if (command === "import") {
    if (!directory) throw new Error(USAGE);
    await importRun(store, directory, now);
  } else if (command === "collect") {
    await runCollect(store, {
      airport,
      now,
      start: values.start,
      hours: Number(values.hours),
      confirm: values.confirm,
    });
  } else {
    const registration = values.registration?.trim().toUpperCase();
    const aircraftType = values.type?.trim().toUpperCase();
    if (!registration === !aircraftType) {
      throw new Error("show needs either --registration or --type.");
    }
    if (values.since && !/^\d{4}-\d{2}-\d{2}$/.test(values.since)) {
      throw new Error("--since must be a date such as 2026-12-01.");
    }
    const seen = store.sightings(
      airport,
      registration ? { registration } : { aircraftType: aircraftType! },
      values.since,
    );
    console.log(`${registration ?? aircraftType} at ${airport}: seen on ${seen.daysSeen} day(s), ${seen.arrivals} arrival(s), ${seen.departures} departure(s)`);
    if (seen.firstSeen) console.log(`First seen ${seen.firstSeen}, last seen ${seen.lastSeen}`);
    printStatus(store, airport, now);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
