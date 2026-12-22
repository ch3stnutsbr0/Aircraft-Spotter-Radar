import type { AircraftMovement } from "../../domain/src/index.ts";
import {
  spotterReferenceCatalog,
  type SpotterReferenceCatalog,
} from "../../spotter-interest-integration/src/index.ts";
import type { KnowledgeBase } from "./knowledge-base.ts";
import { isAIReasonCode, LIVERY_REASONS, type AIReasonCode } from "./reasons.ts";

export interface Evidence {
  text: string;
  /** Reason codes this evidence can justify. Empty for context-only evidence. */
  supports: AIReasonCode[];
}

export interface StructuredMovement {
  flight: string;
  operator: string | null;
  registration: string | null;
  type: string | null;
  direction: "ARRIVAL" | "DEPARTURE";
  otherAirport: string | null;
}

export interface RetrievedMovement {
  movement: AircraftMovement;
  facts: StructuredMovement;
  evidence: Evidence[];
  /** The lowest tier the owner's rules allow. Null when no rule applies. */
  minimumTier: MinimumTier | null;
}

export interface MinimumTier {
  tier: "SPOTLIGHT" | "INTERESTING";
  /** The evidence-backed reasons that meet the rule. */
  codes: AIReasonCode[];
}

/** The owner's fixed rules, strongest first. */
function minimumTierFor(operatorIcao: string | null, evidence: readonly Evidence[]): MinimumTier | null {
  const codes = evidence.flatMap((item) => item.supports);
  const has = (code: AIReasonCode) => codes.includes(code);
  const livery = codes.find((code) => LIVERY_REASONS.has(code));
  if (operatorIcao === "DAL" && livery) return { tier: "SPOTLIGHT", codes: [livery] };
  if (has("FOREIGN_CARRIER") && has("WIDEBODY")) {
    return { tier: "SPOTLIGHT", codes: ["FOREIGN_CARRIER", "WIDEBODY"] };
  }
  // Our type list has gaps, so an unlisted type counts only with an unlisted operator.
  if (has("UNLISTED_TYPE") && has("UNLISTED_OPERATOR")) {
    return { tier: "SPOTLIGHT", codes: ["UNLISTED_TYPE", "UNLISTED_OPERATOR"] };
  }
  if (has("FOREIGN_CARRIER")) return { tier: "INTERESTING", codes: ["FOREIGN_CARRIER"] };
  if (has("WIDEBODY")) return { tier: "INTERESTING", codes: ["WIDEBODY"] };
  return null;
}

/** Every aircraft on the US register has an N-number. */
const US_REGISTRATION = /^N[1-9]/;
const WIDEBODY_TYPES = /^(A30|A310|A33|A34|A35|A38|A3ST|A124|A225|B74|B76|B77|B78|BLCF|IL96|DC10|MD11|C5M|C17)/;
const FOUR_ENGINE_TYPES = /^(A34|A38|A124|A225|B74|BLCF|IL76|IL96|C5M|C17|C130|C30J|DC8|B52|K35|R135|E3TF|E3CF)/;
const BUSINESS_JET_TYPES = /^(C25|C50|C51|C52|C55|C56|C65|C68|C70|C75|CL30|CL35|CL60|E35L|E50P|E54|E55|FA|F2TH|F900|GL|G150|G280|GA|H25|HDJT|LJ|BE|B350|PC12|PC24|PRM1|SF50|ASTR)/;
/** North America, Central America and the Caribbean. */
const NEARBY_AIRPORT = /^(K|C|M|T|PA|PH|BG)/;

/** Catalog names whose ICAO code covers several variants, so the catalog omits it. */
const SHARED_TYPE_CODES: Readonly<Record<string, string>> = {
  "B747-8F": "B748",
  "B747-8I": "B748",
  "B767-300F": "B763",
  "B777-200ER": "B772",
};

/** FlightAware sends ICAO codes; mock data uses catalog names such as "A350-900". */
function typeCodeOf(raw: string | null, catalog: SpotterReferenceCatalog): string | null {
  const value = raw?.trim().toUpperCase();
  if (!value) return null;
  return catalog.findAircraftType(value)?.icaoAliases[0] ?? SHARED_TYPE_CODES[value] ?? value;
}

export class MovementRetriever {
  private readonly knowledge: KnowledgeBase;
  private readonly catalog: SpotterReferenceCatalog;

  constructor(
    knowledge: KnowledgeBase,
    catalog: SpotterReferenceCatalog = spotterReferenceCatalog,
  ) {
    this.knowledge = knowledge;
    this.catalog = catalog;
  }

