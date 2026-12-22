import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { UnbilledRequestError } from "../../../../../packages/spotter-ai/src/index.ts";
import { AnthropicRankerClient } from "../anthropic-ranker-client.ts";

const request = {
  modelId: "claude-haiku-5-5",
  effort: "medium" as const,
  maxOutputTokens: 16_000,
  timeoutMs: 5_000,
  system: "system text",
  user: "user text",
  outputSchema: { type: "object" },
};

/** Runs against a local HTTP server, so no real API is contacted. */
async function withServer(
  status: number,
  body: unknown,
  run: (received: Record<string, unknown>[]) => Promise<void>,
): Promise<void> {
  const received: Record<string, unknown>[] = [];
  const server = createServer((incoming, response) => {
    let text = "";
    incoming.on("data", (chunk) => { text += chunk; });
    incoming.on("end", () => {
      received.push(JSON.parse(text));
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const previous = { url: process.env.ANTHROPIC_BASE_URL, key: process.env.ANTHROPIC_API_KEY };
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ANTHROPIC_API_KEY = "test-key";
  try {
    await run(received);
  } finally {
    if (previous.url === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = previous.url;
    if (previous.key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous.key;
    await new Promise((done) => server.close(done));
  }
}

test("the client sends a structured-output request and skips thinking blocks", async () => {
  await withServer(200, {
    id: "msg_1", type: "message", role: "assistant", model: request.modelId,
    content: [
      { type: "thinking", thinking: "", signature: "x" },
      { type: "text", text: "{\"picks\":[]}" },
    ],
    stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 34 },
  }, async (received) => {
    const response = await new AnthropicRankerClient().complete(request);
    assert.deepEqual(response, {
      text: "{\"picks\":[]}", complete: true, stopReason: "end_turn", inputTokens: 12, outputTokens: 34,
    });
    assert.equal(received[0].model, "claude-haiku-5-5");
    assert.deepEqual(received[0].output_config, {
      effort: "medium", format: { type: "json_schema", schema: { type: "object" } },
    });
  });
});

test("a rejected key is reported as unbilled and is not retried", async () => {
  await withServer(401, {
    type: "error", error: { type: "authentication_error", message: "invalid x-api-key" },
  }, async (received) => {
    await assert.rejects(new AnthropicRankerClient().complete(request), UnbilledRequestError);
    assert.equal(received.length, 1);
  });
});

test("a server error may be billed and is retried once", async () => {
  await withServer(500, {
    type: "error", error: { type: "api_error", message: "overloaded" },
  }, async (received) => {
    await assert.rejects(
      new AnthropicRankerClient().complete(request),
      (error: unknown) => !(error instanceof UnbilledRequestError),
    );
    assert.equal(received.length, 2);
  });
});
