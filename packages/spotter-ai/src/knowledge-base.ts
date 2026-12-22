import knowledgeData from "../knowledge/atl-knowledge-v1.json" with { type: "json" };
import type { AircraftNotabilityTag } from "../../domain/src/index.ts";

export interface KnowledgeSource {
  id: string;
  name: string;
  url: string | null;
  asOf: string | null;
  notes: string;
}

export interface OperatorRecord {
  icao: string;
  iata: string;
  name: string;
  kind: "PASSENGER" | "CARGO";
  foreign: boolean;
  sourceIds: string[];
}

export interface RouteRecord {
  operatorIcao: string;
  airportIcao: string;
  /** Null when the source confirms the service but gives no frequency. */
  frequency: string | null;
  /** Types the source lists for this route. Empty when it names none. */
  types: string[];
  sourceIds: string[];
}

export interface SpecialLiveryRecord {
  registration: string;
  operatorIcao: string;
  aircraftType: string | null;
  name: string;
  tag: AircraftNotabilityTag;
  sourceIds: string[];
}

export interface OwnerNote {
  id: string;
  operatorIcao: string;
  text: string;
  sourceIds: string[];
}

export interface KnowledgeBaseData {
  schemaVersion: "1";
  version: string;
  airport: string;
  sources: KnowledgeSource[];
  operators: OperatorRecord[];
  regularTypes: { codes: string[]; sourceIds: string[] };
  routes: RouteRecord[];
  specialLiveries: SpecialLiveryRecord[];
  ownerNotes: OwnerNote[];
  /** ICAO to IATA, so mock movements that use IATA codes can be matched. */
  airportIataAliases: Record<string, string>;
}

function indexUnique<T>(
  records: readonly T[],
  key: (record: T) => string,
  label: string,
): Map<string, T> {
  const index = new Map<string, T>();
  for (const record of records) {
    const value = key(record).toUpperCase();
    if (index.has(value)) {
      throw new Error(`Invalid knowledge base: duplicate ${label} '${value}'.`);
    }
    index.set(value, record);
  }
  return index;
}

/** Exact-key lookups over sourced records. Missing records stay missing. */
export class KnowledgeBase {
  readonly data: KnowledgeBaseData;
  private readonly sources: Map<string, KnowledgeSource>;
  private readonly operatorsByIcao: Map<string, OperatorRecord>;
  private readonly operatorsByIata: Map<string, OperatorRecord>;
  private readonly routes: Map<string, RouteRecord>;
  private readonly liveries: Map<string, SpecialLiveryRecord>;
  private readonly regularTypes: Set<string>;
  private readonly airportByIata: Map<string, string>;

  constructor(data: KnowledgeBaseData) {
    if (data.schemaVersion !== "1") {
      throw new Error("Invalid knowledge base: schemaVersion must be '1'.");
    }
    this.data = data;
    this.sources = indexUnique(data.sources, (item) => item.id, "source");
    this.operatorsByIcao = indexUnique(data.operators, (item) => item.icao, "operator");
    this.operatorsByIata = indexUnique(data.operators, (item) => item.iata, "operator IATA code");
    this.routes = indexUnique(
      data.routes,
      (item) => `${item.operatorIcao}:${item.airportIcao}`,
      "route",
    );
    this.liveries = indexUnique(
      data.specialLiveries,
      (item) => item.registration,
      "livery registration",
    );
    this.regularTypes = new Set(data.regularTypes.codes);
    this.airportByIata = new Map(
      Object.entries(data.airportIataAliases).map(([icao, iata]) => [iata, icao]),
    );

    const sourced = [
      ...data.operators,
      ...data.routes,
      ...data.specialLiveries,
      ...data.ownerNotes,
      data.regularTypes,
    ];
    for (const { sourceIds } of sourced) {
      if (sourceIds.length === 0) {
        throw new Error("Invalid knowledge base: every record needs a source.");
      }
      for (const id of sourceIds) this.requireSource(id);
    }
  }

  private requireSource(id: string): KnowledgeSource {
    const source = this.sources.get(id.toUpperCase());
    if (!source) throw new Error(`Invalid knowledge base: unknown source '${id}'.`);
    return source;
  }

  findOperator(code: string | null): OperatorRecord | undefined {
    const key = code?.trim().toUpperCase() ?? "";
    return this.operatorsByIcao.get(key) ?? this.operatorsByIata.get(key);
  }

  findRoute(operatorIcao: string, airportIcao: string): RouteRecord | undefined {
    return this.routes.get(`${operatorIcao}:${airportIcao}`);
  }

  findLivery(registration: string): SpecialLiveryRecord | undefined {
    return this.liveries.get(registration.trim().toUpperCase());
  }

  findOwnerNotes(operatorIcao: string): OwnerNote[] {
    return this.data.ownerNotes.filter((note) => note.operatorIcao === operatorIcao);
  }

  isRegularType(typeCode: string): boolean {
    return this.regularTypes.has(typeCode);
  }

  toIcaoAirport(code: string | null): string | null {
    const key = code?.trim().toUpperCase();
    if (!key) return null;
    return this.airportByIata.get(key) ?? key;
  }

  /** Short provenance suffix, for example "Wikipedia: ... (2026-12-21)". */
  describeSources(sourceIds: readonly string[]): string {
    return sourceIds
      .filter((id) => id !== "icao-designators")
      .map((id) => {
        const source = this.requireSource(id);
        return source.asOf ? `${source.name} (${source.asOf})` : source.name;
      })
      .join("; ");
  }
}

export function loadKnowledgeBase(): KnowledgeBase {
  return new KnowledgeBase(knowledgeData as KnowledgeBaseData);
}
