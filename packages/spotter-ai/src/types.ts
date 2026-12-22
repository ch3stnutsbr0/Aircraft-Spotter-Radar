export type AIEffort = "low" | "medium" | "high";

export interface AIRankerConfig {
  modelId: string;
  effort: AIEffort;
  maxOutputTokens: number;
  timeoutMs: number;
  /** Hard limit for one ranking request, in USD. */
  runBudgetUsd: number;
  /** Hard limit for one calendar month (UTC), in USD. */
  monthlyBudgetUsd: number;
}

export interface RankerModelRequest {
  modelId: string;
  effort: AIEffort;
  maxOutputTokens: number;
  timeoutMs: number;
  system: string;
  user: string;
  outputSchema: Record<string, unknown>;
}

export interface RankerModelResponse {
  text: string;
  /** False when the model stopped early, refused or broke the schema. */
  complete: boolean;
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
}

/** Thrown by a client when a failed request certainly cost nothing. */
export class UnbilledRequestError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "UnbilledRequestError";
  }
}

/** Network boundary. The web app supplies the Anthropic SDK implementation. */
export interface RankerModelClient {
  /** Requests the client may send for one call, including its own retries. */
  readonly maxAttempts: number;
  complete(request: RankerModelRequest): Promise<RankerModelResponse>;
}

export type AIFallbackReason =
  | "RUN_BUDGET"
  | "MONTHLY_BUDGET"
  | "MODEL_ERROR"
  | "INCOMPLETE_RESPONSE"
  | "INVALID_RESPONSE"
  | "INTERNAL_ERROR";
