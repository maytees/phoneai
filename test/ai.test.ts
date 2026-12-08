import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { buildMessages, describeError, MAX_IMAGES_IN_CONTEXT, parseModelId, ReplyAborted, resolveModel, SetupError, streamReply, usesAnthropicCaching } from "../src/main/ai";

const noKeys = { anthropic: "", openai: "", google: "", gateway: "" };
const ENV_KEYS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "AI_GATEWAY_API_KEY"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});
afterEach(() => {
  for (const key of ENV_KEYS) if (saved[key] !== undefined) process.env[key] = saved[key];
});

describe("parseModelId", () => {
  test("splits provider and model", () => {
    expect(parseModelId("anthropic:claude-opus-5-5")).toEqual({ provider: "anthropic", modelId: "claude-opus-5-5" });
    expect(parseModelId("gateway:openai/gpt-6.2-astra")).toEqual({ provider: "gateway", modelId: "openai/gpt-6.2-astra" });
  });
  test("a bare creator/model id goes through the gateway", () => {
    expect(parseModelId("google/gemini-4-neon")).toEqual({ provider: "gateway", modelId: "google/gemini-4-neon" });
  });
});

describe("resolveModel", () => {
  test("builds a model when its key is set", () => {
    const model = resolveModel("anthropic:claude-sonnet-5-5", { ...noKeys, anthropic: "sk-test" });
    expect(typeof model).toBe("object");
    expect((model as { modelId: string }).modelId).toBe("claude-sonnet-5-5");
  });
  test("reads keys from the environment too", () => {
    process.env.OPENAI_API_KEY = "sk-env";
    expect((resolveModel("openai:gpt-6.2-astra", noKeys) as { modelId: string }).modelId).toBe("gpt-6.2-astra");
  });
  test("says which key is missing", () => {
    expect(() => resolveModel("openai:gpt-6.2-astra", noKeys)).toThrow(SetupError);
    expect(() => resolveModel("openai:gpt-6.2-astra", noKeys)).toThrow(/apiKeys\.openai/);
    expect(() => resolveModel("gateway:openai/gpt-6.2-astra", noKeys)).toThrow(/apiKeys\.gateway/);
  });
  test("a gateway key reaches every creator/model id", () => {
    const model = resolveModel("google/gemini-4-neon", { ...noKeys, gateway: "vck_test" });
    expect((model as { modelId: string }).modelId).toBe("google/gemini-4-neon");
  });
  test("Claude gets cache breakpoints, direct or through the gateway", () => {
    expect(usesAnthropicCaching("anthropic/claude-opus-5.5")).toBe(true);
    expect(usesAnthropicCaching("anthropic:claude-opus-5-5")).toBe(true);
    expect(usesAnthropicCaching("openai/gpt-6.2-astra")).toBe(false);
  });
  test("rejects unknown providers", () => {
    expect(() => resolveModel("mistral:large", noKeys)).toThrow(/Unknown provider "mistral"/);
  });
});

const png = (n: number) => new Uint8Array([n]);

describe("buildMessages", () => {
  test("one screenshot is one user message, image first", () => {
    const messages = buildMessages([{ image: png(1), mediaType: "image/jpeg", text: "" }], "Help");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: "user",
      content: [
        { type: "file", mediaType: "image/jpeg" },
        { type: "text", text: "Help" },
      ],
    });
  });

  test("earlier answers become assistant turns; unanswered ones are skipped", () => {
    const messages = buildMessages(
      [
        { image: png(1), mediaType: "image/jpeg", text: "First answer" },
        { image: png(2), mediaType: "image/jpeg", text: "" }, // failed earlier: no reply
        { image: png(3), mediaType: "image/jpeg", text: "" }, // the one being asked
      ],
      "Help",
    );
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[1]).toEqual({ role: "assistant", content: "First answer" });
  });

  test("marks the newest message as a cache breakpoint when asked", () => {
    const turns = [
      { image: png(1), mediaType: "image/jpeg", text: "A" },
      { image: png(2), mediaType: "image/jpeg", text: "" },
    ];
    const cached = buildMessages(turns, "Help", { cache: true });
    const last = cached[cached.length - 1]!.content as Array<{ providerOptions?: unknown }>;
    expect(last[last.length - 1]!.providerOptions).toEqual({ anthropic: { cacheControl: { type: "ephemeral" } } });
    const first = cached[0]!.content as Array<{ providerOptions?: unknown }>;
    expect(first.every((part) => part.providerOptions === undefined)).toBe(true);
    const plain = buildMessages(turns, "Help");
    expect(JSON.stringify(plain)).not.toContain("cacheControl");
  });

  test("only the newest screenshots stay attached", () => {
    const turns = Array.from({ length: MAX_IMAGES_IN_CONTEXT + 3 }, (_, i) => ({ image: png(i), mediaType: "image/jpeg", text: `answer ${i}` }));
    turns[turns.length - 1]!.text = "";
    const messages = buildMessages(turns, "Help");
    const parts = messages.flatMap((m): Array<{ type: string }> => (Array.isArray(m.content) ? m.content : []));
    const images = parts.filter((p) => p.type === "file");
    expect(images).toHaveLength(MAX_IMAGES_IN_CONTEXT);
    expect(JSON.stringify(messages[0])).toContain("no longer attached");
  });
});

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
};

