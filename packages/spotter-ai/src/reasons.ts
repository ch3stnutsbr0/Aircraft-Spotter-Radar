import { SPOTTER_REASON_LABELS } from "../../spotter-ranking/src/index.ts";

/** The only reasons the model may give. Labels are fixed by the app. */
export const AI_REASON_LABELS = {
  SPECIAL_LIVERY: SPOTTER_REASON_LABELS.SPECIAL_LIVERY,
  RETRO_LIVERY: SPOTTER_REASON_LABELS.RETRO_LIVERY,
  ANNIVERSARY_LIVERY: SPOTTER_REASON_LABELS.ANNIVERSARY_LIVERY,
  ALLIANCE_LIVERY: SPOTTER_REASON_LABELS.ALLIANCE_LIVERY,
  ONE_OFF_LIVERY: SPOTTER_REASON_LABELS.ONE_OFF_LIVERY,
  PROMOTIONAL_LIVERY: SPOTTER_REASON_LABELS.PROMOTIONAL_LIVERY,
  RARE_VISITOR: SPOTTER_REASON_LABELS.RARE_VISITOR,
  RARE_TYPE: "Rare Aircraft Type",
  RARE_OPERATOR: "Rare Airline at ATL",
  UNLISTED_OPERATOR: "Not a Listed ATL Regular",
  UNLISTED_TYPE: "Type Not Usual at ATL",
  UNUSUAL_TYPE_FOR_ROUTE: "Unusual Type for Route",
  FOUR_ENGINE_HEAVY: "Four-engine Heavy",
  FOREIGN_CARRIER: "Foreign Airline",
  WIDEBODY: "Widebody",
} as const;

export type AIReasonCode = keyof typeof AI_REASON_LABELS;

export const AI_REASON_CODES = Object.keys(AI_REASON_LABELS) as AIReasonCode[];

/**
 * Being foreign or a widebody makes a movement stand out, but says nothing about
 * how often it visits. Those two reasons alone can never justify SPOTLIGHT.
 */
export const INTERESTING_ONLY_REASONS: ReadonlySet<AIReasonCode> = new Set([
  "FOREIGN_CARRIER",
  "WIDEBODY",
]);

export const LIVERY_REASONS: ReadonlySet<AIReasonCode> = new Set([
  "SPECIAL_LIVERY",
  "RETRO_LIVERY",
  "ANNIVERSARY_LIVERY",
  "ALLIANCE_LIVERY",
  "ONE_OFF_LIVERY",
  "PROMOTIONAL_LIVERY",
]);

export function isAIReasonCode(value: unknown): value is AIReasonCode {
  return typeof value === "string" && Object.hasOwn(AI_REASON_LABELS, value);
}
