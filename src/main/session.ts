import { app, clipboard, ClipboardItem, nativeImage, screen } from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Turn } from "../shared/types";
import { buildMessages, describeError, isSubscription, parseModelId, ReplyAborted, resolveModel, streamReply, usesAnthropicCaching, type HistoryTurn } from "./ai";
import { ClaudeCodeChat, type ClaudeCodeOptions } from "./claude-code";
import { CaptureError, type Helper } from "./helper";
import { expandHome, modelLabel, type ModelConfig, type Settings } from "./settings";
import { fitWithin, screenshotName } from "./util";

type Images = { forModel: Buffer; thumb: Buffer };

type SessionDeps = {
  settings(): Settings;
  helper: Helper;
  /** Something structural changed: send the overlay a fresh snapshot. */
  onChange(): void;
  /** Text arrived for a streaming turn. */
  onDelta(turnId: string, text: string, reasoning: string): void;
  showOverlay(): void;
};

/**
 * The conversation with the current model: one turn per screenshot. Switching
 * models starts a new, empty conversation.
 */
export class Session {
  turns: Turn[] = [];
  modelIndex = 0;
  /** Bumps on every reset; work that started in an older session drops its results. */
  id = 0;
  #images = new Map<string, Images>();
  #active?: { turnId: string; controller: AbortController };
  #capturing = false;
  #pending = new Map<string, { text: string; reasoning: string }>();
  #flushTimer?: ReturnType<typeof setTimeout>;
  /** The Claude Code process holding this conversation, for subscription models. */
  #claudeCode?: ClaudeCodeChat;

  constructor(private deps: SessionDeps) {}

  /** Ends the Claude Code process, if any (on quit). */
  close() {
    this.#claudeCode?.close();
    this.#claudeCode = undefined;
  }

