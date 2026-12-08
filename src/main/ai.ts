import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import {
  APICallError,
  createGateway,
  LoadAPIKeyError,
  NoSuchModelError,
  RetryError,
  StreamProviderError,
  streamText,
  type FilePart,
  type JSONValue,
  type LanguageModel,
  type ModelMessage,
  type TextPart,
} from "ai";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ClaudeCodeError, findClaude } from "./claude-code";
import type { ModelConfig, Settings } from "./settings";

/** Something the user has to fix in settings.json; shown as is. */
export class SetupError extends Error {}

type Provider = "anthropic" | "openai" | "google" | "gateway";
type Keys = Settings["apiKeys"];

const PROVIDERS: Record<Provider, { name: string; env: string }> = {
  anthropic: { name: "Anthropic", env: "ANTHROPIC_API_KEY" },
  openai: { name: "OpenAI", env: "OPENAI_API_KEY" },
  google: { name: "Google", env: "GOOGLE_GENERATIVE_AI_API_KEY" },
  gateway: { name: "AI Gateway", env: "AI_GATEWAY_API_KEY" },
};

/** "anthropic:claude-opus-5-5" → anthropic + claude-opus-5-5. A bare "creator/model" goes through the AI Gateway. */
export function parseModelId(id: string): { provider: string; modelId: string } {
  const colon = id.indexOf(":");
  if (colon === -1) return { provider: "gateway", modelId: id.trim() };
  return { provider: id.slice(0, colon).trim().toLowerCase(), modelId: id.slice(colon + 1).trim() };
}

/** Claude models, direct or through the gateway, take explicit cache breakpoints. */
export function usesAnthropicCaching(id: string) {
  const { provider, modelId } = parseModelId(id);
  return provider === "anthropic" || (provider === "gateway" && modelId.startsWith("anthropic/"));
}

/** "claude-code:opus": Claude through your Claude subscription, via the Claude Code CLI. */
export function isSubscription(id: string) {
  return parseModelId(id).provider === "claude-code";
}

/** Throws a SetupError when a model can't be used yet (no key, no Claude Code). */
export function checkSetup(id: string, keys: Keys) {
  if (isSubscription(id)) {
    if (!findClaude()) throw new SetupError("Claude Code isn't installed. Install it (brew install --cask claude-code), then run `claude` once and log in.");
    return;
  }
  resolveModel(id, keys);
}

export function providerName(id: string) {
  if (isSubscription(id)) return "Claude";
  const { provider } = parseModelId(id);
  return provider in PROVIDERS ? PROVIDERS[provider as Provider].name : provider;
}

function missingKey(provider: Provider) {
  return new SetupError(`Add your ${PROVIDERS[provider].name} API key to settings.json (apiKeys.${provider}).`);
}

function keyFor(keys: Keys, provider: Provider) {
  return keys[provider] || process.env[PROVIDERS[provider].env]?.trim() || "";
}

const execFileAsync = promisify(execFile);
let antToken: { value: string; at: number } | undefined;

/** The `ant` CLI, wherever a GUI app (with launchd's short PATH) can still find it. */
function findAnt() {
  const dirs = [...(process.env.PATH ?? "").split(":"), "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local/bin")];
  return dirs.map((dir) => dir && join(dir, "ant")).find((path) => path && existsSync(path));
}

/** Short-lived tokens from `ant auth login`, refreshed every minute. */
function antAuthToken(): (() => Promise<string>) | undefined {
  const ant = findAnt();
  if (!ant) return undefined;
  return async () => {
    if (antToken && Date.now() - antToken.at < 60_000) return antToken.value;
    const { stdout } = await execFileAsync(ant, ["auth", "print-credentials", "--access-token"], { timeout: 10_000 });
    const value = stdout.trim();
    if (!value) throw new SetupError("`ant auth` has no credentials. Run `ant auth login`, or add an Anthropic API key to settings.json.");
    antToken = { value, at: Date.now() };
    return value;
  };
}

/**
 * Builds the AI SDK model for a settings entry. Base URLs are pinned so a stray
 * ANTHROPIC_BASE_URL or OPENAI_BASE_URL in the environment can't reroute requests.
 */
export function resolveModel(id: string, keys: Keys): LanguageModel {
  const { provider, modelId } = parseModelId(id);
  if (!modelId) throw new SetupError(`"${id}" has no model name.`);
  switch (provider) {
    case "anthropic": {
      const apiKey = keyFor(keys, "anthropic");
      const baseURL = "https://api.anthropic.com/v1";
      if (apiKey) return createAnthropic({ apiKey, baseURL })(modelId);
      const authToken = antAuthToken();
      if (authToken) return createAnthropic({ authToken, baseURL })(modelId);
      throw missingKey("anthropic");
    }
    case "openai": {
      const apiKey = keyFor(keys, "openai");
      if (!apiKey) throw missingKey("openai");
      return createOpenAI({ apiKey, baseURL: "https://api.openai.com/v1" })(modelId);
    }
    case "google": {
      const apiKey = keyFor(keys, "google");
      if (!apiKey) throw missingKey("google");
      return createGoogle({ apiKey })(modelId);
    }
    case "gateway": {
      const apiKey = keyFor(keys, "gateway");
      if (!apiKey) throw missingKey("gateway");
      return createGateway({ apiKey })(modelId);
    }
    default:
      throw new SetupError(`Unknown provider "${provider}" in "${id}". Start the id with claude-code:, anthropic:, openai:, google: or gateway:.`);
  }
}

