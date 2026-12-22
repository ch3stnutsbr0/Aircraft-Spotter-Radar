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
export const DEFAULT_HISTORY_DATABASE = resolve(
  DEFAULT_AUDIT_ROOT,
  "../../flight-history.db",
);

export function openHistoryDatabase(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const client = new Database(path);
  client.pragma("foreign_keys = ON");
  // Overwrite deleted records, so expired flight data does not linger in the file.
  client.pragma("secure_delete = ON");
  const db = drizzle({ client, schema });
  migrate(db, { migrationsFolder: MIGRATIONS });
  return db;
}

export type HistoryDatabase = ReturnType<typeof openHistoryDatabase>;
