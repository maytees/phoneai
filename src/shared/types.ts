// Shapes shared by the main process, the preload bridge and the overlay UI.
import type { Settings } from "./settings";

export type TurnStatus = "capturing" | "thinking" | "streaming" | "done" | "stopped" | "error";

export type Turn = {
  id: string;
  /** Label of the model that answered, e.g. "Opus 5.5". */
  model: string;
  status: TurnStatus;
  /** The reply so far. */
  text: string;
  /** Reasoning summary, when the model streams one. */
  reasoning: string;
  /** Thumbnail URL served by the app protocol, once the screenshot exists. */
  thumb?: string;
  /** Where the full screenshot was saved, if saving is on. */
  savedPath?: string;
  error?: string;
  /** Epoch ms. */
  startedAt: number;
  firstTokenAt?: number;
  endedAt?: number;
};

export type ModelOption = { id: string; label: string };

/** Each action's bindings from settings.json: accelerators, or double taps like "Shift Shift". */
export type HotkeyHints = Settings["hotkeys"];

export type Notice = {
  kind: "error" | "warning" | "info";
  text: string;
  /** An action the overlay can offer next to the notice. */
  action?: NoticeAction;
};

export type NoticeAction = "openInputMonitoring" | "openScreenRecording" | "openSettings" | "openSettingsFile";

export type AppState = {
  /** The settings view is open: the panel has keyboard focus while it is. */
  settingsOpen: boolean;
  /** Show earlier answers above the newest one, or only the newest. */
  stackAnswers: boolean;
  models: ModelOption[];
  modelIndex: number;
  /** Bumps every time the conversation is cleared, so the UI can animate the reset. */
  session: number;
  turns: Turn[];
  hotkeys: HotkeyHints;
  notices: Notice[];
  settingsPath: string;
};

/** Main → overlay. A full snapshot, or text appended to one turn while it streams. */
export type OverlayEvent =
  | { type: "state"; state: AppState }
  | { type: "delta"; turnId: string; text?: string; reasoning?: string };

/** The API the preload script exposes on `window.phoneai`. */
export type Bridge = {
  getState(): Promise<AppState>;
  onEvent(listener: (event: OverlayEvent) => void): () => void;
  /** True while the pointer is over the visible card, so clicks land on the overlay instead of passing through. */
  setInteractive(interactive: boolean): void;
  runAction(action: NoticeAction): void;
  copyText(text: string): void;
  getSettings(): Promise<Settings>;
  /** Saves and returns the settings as stored (normalized), with anything that was wrong. */
  saveSettings(settings: Settings): Promise<{ settings: Settings; problems: string[] }>;
  closeSettings(): void;
  /** A text field is being edited: hotkeys pause so typing can't trigger them. */
  setEditing(editing: boolean): void;
};
