import { setTimeout as sleep } from "node:timers/promises";
import type { FlightAwareAviationDataProvider } from "../../../../../packages/aviation-data/src/index.ts";
import { USD_PER_PAGE, type HistoryStore } from "./history-store.ts";

const HOUR_MS = 60 * 60 * 1_000;

/** Enough for 120 landings and 120 takeoffs in an hour. */
export const MAX_PAGES_PER_BOARD = 8;
/** The personal tier allows 10 pages a minute, so each request waits a minute. */
const PAUSE_MS = 60_000;

export interface CollectionPlan {
  hours: { start: Date; end: Date }[];
  alreadySaved: number;
  maximumUsd: number;
}

/** Plans whole clock hours of flights that have already landed or taken off. */
export function planCollection(
  store: HistoryStore,
  options: { airport: string; start?: Date; hours: number; now: Date },
): CollectionPlan {
  const { airport, hours, now } = options;
  if (!Number.isInteger(hours) || hours < 1 || hours > 24) {
    throw new Error("--hours must be a whole number from 1 to 24.");
  }
  const currentHour = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  const start = options.start?.getTime() ?? currentHour - hours * HOUR_MS;
  if (Number.isNaN(start) || start % HOUR_MS !== 0) {
    throw new Error("--start must be the start of an hour, such as 2026-12-22T20:00:00Z.");
  }
  if (start + hours * HOUR_MS > now.getTime()) {
    throw new Error("Only past hours can be collected, because a visit counts once it has happened.");
  }
  if (start < now.getTime() - 10 * 24 * HOUR_MS) {
    throw new Error("FlightAware only returns the last 10 days on this plan.");
  }

  const all = Array.from({ length: hours }, (_, index) => ({
    start: new Date(start + index * HOUR_MS),
    end: new Date(start + (index + 1) * HOUR_MS),
  }));
  const needed = all.filter((hour) =>
    !store.hasCompletedWindow(airport, hour.start, hour.end)
  );
  return {
    hours: needed,
    alreadySaved: all.length - needed.length,
    maximumUsd: needed.length * 2 * MAX_PAGES_PER_BOARD * USD_PER_PAGE,
  };
}

/** Makes the planned FlightAware requests. Each hour is saved before the next. */
export async function collect(
  store: HistoryStore,
  provider: Pick<FlightAwareAviationDataProvider, "getAirportMovementsWithDiagnostics">,
  options: {
    airport: string;
    plan: CollectionPlan;
    now?: () => Date;
    pauseMs?: number;
    onSaved?: (message: string) => void;
  },
): Promise<void> {
  const now = options.now ?? (() => new Date());
  const pauseMs = options.pauseMs ?? PAUSE_MS;
  for (const [index, { start, end }] of options.plan.hours.entries()) {
    if (index > 0) await sleep(pauseMs);
    const id = store.reservePull({
      airport: options.airport,
      board: "COMPLETED",
      windowStart: start,
      windowEnd: end,
    }, 2 * MAX_PAGES_PER_BOARD, now());
    const { movements, diagnostics } = await provider.getAirportMovementsWithDiagnostics(
      options.airport,
      { board: "COMPLETED", start, end, maxPages: MAX_PAGES_PER_BOARD, pauseMs },
    );
    const saved = store.saveReservedPull(id, {
      movements,
      receivedAt: diagnostics.observedAt,
      pages: diagnostics.totalPages,
      truncated: diagnostics.resultsTruncated,
    });
    options.onSaved?.(
      `${start.toISOString()}: ${saved.flights} flights, ${saved.counted} newly counted, $${(diagnostics.totalPages * USD_PER_PAGE).toFixed(3)}${diagnostics.resultsTruncated ? " (cut short by the page limit)" : ""}`,
    );
  }
}
