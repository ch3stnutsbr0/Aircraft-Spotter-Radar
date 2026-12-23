import {
  FlightAwareAviationDataProvider,
  FlightAwareClient,
  type FlightAwareAirportMovementQuery,
  type FlightAwareAirportMovementResult,
} from "../../../../../packages/aviation-data/src/index.ts";
import { openHistoryDatabase, resolveHistoryDatabasePath } from "./database.ts";
import { assertSupportedAirport, HistoryStore, type SaveSummary } from "./history-store.ts";

export type FlightAwareSource = Pick<
  FlightAwareAviationDataProvider,
  "getAirportMovementsWithDiagnostics"
>;

/**
 * Pulls flights from FlightAware and saves them to the history. The pull is
 * recorded before the request, so nothing is spent if the database is unusable.
 */
export async function recordedPull(
  store: HistoryStore,
  source: FlightAwareSource,
  airport: string,
  query: FlightAwareAirportMovementQuery & { maxPages: number },
  options: {
    now: () => Date;
    /** Refuse a pull that could pass the free monthly allowance. */
    enforceAllowance: boolean;
    /** Called instead of throwing when paid-for results cannot be saved. */
    onSaveError?: (error: unknown) => void;
  },
): Promise<{ result: FlightAwareAirportMovementResult; saved: SaveSummary | null }> {
  assertSupportedAirport(airport);
  const id = store.reservePull({
    airport,
    board: query.board ?? "SCHEDULED",
    windowStart: query.start,
    windowEnd: query.end,
  }, 2 * query.maxPages, options.now(), options.enforceAllowance);
  const result = await source.getAirportMovementsWithDiagnostics(airport, query);
  try {
    const saved = store.saveReservedPull(id, {
      movements: result.movements,
      receivedAt: result.diagnostics.observedAt,
      pages: result.diagnostics.totalPages,
      truncated: result.diagnostics.resultsTruncated,
    });
    return { result, saved };
  } catch (error) {
    if (!options.onSaveError) throw error;
    options.onSaveError(error);
    return { result, saved: null };
  }
}

/**
 * The FlightAware provider for anything that makes live requests. Use this, not
 * FlightAwareAviationDataProvider, so that every pull reaches the history.
 */
export function createRecordedFlightAwareProvider(options: {
  apiKey: string;
  now?: () => Date;
  onSaved?: (saved: SaveSummary) => void;
}) {
  const now = options.now ?? (() => new Date());
  const source = new FlightAwareAviationDataProvider({
    client: new FlightAwareClient({ apiKey: options.apiKey }),
    now,
  });
  return {
    async getAirportMovementsWithDiagnostics(
      airport: string,
      query: FlightAwareAirportMovementQuery & { maxPages: number },
    ): Promise<FlightAwareAirportMovementResult> {
      const db = openHistoryDatabase(resolveHistoryDatabasePath());
      try {
        const store = new HistoryStore(db);
        store.purgeExpiredFlights(now());
        const { result, saved } = await recordedPull(store, source, airport, query, {
          now,
          enforceAllowance: false,
          onSaveError(error) {
            console.error(
              `These flights were not saved to the flight history: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        });
        if (saved) options.onSaved?.(saved);
        return result;
      } finally {
        db.$client.close();
      }
    },
  };
}
