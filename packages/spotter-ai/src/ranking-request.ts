import type { AircraftMovement } from "../../domain/src/index.ts";
import { SYSTEM_PROMPT } from "../prompts/v1.ts";
import { AI_REASON_CODES } from "./reasons.ts";
import type { Evidence, MovementRetriever, RetrievedMovement } from "./retrieval.ts";

export { PROMPT_VERSION } from "../prompts/v1.ts";

export interface CandidateMovement extends RetrievedMovement {
  /** Evidence attached to this movement, keyed by the IDs shown to the model. */
  evidenceById: Map<string, Evidence>;
}

export interface RankingRequest {
  system: string;
  user: string;
  outputSchema: Record<string, unknown>;
  /**
   * The movements the model may pick, keyed by the short IDs it sees. Movements
   * without supporting evidence are left out, because no pick could be validated.
   */
  candidates: Map<string, CandidateMovement>;
}

const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["picks"],
  properties: {
    picks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["movementId", "tier", "score", "reasons"],
        properties: {
          movementId: { type: "string" },
          tier: { type: "string", enum: ["SPOTLIGHT", "INTERESTING"] },
          score: { type: "integer" },
          reasons: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["code", "evidenceIds"],
              properties: {
                code: { type: "string", enum: AI_REASON_CODES },
                evidenceIds: { type: "array", items: { type: "string" } },
              },
            },
          },
        },
      },
    },
  },
};

export function buildRankingRequest(
  movements: readonly AircraftMovement[],
  retriever: MovementRetriever,
): RankingRequest {
  const evidenceIds = new Map<string, string>();
  const evidenceLines: string[] = [];
  const movementLines: string[] = [];
  const candidates = new Map<string, CandidateMovement>();

  // A stable order keeps the request, and so its cache key, the same when the
  // provider returns the same flights in a different order.
  const ordered = [...movements].sort((first, second) => first.id < second.id ? -1 : 1);
  for (const movement of ordered) {
    const retrieved = retriever.retrieve(movement);
    if (!retrieved.evidence.some((evidence) => evidence.supports.length > 0)) continue;
    const movementId = `m${candidates.size + 1}`;
    const evidenceById = new Map<string, Evidence>();
    for (const evidence of retrieved.evidence) {
      let id = evidenceIds.get(evidence.text);
      if (!id) {
        id = `e${evidenceIds.size + 1}`;
        evidenceIds.set(evidence.text, id);
        evidenceLines.push(JSON.stringify({ id, ...evidence }));
      }
      evidenceById.set(id, evidence);
    }
    candidates.set(movementId, { ...retrieved, evidenceById });
    movementLines.push(JSON.stringify({
      id: movementId,
      ...retrieved.facts,
      evidenceIds: [...evidenceById.keys()],
    }));
  }

  return {
    system: SYSTEM_PROMPT,
    user: [
      `This window has ${movements.length} movements. The ${candidates.size} below have evidence. The rest are routine.`,
      "<evidence>",
      ...evidenceLines,
      "</evidence>",
      "<movements>",
      ...movementLines,
      "</movements>",
    ].join("\n"),
    outputSchema: OUTPUT_SCHEMA,
    candidates,
  };
}
