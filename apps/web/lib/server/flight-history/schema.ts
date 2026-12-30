import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/** One saved FlightAware pull. Our own record of what was watched, kept forever. */
export const collections = sqliteTable("collections", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  airport: text("airport").notNull(),
  /** SCHEDULED: planned flights. COMPLETED: flights that landed or took off. */
  board: text("board", { enum: ["SCHEDULED", "COMPLETED"] }).notNull(),
  /** RESERVED until the response is saved. A failed pull stays RESERVED. */
  status: text("status", { enum: ["RESERVED", "SAVED"] }).notNull(),
  /** Set when the pull was imported from a saved probe run. */
  sourceRunId: text("source_run_id").unique(),
  windowStart: integer("window_start", { mode: "timestamp_ms" }).notNull(),
  windowEnd: integer("window_end", { mode: "timestamp_ms" }).notNull(),
  receivedAt: integer("received_at", { mode: "timestamp_ms" }).notNull(),
  /** Billed result pages. While RESERVED, the most the pull could use. */
  pages: integer("pages").notNull(),
  flights: integer("flights").notNull(),
  /** True when the page limit cut the results short. */
  truncated: integer("truncated", { mode: "boolean" }).notNull(),
});

/** Flight records from FlightAware. Deleted 30 days after they are first received. */
export const flights = sqliteTable("flights", {
  movementId: text("movement_id").primaryKey(),
  collectionId: integer("collection_id").notNull().references(() => collections.id),
  airport: text("airport").notNull(),
  movementType: text("movement_type", { enum: ["ARRIVAL", "DEPARTURE"] }).notNull(),
  ident: text("ident").notNull(),
  operatorIcao: text("operator_icao"),
  registration: text("registration"),
  aircraftType: text("aircraft_type"),
  originAirport: text("origin_airport"),
  destinationAirport: text("destination_airport"),
  scheduledDepartureTime: integer("scheduled_departure_time", { mode: "timestamp_ms" }),
  scheduledArrivalTime: integer("scheduled_arrival_time", { mode: "timestamp_ms" }),
  estimatedDepartureTime: integer("estimated_departure_time", { mode: "timestamp_ms" }),
  estimatedArrivalTime: integer("estimated_arrival_time", { mode: "timestamp_ms" }),
  actualDepartureTime: integer("actual_departure_time", { mode: "timestamp_ms" }),
  actualArrivalTime: integer("actual_arrival_time", { mode: "timestamp_ms" }),
  status: text("status").notNull(),
  cancelled: integer("cancelled", { mode: "boolean" }).notNull(),
  diverted: integer("diverted", { mode: "boolean" }).notNull(),
  firstReceivedAt: integer("first_received_at", { mode: "timestamp_ms" }).notNull(),
  lastReceivedAt: integer("last_received_at", { mode: "timestamp_ms" }).notNull(),
  /** True once this flight has been added to daily_sightings. */
  counted: integer("counted", { mode: "boolean" }).notNull(),
}, (table) => [
  index("flights_first_received_at_idx").on(table.firstReceivedAt),
]);

/**
 * Our own daily counts of confirmed movements, kept forever. No flight numbers,
 * routes or times. An empty string means FlightAware did not give the value.
 */
export const dailySightings = sqliteTable("daily_sightings", {
  airport: text("airport").notNull(),
  /** Calendar date at the airport, YYYY-MM-DD. */
  localDate: text("local_date").notNull(),
  registration: text("registration").notNull(),
  aircraftType: text("aircraft_type").notNull(),
  operatorIcao: text("operator_icao").notNull(),
  arrivals: integer("arrivals").notNull(),
  departures: integer("departures").notNull(),
}, (table) => [
  primaryKey({
    columns: [
      table.airport,
      table.localDate,
      table.registration,
      table.aircraftType,
      table.operatorIcao,
    ],
  }),
  index("daily_sightings_registration_idx").on(table.airport, table.registration),
  index("daily_sightings_aircraft_type_idx").on(table.airport, table.aircraftType),
]);
