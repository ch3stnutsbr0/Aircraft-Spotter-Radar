import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

export interface SpendLedger {
  /** Records the worst-case cost if it fits the limit. Returns null if it does not. */
  reserve(request: { maximumUsd: number; limitUsd: number; at: Date }): Promise<string | null>;
  /** Replaces a reservation with the actual cost. */
  settle(entry: { id: string; actualUsd: number; at: Date }): Promise<void>;
  spentUsd(at: Date): Promise<number>;
}

export interface ResponseCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

/**
 * Append-only monthly spend file. A call that never settles (crash, timeout)
 * keeps its worst-case reservation, so the total can only overstate spending.
 */
export class FileSpendLedger implements SpendLedger {
  private readonly directory: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(directory: string) {
    this.directory = directory;
  }

  private file(at: Date): string {
    return join(this.directory, `spend-${at.toISOString().slice(0, 7)}.jsonl`);
  }

  private async append(at: Date, entry: { id: string; usd: number }): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await appendFile(this.file(at), `${JSON.stringify({ ...entry, at: at.toISOString() })}\n`);
  }

  async spentUsd(at: Date): Promise<number> {
    const contents = await readIfPresent(this.file(at));
    const latest = new Map<string, number>();
    for (const line of contents?.split("\n") ?? []) {
      if (!line) continue;
      const entry = JSON.parse(line) as { id: string; usd: number };
      latest.set(entry.id, entry.usd);
    }
    return [...latest.values()].reduce((total, usd) => total + usd, 0);
  }

  reserve({ maximumUsd, limitUsd, at }: {
    maximumUsd: number;
    limitUsd: number;
    at: Date;
  }): Promise<string | null> {
    const attempt = this.queue.then(async () => {
      if (await this.spentUsd(at) + maximumUsd > limitUsd) return null;
      const id = randomUUID();
      await this.append(at, { id, usd: maximumUsd });
      return id;
    });
    this.queue = attempt.catch(() => undefined);
    return attempt;
  }

  async settle({ id, actualUsd, at }: {
    id: string;
    actualUsd: number;
    at: Date;
  }): Promise<void> {
    await this.append(at, { id, usd: actualUsd });
  }
}

export class FileResponseCache implements ResponseCache {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  get(key: string): Promise<string | null> {
    return readIfPresent(join(this.directory, `${key}.json`));
  }

  async set(key: string, value: string): Promise<void> {
    const path = join(this.directory, `${key}.json`);
    const temporary = `${path}.${randomUUID()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporary, value);
    await rename(temporary, path);
  }
}
