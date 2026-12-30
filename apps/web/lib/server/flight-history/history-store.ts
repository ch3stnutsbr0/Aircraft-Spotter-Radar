import { and, count, eq, gte, lt, lte, max, min, sql, sum } from "drizzle-orm";
import type { AircraftMovement } from "../../../../../packages/domain/src/index.ts";
import { formatAirportLocalTime } from "../../../../../packages/spotter-interest-integration/src/index.ts";
import type { HistoryDatabase } from "./database.ts";
import { collections, dailySightings, flights } from "./schema.ts";

const DAY_MS = 24 * 60 * 60 * 1_000;

/** AeroAPI personal license: raw data may be stored for at most 30 days. */
export const RAW_RETENTION_DAYS = 30;

/**
 * A flight can be received from 2 days before it operates until 10 days after.
 * Refusing older pulls means a flight whose record has expired can never be
 * received again and counted twice.
 */
export const MAX_IMPORT_AGE_DAYS = RAW_RETENTION_DAYS - 12;

export const USD_PER_PAGE = 0.005;
export const MONTHLY_ALLOWANCE_USD = 5;

export interface PullWindow {
  airport: string;
  board: "SCHEDULED" | "COMPLETED";
  windowStart: Date;
  windowEnd: Date;
}

export interface SaveSummary {
  flights: number;
  /** Flights newly confirmed and added to the permanent counts. */
  counted: number;
}

function daysBefore(date: Date, days: number): Date {
  return new Date(date.getTime() - days * DAY_MS);
}

/**
 * When the aircraft was really at the airport, or null if that is not confirmed.
 * A scheduled time is never enough: flights get cancelled and aircraft swapped.
 */
export function confirmedAt(movement: AircraftMovement): Date | null {
  if (movement.cancelled) return null;
  if (movement.movementType === "DEPARTURE") return movement.actualDepartureTime;
  return movement.diverted ? null : movement.actualArrivalTime;
}

function airportDate(time: Date, airport: string): string {
  const local = formatAirportLocalTime(time, airport);
  if (!local) throw new Error(`No time zone is configured for airport ${airport}.`);
  return local.slice(0, 10);
}

/** Daily counts need the airport's own calendar date. */
export function assertSupportedAirport(airport: string): void {
  airportDate(new Date(), airport);
}

export class HistoryStore {
  private readonly db: HistoryDatabase;

  constructor(db: HistoryDatabase) {
    this.db = db;
  }

  /** Deletes raw flight records that have reached the license limit. */
  purgeExpiredFlights(now: Date): number {
    return this.db.delete(flights)
      .where(lte(flights.firstReceivedAt, daysBefore(now, RAW_RETENTION_DAYS)))
      .run().changes;
  }

  /** Estimated FlightAware spending recorded here in the UTC month of `at`. */
  monthlySpendUsd(at: Date): number {
    const start = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
    const end = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
    const row = this.db.select({ pages: sum(collections.pages).mapWith(Number) })
      .from(collections)
      .where(and(gte(collections.receivedAt, start), lt(collections.receivedAt, end)))
      .get();
    return (row?.pages ?? 0) * USD_PER_PAGE;
  }

  /** Records the most a pull can use before it is made. Returns the pull's ID. */
  reservePull(
    pull: PullWindow,
    maximumPages: number,
    now: Date,
    enforceAllowance: boolean,
  ): number {
    return this.db.transaction((tx) => {
      if (
        enforceAllowance
        && this.monthlySpendUsd(now) + maximumPages * USD_PER_PAGE > MONTHLY_ALLOWANCE_USD
      ) {
        throw new Error(
          `This pull could pass the free $${MONTHLY_ALLOWANCE_USD} of FlightAware use this month, so it was not made.`,
        );
      }
      return tx.insert(collections).values({
        ...pull,
        status: "RESERVED",
        receivedAt: now,
        pages: maximumPages,
        flights: 0,
        truncated: false,
      }).returning({ id: collections.id }).get().id;
    }, { behavior: "immediate" });
  }

  saveReservedPull(
    id: number,
    result: { movements: readonly AircraftMovement[]; receivedAt: Date; pages: number; truncated: boolean },
  ): SaveSummary {
    return this.db.transaction((tx) => {
      const pull = tx.update(collections).set({
        status: "SAVED",
        receivedAt: result.receivedAt,
        pages: result.pages,
        flights: result.movements.length,
        truncated: result.truncated,
      }).where(eq(collections.id, id)).returning().get();
      return this.saveMovements(tx, id, pull.airport, result.movements, result.receivedAt);
    });
  }

  /**
   * Imports a pull saved earlier by the probe. Returns null if it is already
   * here, either from an import or because it was recorded when it was made.
   */
  importPull(
    pull: PullWindow & {
      sourceRunId: string;
      movements: readonly AircraftMovement[];
      receivedAt: Date;
      pages: number;
      truncated: boolean;
    },
    now: Date,
  ): SaveSummary | null {
    if (pull.receivedAt < daysBefore(now, MAX_IMPORT_AGE_DAYS)) {
      throw new Error(
        `This run is more than ${MAX_IMPORT_AGE_DAYS} days old, so it cannot be imported.`,
      );
    }
    const { movements, ...collection } = pull;
    return this.db.transaction((tx) => {
      const recorded = tx.select({ id: collections.id }).from(collections).where(and(
        eq(collections.airport, pull.airport),
        eq(collections.board, pull.board),
        eq(collections.status, "SAVED"),
        eq(collections.receivedAt, pull.receivedAt),
      )).get();
      if (recorded) return null;
      const inserted = tx.insert(collections)
        .values({ ...collection, status: "SAVED", flights: movements.length })
        .returning({ id: collections.id })
        .get();
      return this.saveMovements(tx, inserted.id, pull.airport, movements, pull.receivedAt);
    });
  }

