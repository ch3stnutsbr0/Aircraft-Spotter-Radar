import Anthropic from "@anthropic-ai/sdk";
import {
  UnbilledRequestError,
  type RankerModelClient,
  type RankerModelRequest,
  type RankerModelResponse,
} from "../../../../packages/spotter-ai/src/index.ts";

const MAX_RETRIES = 1;

/**
 * A rejected request (bad key, invalid input) costs nothing. A timeout, a lost
 * connection or a server error might still be billed.
 */
function isUnbilled(error: unknown): boolean {
  if (error instanceof Anthropic.APIConnectionError) return false;
  if (error instanceof Anthropic.APIError) {
    return error instanceof Anthropic.BadRequestError
      || error instanceof Anthropic.AuthenticationError
      || error instanceof Anthropic.PermissionDeniedError
      || error instanceof Anthropic.NotFoundError;
  }
  // The SDK throws a plain error before sending when it finds no credentials.
  return error instanceof Anthropic.AnthropicError
    || (error instanceof Error && error.message.includes("authentication method"));
}

export class AnthropicRankerClient implements RankerModelClient {
  readonly maxAttempts = MAX_RETRIES + 1;

  async complete(request: RankerModelRequest): Promise<RankerModelResponse> {
    try {
      return await this.send(request);
    } catch (error) {
      if (!isUnbilled(error)) throw error;
      throw new UnbilledRequestError(
        error instanceof Error ? error.message : "The request was rejected.",
        { cause: error },
      );
    }
  }

  private async send(request: RankerModelRequest): Promise<RankerModelResponse> {
    // Created per call so that missing credentials become a rule-ranker fallback.
    const client = new Anthropic({ maxRetries: MAX_RETRIES, timeout: request.timeoutMs });
    const message = await client.messages.create({
      model: request.modelId,
      max_tokens: request.maxOutputTokens,
      system: request.system,
      messages: [{ role: "user", content: request.user }],
      output_config: {
        effort: request.effort,
        format: { type: "json_schema", schema: request.outputSchema },
      },
    });
    return {
      text: message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join(""),
      complete: message.stop_reason === "end_turn",
      stopReason: message.stop_reason,
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
    };
  }
}