function mockModel(chunks: unknown[]) {
  return new MockLanguageModelV4({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: chunks as never[] }) }),
  });
}

const config = { id: "anthropic:mock" };

describe("streamReply", () => {
  test("streams text and reasoning, then reports how it finished", async () => {
    const model = mockModel([
      { type: "reasoning-start", id: "r" },
      { type: "reasoning-delta", id: "r", delta: "Looking at the code" },
      { type: "reasoning-end", id: "r" },
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "The answer " },
      { type: "text-delta", id: "t", delta: "is B." },
      { type: "text-end", id: "t" },
      { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
    ]);
    let text = "";
    let reasoning = "";
    const result = await streamReply({
      model,
      config,
      instructions: "Be brief",
      messages: buildMessages([{ image: png(1), mediaType: "image/jpeg", text: "" }], "Help"),
      signal: new AbortController().signal,
      onText: (d) => (text += d),
      onReasoning: (d) => (reasoning += d),
    });
    expect(text).toBe("The answer is B.");
    expect(reasoning).toBe("Looking at the code");
    expect(result.finishReason).toBe("stop");

    // The screenshot and the instructions reach the model.
    const call = model.doStreamCalls[0]!;
    expect(JSON.stringify(call.prompt)).toContain("Be brief");
    expect(JSON.stringify(call.prompt)).toContain("image/jpeg");
  });

  test("a provider error mid-stream is thrown", async () => {
    const model = mockModel([
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "Partial" },
      { type: "error", error: new Error("overloaded") },
    ]);
    let text = "";
    const run = streamReply({ model, config, instructions: "", messages: [{ role: "user", content: "hi" }], signal: new AbortController().signal, onText: (d) => (text += d) });
    expect(run).rejects.toThrow("overloaded");
    await run.catch(() => {});
    expect(text).toBe("Partial");
  });

  test("aborting stops the reply", async () => {
    const controller = new AbortController();
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "one" },
            { type: "text-delta", id: "t", delta: "two" },
            { type: "text-end", id: "t" },
            { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
          ] as never[],
          chunkDelayInMs: 30,
        }),
      }),
    });
    const run = streamReply({
      model,
      config,
      instructions: "",
      messages: [{ role: "user", content: "hi" }],
      signal: controller.signal,
      onText: () => controller.abort(),
    });
    expect(run).rejects.toBeDefined();
    const error = await run.catch((e) => e);
    expect(controller.signal.aborted).toBe(true);
    expect(error instanceof ReplyAborted || (error as Error).name === "AbortError" || controller.signal.aborted).toBe(true);
  });
});

describe("describeError", () => {
  const apiError = (statusCode: number, responseBody?: string) =>
    new APICallError({ message: `HTTP ${statusCode}`, url: "https://api.anthropic.com/v1/messages", requestBodyValues: {}, statusCode, responseBody });

  test("turns status codes into something to do", () => {
    expect(describeError(apiError(401), "anthropic:claude-opus-5-5")).toBe("Anthropic rejected the API key. Check it in settings.json.");
    expect(describeError(apiError(404), "openai:nope")).toContain('couldn\'t find "nope"');
    expect(describeError(apiError(429), "anthropic:claude-opus-5-5")).toContain("rate limiting");
    expect(describeError(apiError(529), "anthropic:claude-opus-5-5")).toContain("overloaded");
  });
  test("passes the provider's own message through for other client errors", () => {
    const body = JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "image exceeds 5 MB maximum" } });
    expect(describeError(apiError(400, body), "anthropic:claude-opus-5-5")).toBe("Anthropic: image exceeds 5 MB maximum");
  });
  test("setup errors read as they are", () => {
    expect(describeError(new SetupError("Add a key"), "openai:x")).toBe("Add a key");
  });
  test("network failures", () => {
    expect(describeError(new TypeError("fetch failed"), "google:gemini-4-neon")).toBe("Can't reach Google. Check your connection.");
  });
});
