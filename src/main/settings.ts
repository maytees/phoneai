import { chmodSync, existsSync, mkdirSync, readFileSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { parseDoubleTap } from "../shared/hotkeys";

import { HOTKEY_ACTIONS, REASONING_LEVELS, type HotkeyAction, type ModelConfig, type ReasoningLevel, type Settings } from "../shared/settings";

export { HOTKEY_ACTIONS, type HotkeyAction, type ModelConfig, type ReasoningLevel, type Settings };

export const DEFAULT_INSTRUCTIONS = [
  "You are a real-time assistant that can see the user's screen. Each user message is a screenshot they sent with a hotkey; there is no typed question.",
  "Work out what they most likely need right now and help with exactly that:",
  "- A question, quiz or problem on screen (coding, math, multiple choice, trivia): solve it. Give the answer first, then only the explanation needed to trust it.",
  "- Code with an error or a failing test: say what's wrong and give the fix.",
  "- A message, email or chat waiting for a reply: draft the reply.",
  "- A meeting, document or page: give the key points or the next useful thing to say or do.",
  "Lead with the answer and keep it short. Use Markdown: short paragraphs, lists, fenced code blocks with a language. Write math as plain text, like O(n log n) or x^2 + 1, never LaTeX. Don't describe the screenshot back to them.",
  "If the screen is ambiguous, answer the most likely need and name the alternative in one line. Later screenshots continue the same conversation, so use the earlier ones as context.",
].join("\n");

export const DEFAULT_SETTINGS: Settings = {
  // Claude through your Claude subscription, via the Claude Code CLI (it must be installed and logged in).
  // Gateway ids ("anthropic/claude-opus-5.5", "openai/gpt-6.2-astra"…) bill AI Gateway tokens instead.
  models: [
    { id: "claude-code:opus", label: "Opus", reasoning: "low" },
    { id: "claude-code:sonnet", label: "Sonnet", reasoning: "low" },
    { id: "claude-code:haiku", label: "Haiku", reasoning: "low" },
  ],
  apiKeys: { gateway: "", anthropic: "", openai: "", google: "" },
  hotkeys: {
    screenshot: ["Shift Shift"],
    toggleWindow: ["CommandOrControl+\\"],
    nextModel: ["CommandOrControl+'"],
    openSettings: ["CommandOrControl+;"],
    doubleTapMs: 300,
  },
  instructions: DEFAULT_INSTRUCTIONS,
  prompt: "Help me with what's on my screen.",
  screenshots: { save: true, folder: "~/Documents/bgscreenshots", copyToClipboard: true },
  window: { showOnCapture: true, stackAnswers: false },
};

const REASONING: ReadonlySet<string> = new Set(REASONING_LEVELS);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

export function expandHome(path: string) {
  return path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** A model's short name: its label, or the model part of the id. */
export function modelLabel(model: ModelConfig) {
  return model.label?.trim() || model.id.slice(model.id.lastIndexOf(":") + 1).replace(/^.*\//, "");
}

/**
 * Fills anything missing or malformed from the defaults, and lists what was wrong,
 * so a typo never takes the app down.
 */
export function normalizeSettings(raw: unknown): { settings: Settings; problems: string[] } {
  const problems: string[] = [];
  const d = DEFAULT_SETTINGS;
  const r = isObject(raw) ? raw : {};
  if (!isObject(raw)) problems.push("settings.json should hold a JSON object");

  const models: ModelConfig[] = [];
  if (Array.isArray(r.models)) {
    r.models.forEach((m, i) => {
      const entry = typeof m === "string" ? { id: m } : m;
      if (!isObject(entry) || typeof entry.id !== "string" || !entry.id.trim()) {
        problems.push(`models[${i}] needs an "id"`);
        return;
      }
      const model: ModelConfig = { id: entry.id.trim() };
      if (typeof entry.label === "string") model.label = entry.label;
      if (entry.reasoning !== undefined) {
        if (typeof entry.reasoning === "string" && REASONING.has(entry.reasoning)) model.reasoning = entry.reasoning as ReasoningLevel;
        else problems.push(`models[${i}].reasoning should be one of ${[...REASONING].join(", ")}`);
      }
      if (typeof entry.maxOutputTokens === "number" && entry.maxOutputTokens > 0) model.maxOutputTokens = Math.floor(entry.maxOutputTokens);
      if (isObject(entry.providerOptions)) model.providerOptions = entry.providerOptions as ModelConfig["providerOptions"];
      models.push(model);
    });
  } else if (r.models !== undefined) {
    problems.push(`"models" should be a list`);
  }
  if (!models.length) {
    if (Array.isArray(r.models)) problems.push("No usable models in settings.json; using the defaults");
    models.push(...d.models);
  }

  const keys = isObject(r.apiKeys) ? r.apiKeys : {};
  const hk = isObject(r.hotkeys) ? r.hotkeys : {};
  const shots = isObject(r.screenshots) ? r.screenshots : {};
  const win = isObject(r.window) ? r.window : {};
  const doubleTapMs = typeof hk.doubleTapMs === "number" ? Math.min(1000, Math.max(100, hk.doubleTapMs)) : d.hotkeys.doubleTapMs;

  // One binding or a list; null (or []) turns the action off; missing keeps the default.
  const bindings = (action: HotkeyAction): string[] => {
    const value = hk[action];
    if (value === undefined) return [...d.hotkeys[action]];
    if (value === null) return [];
    const list = Array.isArray(value) ? value : [value];
    const valid = list.filter((b): b is string => typeof b === "string" && b.trim() !== "").map((b) => b.trim());
    if (valid.length !== list.length) problems.push(`hotkeys.${action} should be a shortcut like "CommandOrControl+Enter", a double tap like "Shift Shift", or a list of them`);
    return valid;
  };

  return {
    problems,
    settings: {
      models,
      apiKeys: {
        gateway: str(keys.gateway, "").trim(),
        anthropic: str(keys.anthropic, "").trim(),
        openai: str(keys.openai, "").trim(),
        google: str(keys.google, "").trim(),
      },
      hotkeys: {
        screenshot: bindings("screenshot"),
        toggleWindow: bindings("toggleWindow"),
        nextModel: bindings("nextModel"),
        openSettings: bindings("openSettings"),
        doubleTapMs,
      },
      instructions: str(r.instructions, d.instructions),
      prompt: str(r.prompt, d.prompt),
      screenshots: {
        save: bool(shots.save, d.screenshots.save),
        folder: str(shots.folder, d.screenshots.folder),
        copyToClipboard: bool(shots.copyToClipboard, d.screenshots.copyToClipboard),
      },
      window: {
        showOnCapture: bool(win.showOnCapture, d.window.showOnCapture),
        stackAnswers: bool(win.stackAnswers, d.window.stackAnswers),
      },
    },
  };
}

/** The settings as they read best in settings.json: a single binding as a plain string. */
export function settingsFile(settings: Settings) {
  const hotkeys: Record<string, string | string[] | number | null> = {};
  for (const action of HOTKEY_ACTIONS) {
    const list = settings.hotkeys[action];
    hotkeys[action] = list.length === 0 ? null : list.length === 1 ? list[0]! : list;
  }
  hotkeys.doubleTapMs = settings.hotkeys.doubleTapMs;
  return { ...settings, hotkeys };
}

/** The modifiers that need watching for double taps, across every action. */
export function doubleTapKeys(settings: Settings) {
  return [...new Set(HOTKEY_ACTIONS.flatMap((action) => settings.hotkeys[action].map(parseDoubleTap)).filter((k) => k !== null))];
}

export type SettingsSnapshot = { settings: Settings; problems: string[] };

/** Reads settings.json, creating it from the defaults on first run, and reloads it on every save. */
export class SettingsStore {
  #snapshot: SettingsSnapshot;
  #watcher?: FSWatcher;
  #timer?: ReturnType<typeof setTimeout>;

  constructor(readonly path: string) {
    if (!existsSync(path)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(settingsFile(DEFAULT_SETTINGS), null, 2)}\n`, { mode: 0o600 });
    }
    this.#snapshot = this.#read() ?? { settings: DEFAULT_SETTINGS, problems: [] };
  }

  get current() {
    return this.#snapshot;
  }

  #read(): SettingsSnapshot | undefined {
    try {
      // The file holds API keys: keep it readable by this user only.
      chmodSync(this.path, 0o600);
    } catch {}
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (error) {
      return { settings: this.#snapshot?.settings ?? DEFAULT_SETTINGS, problems: [`Can't read settings.json: ${(error as Error).message}`] };
    }
    try {
      return normalizeSettings(JSON.parse(text));
    } catch (error) {
      // Keep the last good settings while the file is mid-edit or has a typo.
      return { settings: this.#snapshot?.settings ?? DEFAULT_SETTINGS, problems: [`settings.json isn't valid JSON: ${(error as Error).message}`] };
    }
  }

  /** Writes settings from the in-app editor. The folder watcher then reloads them like any other save. */
  save(next: Settings): SettingsSnapshot {
    const snapshot = normalizeSettings(JSON.parse(JSON.stringify(settingsFile(next))));
    writeFileSync(this.path, `${JSON.stringify(settingsFile(snapshot.settings), null, 2)}\n`, { mode: 0o600 });
    this.#snapshot = snapshot;
    return snapshot;
  }

  /** Editors often save by replacing the file, so watch the folder rather than the file. */
  watch(onChange: (snapshot: SettingsSnapshot) => void) {
    const name = basename(this.path);
    this.#watcher = watch(dirname(this.path), (_event, file) => {
      if (file && file !== name) return;
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => {
        const next = this.#read();
        if (!next) return;
        this.#snapshot = next;
        onChange(next);
      }, 150);
    });
  }

  close() {
    this.#watcher?.close();
    clearTimeout(this.#timer);
  }
}
