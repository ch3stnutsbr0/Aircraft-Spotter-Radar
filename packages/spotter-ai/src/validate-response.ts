import { INTERESTING_ONLY_REASONS, isAIReasonCode, type AIReasonCode } from "./reasons.ts";
import type { CandidateMovement } from "./ranking-request.ts";

export interface ValidatedReason {
  code: AIReasonCode;
  /** "model" means the reason is Claude's own knowledge, not a sourced fact. */
  basis: "source" | "model";
  evidence: string[];
}

export interface ValidatedPick {
  movementId: string;
  tier: "SPOTLIGHT" | "INTERESTING";
  score: number;
  reasons: ValidatedReason[];
}

export interface ValidationResult {
  picks: ValidatedPick[];
  /** What was dropped or downgraded, for diagnostics. */
  issues: string[];
}

const SCORE_RANGE = {
  SPOTLIGHT: { minimum: 60, maximum: 100 },
  INTERESTING: { minimum: 25, maximum: 59 },
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateReason(
  value: unknown,
  candidate: CandidateMovement,
): ValidatedReason | null {
  if (!isRecord(value) || !isAIReasonCode(value.code) || !Array.isArray(value.evidenceIds)) {
    return null;
  }
  const { code } = value;
  const cited = value.evidenceIds.map((id) => candidate.evidenceById.get(String(id)));
  // One ID that was never supplied for this movement discredits the whole reason.
  if (cited.some((evidence) => evidence === undefined)) return null;
  const evidence = cited.filter((item) => item !== undefined);
  if (evidence.some((item) => item.supports.includes(code))) {
    return { code, basis: "source", evidence: evidence.map((item) => item.text) };
  }
  const note = typeof value.note === "string" ? value.note.trim() : "";
  if (!note) return null;
  return { code, basis: "model", evidence: [`Claude's own knowledge, not checked: ${note}`] };
}

/** Adds or raises picks so that the owner's fixed rules hold whatever the model says. */
function applyMinimumTiers(
  picks: Map<string, ValidatedPick>,
  candidates: ReadonlyMap<string, CandidateMovement>,
  issues: string[],
): void {
  for (const [movementId, { evidence, minimumTier }] of candidates) {
    if (!minimumTier) continue;
    const { tier, codes } = minimumTier;
    const pick = picks.get(movementId);
    if (pick && (pick.tier === tier || pick.tier === "SPOTLIGHT")) continue;
    const reasons = codes.map((code): ValidatedReason => ({
      code,
      basis: "source",
      evidence: evidence.filter((item) => item.supports.includes(code)).map((item) => item.text),
    }));
    picks.set(movementId, {
      movementId,
      tier,
      score: SCORE_RANGE[tier].minimum,
      reasons: [...reasons, ...(pick?.reasons ?? []).filter((item) => !codes.includes(item.code))],
    });
    issues.push(`${movementId}: ${pick ? "raised" : "added"} as ${tier} by the owner's rules`);
  }
}

/** Throws when the response as a whole is unusable. Drops picks without a usable reason. */
export function validateResponse(
  text: string,
  candidates: ReadonlyMap<string, CandidateMovement>,
): ValidationResult {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed.picks)) {
    throw new Error("The model response has no picks array.");
  }

  const picks = new Map<string, ValidatedPick>();
  const issues: string[] = [];
  for (const value of parsed.picks) {
    const movementId = isRecord(value) ? String(value.movementId) : "?";
    const candidate = candidates.get(movementId);
    if (
      !isRecord(value)
      || !candidate
      || (value.tier !== "SPOTLIGHT" && value.tier !== "INTERESTING")
      || typeof value.score !== "number"
      || !Number.isFinite(value.score)
      || !Array.isArray(value.reasons)
    ) {
      issues.push(`${movementId}: malformed pick or unknown movement`);
      continue;
    }
    if (picks.has(movementId)) {
      issues.push(`${movementId}: duplicate pick`);
      continue;
    }

    const reasons: ValidatedReason[] = [];
    for (const item of value.reasons) {
      const reason = validateReason(item, candidate);
      if (!reason) issues.push(`${movementId}: unusable reason`);
      else if (!reasons.some(({ code }) => code === reason.code)) reasons.push(reason);
    }
    if (reasons.length === 0) {
      issues.push(`${movementId}: dropped, no usable reason`);
      continue;
    }

    let tier: ValidatedPick["tier"] = value.tier;
    if (
      tier === "SPOTLIGHT"
      && candidate.minimumTier?.tier !== "SPOTLIGHT"
      && reasons.every(({ code }) => INTERESTING_ONLY_REASONS.has(code))
    ) {
      tier = "INTERESTING";
      issues.push(`${movementId}: downgraded, no reason that it is not an everyday visitor`);
    }
    const { minimum, maximum } = SCORE_RANGE[tier];
    picks.set(movementId, {
      movementId,
      tier,
      score: Math.min(maximum, Math.max(minimum, Math.round(value.score))),
      reasons,
    });
  }

  if (parsed.picks.length > 0 && picks.size === 0) {
    throw new Error("None of the model's picks could be validated.");
  }
  applyMinimumTiers(picks, candidates, issues);
  return { picks: [...picks.values()], issues };
}
