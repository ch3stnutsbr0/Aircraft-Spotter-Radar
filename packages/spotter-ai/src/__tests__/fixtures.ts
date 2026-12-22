import type { AircraftMovement } from "../../../domain/src/index.ts";
import { makeRealMovement } from "../../../spotter-interest-integration/src/__tests__/fixtures.ts";
import type { AIRankerConfig, RankerModelClient, RankerModelRequest } from "../types.ts";
import type { ResponseCache, SpendLedger } from "../storage.ts";

export const config: AIRankerConfig = {
  modelId: "claude-haiku-5-5",
  effort: "medium",
  maxOutputTokens: 16_000,
  timeoutMs: 1_000,
  runBudgetUsd: 0.05,
  monthlyBudgetUsd: 20,
};

export const context = {
  airport: "KATL",
  windowStart: new Date("2026-12-22T15:00:00Z"),
  windowEnd: new Date("2026-12-22T16:00:00Z"),
};

export function movement(overrides: Partial<AircraftMovement>): AircraftMovement {
  return { ...makeRealMovement(), destinationAirport: "KATL", ...overrides };
}

export const teamUsa = movement({
  id: "a", ident: "DAL27", operatorIcao: "DAL", registration: "N521DN", aircraftType: "A359", originAirport: "RKSI",
});
export const sas = movement({
  id: "b", ident: "SAS929", operatorIcao: "SAS", registration: "SE-RSA", aircraftType: "A359", originAirport: "EKCH",
});
export const domestic = movement({
  id: "c", ident: "DAL1341", operatorIcao: "DAL", registration: "N340DN", aircraftType: "A321", originAirport: "KFLL",
});

export class FakeClient implements RankerModelClient {
  readonly maxAttempts = 2;
  readonly requests: RankerModelRequest[] = [];
  private readonly respond: (request: RankerModelRequest) => unknown;
  private readonly stopReason: string;

  constructor(respond: (request: RankerModelRequest) => unknown, stopReason = "end_turn") {
    this.respond = respond;
    this.stopReason = stopReason;
  }

  async complete(request: RankerModelRequest) {
    this.requests.push(request);
    const value = this.respond(request);
    return {
      text: typeof value === "string" ? value : JSON.stringify(value),
      complete: this.stopReason === "end_turn",
      stopReason: this.stopReason,
      inputTokens: 1_000,
      outputTokens: 1_000,
    };
  }
}

export class MemoryLedger implements SpendLedger {
  readonly entries = new Map<string, number>();

  async spentUsd() {
    return [...this.entries.values()].reduce((total, usd) => total + usd, 0);
  }

  async reserve({ maximumUsd, limitUsd }: { maximumUsd: number; limitUsd: number }) {
    if (await this.spentUsd() + maximumUsd > limitUsd) return null;
    const id = String(this.entries.size);
    this.entries.set(id, maximumUsd);
    return id;
  }

  async settle({ id, actualUsd }: { id: string; actualUsd: number }) {
    this.entries.set(id, actualUsd);
  }
}

export class MemoryCache implements ResponseCache {
  readonly values = new Map<string, string>();
  async get(key: string) { return this.values.get(key) ?? null; }
  async set(key: string, value: string) { this.values.set(key, value); }
}