  retrieve(movement: AircraftMovement): RetrievedMovement {
    const { knowledge } = this;
    const operator = knowledge.findOperator(movement.operatorIcao);
    const operatorCode = operator?.icao ?? movement.operatorIcao?.trim().toUpperCase() ?? null;
    const registration = movement.registration?.trim().toUpperCase() || null;
    const type = typeCodeOf(movement.aircraftType, this.catalog);
    const otherAirport = knowledge.toIcaoAirport(
      movement.movementType === "ARRIVAL"
        ? movement.originAirport
        : movement.destinationAirport,
    );
    const evidence: Evidence[] = [];
    const isBusinessJet = type !== null && BUSINESS_JET_TYPES.test(type);

    const livery = registration ? knowledge.findLivery(registration) : undefined;
    if (livery && isAIReasonCode(livery.tag)) {
      evidence.push({
        text: `${livery.registration} is listed with the special livery "${livery.name}". Source: ${knowledge.describeSources(livery.sourceIds)}.`,
        supports: [livery.tag],
      });
    }

    if (operator?.foreign) {
      evidence.push({
        text: `${operator.name} is a foreign airline that serves ATL. Source: ${knowledge.describeSources(operator.sourceIds)}.`,
        supports: ["FOREIGN_CARRIER"],
      });
    } else if (!operator && operatorCode && !isBusinessJet) {
      evidence.push({
        text: `Operator ${operatorCode} is not in our list of regular ATL airlines. The list may be incomplete.`,
        supports: ["UNLISTED_OPERATOR"],
      });
      if (registration && !US_REGISTRATION.test(registration)) {
        evidence.push({
          text: `${registration} is not a US registration.`,
          supports: ["FOREIGN_CARRIER"],
        });
      }
    }

    const route = operator && otherAirport
      ? knowledge.findRoute(operator.icao, otherAirport)
      : undefined;
    if (operator && route) {
      const source = knowledge.describeSources(route.sourceIds);
      evidence.push({
        text: `${operator.name} serves ATL-${route.airportIcao} ${route.frequency ?? "with an unknown frequency"}. Source: ${source}.`,
        supports: [],
      });
      if (type && route.types.length > 0 && !route.types.includes(type)) {
        evidence.push({
          text: `${operator.name} is listed with ${route.types.join("/")} on ATL-${route.airportIcao}, but this movement is a ${type}. Source: ${source}.`,
          supports: ["UNUSUAL_TYPE_FOR_ROUTE"],
        });
      }
    }

    if (type) {
      if (FOUR_ENGINE_TYPES.test(type)) {
        evidence.push({
          text: `${type} is a four-engine heavy aircraft.`,
          supports: ["FOUR_ENGINE_HEAVY"],
        });
      }
      // Our cargo coverage names operators but not their fleets, so a missing
      // type says nothing for a known cargo operator.
      if (!isBusinessJet && operator?.kind !== "CARGO" && !knowledge.isRegularType(type)) {
        evidence.push({
          text: `Type ${type} is not in our list of types regularly used at ATL. The list may be incomplete.`,
          supports: ["UNLISTED_TYPE"],
        });
      }
      const isLongHaul = otherAirport !== null
        && otherAirport.length === 4
        && !NEARBY_AIRPORT.test(otherAirport);
      if (WIDEBODY_TYPES.test(type)) {
        evidence.push({
          text: `${type} is a widebody${isLongHaul ? " on an intercontinental flight" : ""}.`,
          supports: ["WIDEBODY"],
        });
      }
    }

    // The v0.1 catalog's registration records are unverified prototype fixtures.
    // They match the mock schedule, but must not be presented as facts about real aircraft.
    if (movement.provider === "mock" && registration) {
      evidence.push(...this.mockEvidence(registration));
    }

    return {
      movement,
      facts: {
        flight: movement.ident,
        operator: operator?.name ?? operatorCode,
        registration,
        type,
        direction: movement.movementType,
        otherAirport,
      },
      evidence,
      minimumTier: minimumTierFor(operatorCode, evidence),
    };
  }

  private mockEvidence(registration: string): Evidence[] {
    const evidence: Evidence[] = [];
    const notability = this.catalog.findNotability(registration);
    const tags = (notability?.tags ?? []).filter((tag) => isAIReasonCode(tag));
    if (tags.length > 0) {
      evidence.push({
        text: `Demo data: ${registration} is tagged ${tags.join(", ")}.`,
        supports: tags,
      });
    }
    const history = this.catalog.findRegistrationHistory(this.knowledge.data.airport, registration);
    if (history && history.visits <= 12) {
      evidence.push({
        text: `Demo data: ${registration} visited ATL ${history.visits} times in ${history.historicalWindowDays} days.`,
        supports: ["RARE_VISITOR"],
      });
    }
    return evidence;
  }
}