/** One screenshot and what the model said about it. */
export type HistoryTurn = { image?: Uint8Array; mediaType: string; text: string };

/** Older screenshots beyond this many are sent as a placeholder, to keep long sessions affordable. */
export const MAX_IMAGES_IN_CONTEXT = 12;

/**
 * Turns the conversation into model messages: each screenshot is a user message,
 * each reply an assistant message. The last turn is the one being asked about.
 * Turns that never got an answer are left out, so a failed request doesn't
 * leave a dangling question in front of the next one.
 */
export function buildMessages(turns: HistoryTurn[], prompt: string, options: { cache?: boolean } = {}): ModelMessage[] {
  const answered = turns.slice(0, -1).filter((t) => t.image && t.text.trim());
  const current = turns[turns.length - 1];
  const all = current?.image ? [...answered, current] : answered;
  const firstWithImage = Math.max(0, all.length - MAX_IMAGES_IN_CONTEXT);
  const text = prompt.trim() || "Help me with what's on my screen.";

  const messages: ModelMessage[] = [];
  all.forEach((turn, i) => {
    const last = i === all.length - 1;
    const content: Array<TextPart | FilePart> =
      i >= firstWithImage && turn.image
        ? [{ type: "file", mediaType: turn.mediaType, data: turn.image }, { type: "text", text }]
        : [{ type: "text", text: `(An earlier screenshot, no longer attached.) ${text}` }];
    if (last && options.cache) {
      // A cache breakpoint on the newest message: the next screenshot re-reads everything before it cheaply.
      const tail = content[content.length - 1]!;
      content[content.length - 1] = { ...tail, providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } };
    }
    messages.push({ role: "user", content });
    if (!last || !current?.image) messages.push({ role: "assistant", content: turn.text });
  });
  return messages;
}

export type ReplyOptions = {
  model: LanguageModel;
  config: ModelConfig;
  instructions: string;
  messages: ModelMessage[];
  signal: AbortSignal;
  onText(delta: string): void;
  onReasoning?(delta: string): void;
};

export type ReplyResult = { finishReason: string };

export class ReplyAborted extends Error {}

/** Streams one reply. Resolves when it ends, throws on failure or abort. */
export async function streamReply(options: ReplyOptions): Promise<ReplyResult> {
  const { config } = options;
  const result = streamText({
    model: options.model,
    instructions: options.instructions.trim() || undefined,
    messages: options.messages,
    reasoning: config.reasoning,
    maxOutputTokens: config.maxOutputTokens,
    providerOptions: config.providerOptions as Record<string, Record<string, JSONValue>> | undefined,
    abortSignal: options.signal,
    maxRetries: 2,
    timeout: { firstChunkMs: 120_000, chunkMs: 60_000 },
    // Errors arrive as stream parts and are shown in the overlay; skip the SDK's console logging.
    onError: () => {},
  });

  let finishReason = "unknown";
  for await (const part of result.stream) {
    switch (part.type) {
      case "text-delta":
        if (part.text) options.onText(part.text);
        break;
      case "reasoning-delta":
        if (part.text) options.onReasoning?.(part.text);
        break;
      case "error":
        throw part.error;
      case "abort":
        throw new ReplyAborted(part.reason ?? "Stopped");
      case "finish":
        finishReason = part.finishReason;
        break;
    }
  }
  return { finishReason };
}

/** A sentence the overlay can show for any failure. */
export function describeError(error: unknown, modelId: string): string {
  const provider = providerName(modelId);
  const { modelId: model } = parseModelId(modelId);
  if (error instanceof SetupError || error instanceof ClaudeCodeError) return error.message;
  if (RetryError.isInstance(error) && error.lastError) return describeError(error.lastError, modelId);
  if (LoadAPIKeyError.isInstance(error)) return `No ${provider} API key. Add it to settings.json.`;
  if (NoSuchModelError.isInstance(error)) return `${provider} doesn't have a model called "${model}". Check the id in settings.json.`;

  const status = APICallError.isInstance(error) ? error.statusCode : StreamProviderError.isInstance(error) ? error.statusCode : undefined;
  const detail = providerMessage(error);
  if (status === 401 || status === 403) return `${provider} rejected the API key. Check it in settings.json.`;
  if (status === 404) return `${provider} couldn't find "${model}". Check the model id in settings.json.`;
  if (status === 429) return `${provider} is rate limiting requests. Try again in a moment.`;
  if (status === 529 || status === 503) return `${provider} is overloaded right now. Try again in a moment.`;
  if (status && status >= 500) return `${provider} had a server error (${status}). Try again.`;
  if (status) return detail ? `${provider}: ${detail}` : `${provider} returned an error (${status}).`;

  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|timed out/i.test(message) || (error instanceof Error && error.name === "TimeoutError")) {
    return `${provider} took too long to answer. Try again.`;
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|network/i.test(message)) {
    return `Can't reach ${provider}. Check your connection.`;
  }
  return message || "Something went wrong.";
}

/** The provider's own error message, when the response body has one. */
function providerMessage(error: unknown): string | undefined {
  if (!APICallError.isInstance(error)) return error instanceof Error ? error.message : undefined;
  try {
    const body = JSON.parse(error.responseBody ?? "") as { error?: { message?: string } | string; message?: string };
    const message = typeof body.error === "string" ? body.error : (body.error?.message ?? body.message);
    if (message) return message;
  } catch {}
  return error.message;
}
