// The settings shape, shared by the main process (which reads and writes settings.json)
// and the overlay (which edits it).

export const REASONING_LEVELS = ["provider-default", "none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export type ModelConfig = {
  /**
   * An AI Gateway id, "creator/model" ("anthropic/claude-opus-5.5"), or a direct provider id:
   * "anthropic:claude-opus-5-5", "openai:gpt-6.2-astra", "google:gemini-4-neon".
   */
  id: string;
  /** Shown in the overlay. Defaults to the model part of the id. */
  label?: string;
  /** How hard the model thinks before answering. Lower is faster. */
  reasoning?: ReasoningLevel;
  maxOutputTokens?: number;
  /** Passed straight to the AI SDK, keyed by provider. */
  providerOptions?: Record<string, Record<string, unknown>>;
};

export const HOTKEY_ACTIONS = ["screenshot", "toggleWindow", "nextModel", "openSettings"] as const;
export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number];

export type Settings = {
  models: ModelConfig[];
  apiKeys: { gateway: string; anthropic: string; openai: string; google: string };
  /**
   * Each action takes any number of bindings: an Electron accelerator ("CommandOrControl+Enter")
   * or a double tap of a modifier ("Shift Shift", "Option Option", "Command Command", "Control Control").
   * In settings.json one binding can be a plain string, and null turns the action off.
   */
  hotkeys: Record<HotkeyAction, string[]> & {
    /** How close together the two taps of a double tap must be. */
    doubleTapMs: number;
  };
  /** The system prompt. */
  instructions: string;
  /** Sent with every screenshot. */
  prompt: string;
  screenshots: { save: boolean; folder: string; copyToClipboard: boolean };
  window: {
    showOnCapture: boolean;
    /** Keep earlier answers stacked above the newest; off shows one answer at a time. */
    stackAnswers: boolean;
  };
};

/** Claude models (direct or through the gateway) can fall back to another model when a safety classifier declines. */
export function isClaude(id: string) {
  return /^(anthropic:|anthropic\/|gateway:anthropic\/)/.test(id.trim());
}
