import type { RankedMovement } from "../../../../packages/daily-spotlight/src/index.ts";
import type { MovementRetriever } from "../../../../packages/spotter-ai/src/index.ts";
import {
  formatAirportLocalTime,
  serializeCsv,
} from "../../../../packages/spotter-interest-integration/src/index.ts";

const HEADERS = [
  "ai_result",
  "ai_score",
  "flight",
  "airline",
  "registration",
  "aircraft_type",
  "direction",
  "from_or_to",
  "scheduled_local",
  "estimated_local",
  "status",
  "ai_reasons",
  "sourced_facts",
  "ai_own_knowledge_unchecked",
  "rules_result",
  "rules_score",
] as const;

function localTime(time: Date | null, airport: string): string {
  return formatAirportLocalTime(time, airport)?.slice(0, 16).replace("T", " ") ?? "";
}

function movementTime({ movement }: RankedMovement): number {
  const time = movement.movementType === "ARRIVAL"
    ? movement.estimatedArrivalTime ?? movement.scheduledArrivalTime
    : movement.estimatedDepartureTime ?? movement.scheduledDepartureTime;
  return time?.getTime() ?? Number.POSITIVE_INFINITY;
}

function factsWithBasis(item: RankedMovement, basis: "source" | "model"): string {
  return [...new Set(
    item.reasons.filter((reason) => reason.basis === basis)
      .flatMap((reason) => reason.evidence ?? []),
  )].join(" | ");
}

/** One row per movement: the AI's picks by rank, then everything else by time. */
export function rankingToCsv(
  ai: readonly RankedMovement[],
  rules: readonly RankedMovement[],
  retriever: MovementRetriever,
  airport: string,
): string {
  const ruleResults = new Map(rules.map((item) => [item.movement.id, item]));
  const rows = [
    ...ai.filter((item) => item.tier !== "ROUTINE"),
    ...ai.filter((item) => item.tier === "ROUTINE")
      .sort((first, second) => movementTime(first) - movementTime(second)),
  ].map((item) => {
    const { movement } = item;
    const isArrival = movement.movementType === "ARRIVAL";
    const rule = ruleResults.get(movement.id);
    const picked = item.tier !== "ROUTINE";
    return {
      ai_result: item.tier,
      ai_score: picked ? item.score : null,
      flight: movement.ident,
      airline: retriever.retrieve(movement).facts.operator,
      registration: movement.registration,
      aircraft_type: movement.aircraftType,
      direction: movement.movementType,
      from_or_to: isArrival ? movement.originAirport : movement.destinationAirport,
      scheduled_local: localTime(
        isArrival ? movement.scheduledArrivalTime : movement.scheduledDepartureTime,
        airport,
      ),
      estimated_local: localTime(
        isArrival ? movement.estimatedArrivalTime : movement.estimatedDepartureTime,
        airport,
      ),
      status: movement.providerStatus ?? movement.status,
      ai_reasons: item.reasons.map((reason) => reason.label).join(", "),
      sourced_facts: factsWithBasis(item, "source"),
      ai_own_knowledge_unchecked: factsWithBasis(item, "model"),
      rules_result: rule?.tier,
      rules_score: rule?.score,
    };
  });
  // Excel needs the byte order mark to read the file as UTF-8.
  return `\uFEFF${serializeCsv(HEADERS, rows)}`;
}