  private saveMovements(
    tx: Pick<HistoryDatabase, "select" | "insert" | "update">,
    collectionId: number,
    airport: string,
    movements: readonly AircraftMovement[],
    receivedAt: Date,
  ): SaveSummary {
    let counted = 0;
    for (const movement of movements) {
      if (movement.provider !== "flightaware") {
        throw new Error("Only real FlightAware flights can be added to the history.");
      }
      const existing = tx.select({
        counted: flights.counted,
        firstReceivedAt: flights.firstReceivedAt,
        lastReceivedAt: flights.lastReceivedAt,
      }).from(flights).where(eq(flights.movementId, movement.id)).get();
      const seenAt = confirmedAt(movement);

      if (seenAt && !existing?.counted) {
        const arrivals = movement.movementType === "ARRIVAL" ? 1 : 0;
        const departures = 1 - arrivals;
        tx.insert(dailySightings).values({
          airport,
          localDate: airportDate(seenAt, airport),
          registration: movement.registration ?? "",
          aircraftType: movement.aircraftType ?? "",
          operatorIcao: movement.operatorIcao ?? "",
          arrivals,
          departures,
        }).onConflictDoUpdate({
          target: [
            dailySightings.airport,
            dailySightings.localDate,
            dailySightings.registration,
            dailySightings.aircraftType,
            dailySightings.operatorIcao,
          ],
          set: {
            arrivals: sql`${dailySightings.arrivals} + ${arrivals}`,
            departures: sql`${dailySightings.departures} + ${departures}`,
          },
        }).run();
        counted += 1;
      }

      // An older saved run must not replace newer details.
      if (existing && existing.lastReceivedAt > receivedAt) {
        if (seenAt && !existing.counted) {
          tx.update(flights).set({ counted: true })
            .where(eq(flights.movementId, movement.id)).run();
        }
        continue;
      }
      const record = {
        collectionId,
        airport,
        movementType: movement.movementType,
        ident: movement.ident,
        operatorIcao: movement.operatorIcao,
        registration: movement.registration,
        aircraftType: movement.aircraftType,
        originAirport: movement.originAirport,
        destinationAirport: movement.destinationAirport,
        scheduledDepartureTime: movement.scheduledDepartureTime,
        scheduledArrivalTime: movement.scheduledArrivalTime,
        estimatedDepartureTime: movement.estimatedDepartureTime,
        estimatedArrivalTime: movement.estimatedArrivalTime,
        actualDepartureTime: movement.actualDepartureTime,
        actualArrivalTime: movement.actualArrivalTime,
        status: movement.status,
        cancelled: movement.cancelled,
        diverted: movement.diverted,
        lastReceivedAt: receivedAt,
        counted: Boolean(existing?.counted || seenAt),
      };
      tx.insert(flights)
        .values({ ...record, movementId: movement.id, firstReceivedAt: receivedAt })
        .onConflictDoUpdate({ target: flights.movementId, set: record })
        .run();
    }
    return { flights: movements.length, counted };
  }

  /** True when this exact window of completed flights is already saved in full. */
  hasCompletedWindow(airport: string, windowStart: Date, windowEnd: Date): boolean {
    return this.db.select({ id: collections.id }).from(collections).where(and(
      eq(collections.airport, airport),
      eq(collections.board, "COMPLETED"),
      eq(collections.status, "SAVED"),
      eq(collections.truncated, false),
      eq(collections.windowStart, windowStart),
      eq(collections.windowEnd, windowEnd),
    )).get() !== undefined;
  }

  /** How much has been watched. Rarity means little without this. */
  coverage(airport: string) {
    const totals = this.db.select({
      movements: sql<number>`coalesce(sum(${dailySightings.arrivals} + ${dailySightings.departures}), 0)`,
      days: sql<number>`count(distinct ${dailySightings.localDate})`,
      firstDate: min(dailySightings.localDate),
      lastDate: max(dailySightings.localDate),
    }).from(dailySightings).where(eq(dailySightings.airport, airport)).get()!;
    const hours = this.db.select({
      complete: sql<number>`count(distinct case when ${collections.truncated} = 0 then ${collections.windowStart} end)`,
    }).from(collections).where(and(
      eq(collections.airport, airport),
      eq(collections.board, "COMPLETED"),
      eq(collections.status, "SAVED"),
    )).get()!;
    const raw = this.db.select({ flights: count(), oldest: min(flights.firstReceivedAt) })
      .from(flights).where(eq(flights.airport, airport)).get()!;
    return {
      ...totals,
      hours: hours.complete,
      rawFlights: raw.flights,
      oldestRawReceivedAt: raw.oldest,
    };
  }

  /** Confirmed sightings of one aircraft or one type, optionally since a date. */
  sightings(
    airport: string,
    by: { registration: string } | { aircraftType: string },
    sinceDate = "0000-00-00",
  ) {
    return this.db.select({
      daysSeen: sql<number>`count(distinct ${dailySightings.localDate})`,
      arrivals: sql<number>`coalesce(sum(${dailySightings.arrivals}), 0)`,
      departures: sql<number>`coalesce(sum(${dailySightings.departures}), 0)`,
      firstSeen: min(dailySightings.localDate),
      lastSeen: max(dailySightings.localDate),
    }).from(dailySightings).where(and(
      eq(dailySightings.airport, airport),
      "registration" in by
        ? eq(dailySightings.registration, by.registration)
        : eq(dailySightings.aircraftType, by.aircraftType),
      gte(dailySightings.localDate, sinceDate),
    )).get()!;
  }
}