  /** The conversation's Claude Code process; a new one if the model, effort or instructions changed. */
  #claudeCodeFor(config: ModelConfig, settings: Settings) {
    const options: ClaudeCodeOptions = {
      model: parseModelId(config.id).modelId,
      reasoning: config.reasoning,
      instructions: settings.instructions,
      cwd: join(app.getPath("userData"), "claude-code"),
    };
    if (!this.#claudeCode?.matches(options)) {
      this.#claudeCode?.close();
      this.#claudeCode = new ClaudeCodeChat(options);
    }
    return this.#claudeCode;
  }

  currentModel(): ModelConfig {
    const models = this.deps.settings().models;
    return models[this.modelIndex] ?? models[0]!;
  }

  /** Cycles to the next model and clears the conversation. */
  nextModel() {
    const count = this.deps.settings().models.length;
    this.#reset();
    this.modelIndex = count ? (this.modelIndex + 1) % count : 0;
    this.deps.onChange();
  }

  /** Keeps the same model selected when settings.json changes, if it still exists. */
  modelsChanged(previous: ModelConfig[], next: ModelConfig[]) {
    const index = next.findIndex((m) => m.id === previous[this.modelIndex]?.id);
    if (index === -1) {
      this.#reset();
      this.modelIndex = 0;
    } else {
      this.modelIndex = index;
    }
  }

  thumb(turnId: string) {
    return this.#images.get(turnId)?.thumb;
  }

  /** The current turns, with any queued text folded in (the snapshot already carries it). */
  snapshot() {
    clearTimeout(this.#flushTimer);
    this.#flushTimer = undefined;
    this.#pending.clear();
    return { turns: this.turns, modelIndex: this.modelIndex, session: this.id };
  }

  /** Screenshot → clipboard → model. A new capture takes over from a reply still streaming. */
  async capture() {
    if (this.#capturing) return;
    this.#capturing = true;
    const settings = this.deps.settings();
    const config = this.currentModel();
    const session = this.id;
    this.#active?.controller.abort();

    const turn: Turn = { id: randomUUID(), model: modelLabel(config), status: "capturing", text: "", reasoning: "", startedAt: Date.now() };
    this.turns.push(turn);
    this.deps.onChange();
    if (settings.window.showOnCapture) this.deps.showOverlay();

    let images: Images;
    try {
      images = await this.#shoot(turn, settings);
    } catch (error) {
      if (this.id !== session) return;
      turn.status = "error";
      turn.error = error instanceof CaptureError && error.code === "screenPermission"
        ? "Screen Recording is off for this app. Turn it on in System Settings, then reopen the app."
        : `Couldn't take the screenshot: ${(error as Error).message}`;
      turn.endedAt = Date.now();
      this.deps.onChange();
      return;
    } finally {
      this.#capturing = false;
    }
    if (this.id !== session) return;

    this.#images.set(turn.id, images);
    turn.thumb = `app://phoneai/shots/${turn.id}.jpg`;
    turn.status = "thinking";
    this.deps.onChange();
    await this.#ask(turn, config, settings);
  }

  async #shoot(turn: Turn, settings: Settings): Promise<Images> {
    const { helper } = this.deps;
    // macOS only re-reads a new Screen Recording grant in a fresh process.
    if (!helper.status.screen) await helper.restartAndWait();

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const { save, folder, copyToClipboard } = settings.screenshots;
    const path = save ? uniquePath(expandHome(folder), screenshotName(new Date())) : join(app.getPath("temp"), `phoneai-${turn.id}.png`);
    const shot = await helper.capture({ displayId: display.id, excludePid: process.pid, path });

    const png = readFileSync(shot.path);
    const image = nativeImage.createFromBuffer(png);
    if (image.isEmpty()) throw new Error("the image came back empty");
    if (save) turn.savedPath = shot.path;
    else rmSync(shot.path, { force: true });
    if (copyToClipboard) {
      // On the Mac clipboard as a PNG, which Universal Clipboard hands to an iPhone.
      clipboard
        .write([new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) })])
        .catch((error: Error) => console.error(`clipboard: ${error.message}`));
    }

    const size = image.getSize();
    const fit = fitWithin(size.width, size.height);
    const forModel = fit.scale < 1 ? image.resize({ width: fit.width, height: fit.height, quality: "best" }) : image;
    const thumb = image.resize({ width: 360, quality: "good" });
    return { forModel: forModel.toJPEG(90), thumb: thumb.toJPEG(80) };
  }

  async #ask(turn: Turn, config: ModelConfig, settings: Settings) {
    const controller = new AbortController();
    this.#active = { turnId: turn.id, controller };
    const session = this.id;
    try {
      if (isSubscription(config.id)) {
        // The Claude Code process remembers earlier screenshots itself; send just this one.
        const image = this.#images.get(turn.id)!.forModel.toString("base64");
        const { finishReason } = await this.#claudeCodeFor(config, settings).ask(
          [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: image } },
            { type: "text", text: settings.prompt.trim() || "Help me with what's on my screen." },
          ],
          (delta) => this.#append(turn, session, "text", delta),
          controller.signal,
        );
        if (this.id !== session) return;
        turn.status = finishReason === "length" ? "stopped" : "done";
        if (finishReason === "length") turn.error = "Cut off at the length limit";
        return;
      }
      const model = resolveModel(config.id, settings.apiKeys);
      const upTo = this.turns.indexOf(turn);
      const history: HistoryTurn[] = this.turns.slice(0, upTo + 1).map((t) => ({
        image: this.#images.get(t.id)?.forModel,
        mediaType: "image/jpeg",
        text: t.text,
      }));
      const messages = buildMessages(history, settings.prompt, { cache: usesAnthropicCaching(config.id) });
      const { finishReason } = await streamReply({
        model,
        config,
        instructions: settings.instructions,
        messages,
        signal: controller.signal,
        onText: (delta) => this.#append(turn, session, "text", delta),
        onReasoning: (delta) => this.#append(turn, session, "reasoning", delta),
      });
      if (this.id !== session) return;
      if (finishReason === "content-filter" && !turn.text.trim()) {
        turn.status = "error";
        turn.error = "The model declined to answer this one.";
      } else if (finishReason === "length") {
        turn.status = "stopped";
        turn.error = "Cut off at the length limit";
      } else {
        turn.status = "done";
      }
    } catch (error) {
      if (this.id !== session) return;
      if (controller.signal.aborted || error instanceof ReplyAborted) {
        turn.status = "stopped";
      } else {
        turn.status = "error";
        turn.error = describeError(error, config.id);
      }
    } finally {
      if (this.#active?.turnId === turn.id) this.#active = undefined;
      if (this.id === session) {
        turn.endedAt = Date.now();
        this.deps.onChange();
      }
    }
  }

  /** Streams text to the overlay in small batches instead of once per token. */
  #append(turn: Turn, session: number, kind: "text" | "reasoning", delta: string) {
    if (this.id !== session) return;
    turn[kind] += delta;
    if (kind === "text" && turn.status !== "streaming") {
      turn.status = "streaming";
      turn.firstTokenAt = Date.now();
      this.deps.onChange();
      return;
    }
    const pending = this.#pending.get(turn.id) ?? { text: "", reasoning: "" };
    pending[kind] += delta;
    this.#pending.set(turn.id, pending);
    this.#flushTimer ??= setTimeout(() => this.#flush(), 24);
  }

  #flush() {
    this.#flushTimer = undefined;
    for (const [turnId, { text, reasoning }] of this.#pending) this.deps.onDelta(turnId, text, reasoning);
    this.#pending.clear();
  }

  #reset() {
    this.#active?.controller.abort();
    this.#active = undefined;
    // A new conversation starts a fresh Claude Code process next time.
    this.close();
    this.turns = [];
    this.#images.clear();
    this.#pending.clear();
    this.id++;
  }
}

/** Two screenshots in the same second get _2, _3… rather than overwriting each other. */
function uniquePath(folder: string, name: string) {
  let path = join(folder, name);
  for (let n = 2; existsSync(path); n++) path = join(folder, name.replace(/\.png$/, `_${n}.png`));
  return path;
}
