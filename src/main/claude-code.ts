// Claude through your Claude subscription: drives your own logged-in Claude Code CLI in headless
// mode (`claude -p`, streaming JSON in and out). One process holds one conversation, so history and
// prompt caching come for free; switching models ends it.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export class ClaudeCodeError extends Error {}

/** The `claude` CLI, wherever a GUI app (with launchd's short PATH) can still find it. */
export function findClaude(): string | undefined {
  const dirs = [
    ...(process.env.PATH ?? "").split(":"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(homedir(), ".local/bin"),
    join(homedir(), ".claude/local"),
    join(homedir(), ".bun/bin"),
  ];
  return dirs.map((dir) => dir && join(dir, "claude")).find((path) => path && existsSync(path));
}

/** Reasoning levels the CLI's --effort takes; the rest leave it to the model. */
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

export type ClaudeCodeOptions = {
  /** "opus", "sonnet", "haiku", "fable", or a full model name. */
  model: string;
  reasoning?: string;
  instructions: string;
  /** An empty folder to run in, so no project's CLAUDE.md or settings leak in. */
  cwd: string;
};

/** Image and text blocks, in the Messages API shape the CLI accepts. */
export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: string; data: string } };

type Pending = { onText(delta: string): void; resolve(result: { finishReason: string }): void; reject(error: Error): void };

export class ClaudeCodeChat {
  #proc?: ChildProcessWithoutNullStreams;
  #buffer = "";
  #stderr = "";
  #pending?: Pending;
  /** Results still owed for turns that were interrupted; they're dropped, not delivered. */
  #skipResults = 0;
  #closed = false;

  constructor(readonly options: ClaudeCodeOptions) {}

  /** Same model, effort and instructions: the conversation can carry on in this process. */
  matches(options: ClaudeCodeOptions) {
    return !this.#closed && JSON.stringify(options) === JSON.stringify(this.options);
  }

  #start() {
    const claude = findClaude();
    if (!claude) throw new ClaudeCodeError("Claude Code isn't installed. Install it (brew install --cask claude-code), then run `claude` once and log in.");
    mkdirSync(this.options.cwd, { recursive: true });
    const { model, reasoning, instructions } = this.options;
    const args = [
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--model", model,
      // A plain chat: no tools, no MCP servers or claude.ai connectors, no settings or hooks, nothing saved.
      "--tools", "",
      "--strict-mcp-config",
      "--setting-sources", "",
      "--no-session-persistence",
      "--system-prompt", instructions.trim() || "You are a helpful assistant.",
    ];
    if (reasoning && EFFORTS.has(reasoning)) args.push("--effort", reasoning);

    // Uses your claude.ai login, never an API key that happens to be in the environment.
    const env: NodeJS.ProcessEnv = { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: "false" };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    delete env.ANTHROPIC_BASE_URL;

    const proc = spawn(claude, args, { cwd: this.options.cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    this.#proc = proc;
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => this.#read(chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      this.#stderr = (this.#stderr + chunk.toString()).slice(-2000);
    });
    proc.on("error", (error) => this.#fail(new ClaudeCodeError(`Couldn't start Claude Code: ${error.message}`)));
    proc.on("exit", (code) => {
      this.#proc = undefined;
      this.#closed = true;
      const detail = this.#stderr.trim().split("\n").pop();
      this.#fail(new ClaudeCodeError(detail ? `Claude Code stopped: ${detail}` : `Claude Code stopped (exit ${code}).`));
    });
  }

  /** Sends one user message and streams the reply. Aborting interrupts the reply and keeps the conversation. */
  ask(content: ContentBlock[], onText: (delta: string) => void, signal: AbortSignal): Promise<{ finishReason: string }> {
    if (this.#closed) return Promise.reject(new ClaudeCodeError("This Claude Code session has ended."));
    if (!this.#proc) this.#start();
    return new Promise((resolve, reject) => {
      this.#pending = { onText, resolve, reject };
      signal.addEventListener(
        "abort",
        () => {
          if (this.#pending?.reject !== reject) return;
          this.#pending = undefined;
          this.#skipResults++;
          this.#send({ type: "control_request", request_id: `interrupt-${Date.now()}`, request: { subtype: "interrupt" } });
          reject(new DOMException("Stopped", "AbortError"));
        },
        { once: true },
      );
      this.#send({ type: "user", message: { role: "user", content } });
    });
  }

  close() {
    this.#closed = true;
    const proc = this.#proc;
    this.#proc = undefined;
    if (proc) {
      proc.stdin.end();
      proc.kill();
    }
  }

  #send(message: object) {
    this.#proc?.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #read(chunk: string) {
    this.#buffer += chunk;
    let newline: number;
    while ((newline = this.#buffer.indexOf("\n")) !== -1) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line) continue;
      let message: Record<string, any>;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.#handle(message);
    }
  }

  #handle(message: Record<string, any>) {
    if (message.type === "stream_event") {
      const delta = message.event?.delta;
      if (delta?.type === "text_delta" && delta.text) this.#pending?.onText(delta.text);
      return;
    }
    if (message.type !== "result") return;
    if (this.#skipResults > 0) {
      this.#skipResults--;
      return;
    }
    const pending = this.#pending;
    this.#pending = undefined;
    if (!pending) return;
    if (message.is_error) {
      const text = typeof message.result === "string" && message.result.trim() ? message.result.trim() : message.subtype;
      pending.reject(new ClaudeCodeError(/login|api key|auth/i.test(text) ? `Claude Code isn't logged in: run \`claude\` in a terminal and log in. (${text})` : `Claude Code: ${text}`));
    } else {
      pending.resolve({ finishReason: message.stop_reason === "max_tokens" ? "length" : "stop" });
    }
  }

  #fail(error: Error) {
    const pending = this.#pending;
    this.#pending = undefined;
    pending?.reject(error);
  }
}
