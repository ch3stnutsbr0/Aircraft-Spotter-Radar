import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { DEFAULT_AUDIT_ROOT } from "../../../../../packages/spotter-interest-integration/src/index.ts";
import * as schema from "./schema.ts";

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../drizzle");

/** Beside the saved probe runs, outside the repository. */
const DEFAULT_HISTORY_DATABASE = resolve(
  DEFAULT_AUDIT_ROOT,
  "../../flight-history.db",
);

export function resolveHistoryDatabasePath(): string {
  return resolve(/* turbopackIgnore: true */ process.env.FLIGHT_HISTORY_DB?.trim() || DEFAULT_HISTORY_DATABASE);
}

export function openHistoryDatabase(path: string) {
  try {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const client = new Database(path);
    client.pragma("foreign_keys = ON");
    // Overwrite deleted records, so expired flight data does not linger in the file.
    client.pragma("secure_delete = ON");
    const db = drizzle({ client, schema });
    migrate(db, { migrationsFolder: MIGRATIONS });
    return db;
  } catch (error) {
    throw new Error(`Could not open the flight history database at ${path}.`, { cause: error });
  }
}

export type HistoryDatabase = ReturnType<typeof openHistoryDatabase>;
