// A stand-in for the main process, so the overlay can be previewed in a plain browser.
// Keys: c = capture, m = next model, e = failed capture, n = toggle notices, s = settings.

import type { Settings } from "../shared/settings";
import type { AppState, Bridge, OverlayEvent, Turn } from "../shared/types";

const ANSWER = `**Answer: B. O(n log n)**

Merge sort splits the array in half each level (log n levels) and does O(n) work merging per level.

\`\`\`python
def merge_sort(xs):
    if len(xs) <= 1:
        return xs
    mid = len(xs) // 2
    return merge(merge_sort(xs[:mid]), merge_sort(xs[mid:]))
\`\`\`

- A is the best case of insertion sort, not merge sort.
- C and D overcount: no level does more than linear work.`;

const SECOND = `The test fails because \`parseDate\` treats the month as 1-indexed while \`Date\` expects 0-indexed months.

Fix it where the date is built:

\`\`\`ts
return new Date(year, month - 1, day);
\`\`\`

Then \`expect(parseDate("2026-12-07").getMonth()).toBe(11)\` passes.`;

const THUMB =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="234"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1d2433"/><stop offset="1" stop-color="#0b0d12"/></linearGradient></defs><rect width="360" height="234" fill="url(#g)"/><rect x="18" y="20" width="200" height="12" rx="3" fill="#3a4560"/><rect x="18" y="44" width="300" height="8" rx="3" fill="#283247"/><rect x="18" y="60" width="270" height="8" rx="3" fill="#283247"/><rect x="18" y="92" width="320" height="110" rx="6" fill="#141a26"/></svg>`,
  );

export function createDemoBridge(): Bridge {
  // Stand in for the desktop behind the transparent window.
  document.documentElement.style.setProperty(
    "background",
    "radial-gradient(120% 90% at 20% 0%, #3d4d6e 0%, #1b2130 45%, #0c0e13 100%)",
    "important",
  );
  const listeners = new Set<(event: OverlayEvent) => void>();
  const emit = (event: OverlayEvent) => listeners.forEach((l) => l(event));
  let timers: ReturnType<typeof setTimeout>[] = [];
  let showNotices = false;

  let settings: Settings = {
    models: [
      { id: "anthropic/claude-opus-5.5", label: "Opus 5.5", reasoning: "low", providerOptions: { anthropic: { fallbacks: "default" } } },
      { id: "anthropic/claude-sonnet-5.5", label: "Sonnet 5.5", reasoning: "low", providerOptions: { anthropic: { fallbacks: "default" } } },
      { id: "openai/gpt-6.2-astra", label: "GPT-6.2 Astra", reasoning: "low" },
      { id: "google/gemini-4-neon", label: "Gemini 4 Neon", reasoning: "low" },
      { id: "spacexai/grok-4.7", label: "Grok 4.7", reasoning: "low" },
    ],
    apiKeys: { gateway: "vck_demo_not_a_real_key", anthropic: "", openai: "", google: "" },
    hotkeys: { screenshot: ["Shift Shift"], toggleWindow: ["CommandOrControl+\\"], nextModel: ["CommandOrControl+'"], openSettings: ["CommandOrControl+;"], doubleTapMs: 300 },
    instructions: "You are a real-time assistant that can see the user's screen.\nLead with the answer and keep it short.",
    prompt: "Help me with what's on my screen.",
    screenshots: { save: true, folder: "~/Documents/bgscreenshots", copyToClipboard: true },
    window: { showOnCapture: true, stackAnswers: false },
  };

  const state: AppState = {
    settingsOpen: false,
    stackAnswers: false,
    models: [
      { id: "anthropic/claude-opus-5.5", label: "Opus 5.5" },
      { id: "anthropic/claude-sonnet-5.5", label: "Sonnet 5.5" },
      { id: "openai/gpt-6.2-astra", label: "GPT-6.2 Astra" },
      { id: "google/gemini-4-neon", label: "Gemini 4 Neon" },
      { id: "spacexai/grok-4.7", label: "Grok 4.7" },
    ],
    modelIndex: 0,
    session: 0,
    turns: [],
    hotkeys: { screenshot: ["Shift Shift"], toggleWindow: ["CommandOrControl+\\"], nextModel: ["CommandOrControl+'"], openSettings: ["CommandOrControl+;"], doubleTapMs: 300 },
    notices: [],
    settingsPath: "~/Library/Application Support/phoneai/settings.json",
  };

  const snapshot = () => structuredClone(state);
  const push = () => emit({ type: "state", state: snapshot() });
  const later = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));
  const label = () => state.models[state.modelIndex]!.label;

  function capture(answer: string, fail = false) {
    const turn: Turn = { id: crypto.randomUUID(), model: label(), status: "capturing", text: "", reasoning: "", startedAt: Date.now() };
    state.turns.push(turn);
    push();
    later(500, () => {
      turn.thumb = THUMB;
      if (fail) {
        turn.status = "error";
        turn.error = "AI Gateway rejected the API key. Check it in settings.json.";
        turn.endedAt = Date.now();
        return push();
      }
      turn.status = "thinking";
      push();
      later(1400, () => {
        turn.status = "streaming";
        turn.firstTokenAt = Date.now();
        push();
        const words = answer.split(/(?<=\s)/);
        let i = 0;
        const tick = () => {
          const chunk = words.slice(i, i + 3).join("");
          i += 3;
          turn.text += chunk;
          emit({ type: "delta", turnId: turn.id, text: chunk });
          if (i < words.length) later(45, tick);
          else {
            turn.status = "done";
            turn.endedAt = Date.now();
            push();
          }
        };
        tick();
      });
    });
  }

  function nextModel() {
    timers.forEach(clearTimeout);
    timers = [];
    state.turns = [];
    state.session++;
    state.modelIndex = (state.modelIndex + 1) % state.models.length;
    push();
  }

  window.addEventListener("keydown", (e) => {
    if (state.settingsOpen) return;
    if (e.key === "s") {
      state.settingsOpen = true;
      push();
    }
    if (e.key === "c") capture(state.turns.length % 2 ? SECOND : ANSWER);
    if (e.key === "m") nextModel();
    if (e.key === "e") capture("", true);
    if (e.key === "n") {
      showNotices = !showNotices;
      state.notices = showNotices
        ? [
            { kind: "warning", text: "Double-tap hotkeys need Input Monitoring. Turn it on for phoneai in System Settings.", action: "openInputMonitoring" },
            { kind: "error", text: "Add your AI Gateway API key to settings.json (apiKeys.gateway).", action: "openSettingsFile" },
          ]
        : [];
      push();
    }
  });
  if (!new URLSearchParams(location.search).has("empty")) later(600, () => capture(ANSWER));

  return {
    getState: async () => snapshot(),
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setInteractive() {},
    runAction(action) {
      if (action === "openSettings") {
        state.settingsOpen = true;
        push();
      } else console.log("action", action);
    },
    getSettings: async () => structuredClone(settings),
    async saveSettings(next) {
      settings = structuredClone(next);
      state.models = settings.models.map((m) => ({ id: m.id, label: m.label || m.id }));
      state.modelIndex = Math.min(state.modelIndex, state.models.length - 1);
      state.hotkeys = settings.hotkeys;
      state.stackAnswers = settings.window.stackAnswers;
      push();
      return { settings: structuredClone(settings), problems: [] };
    },
    closeSettings() {
      state.settingsOpen = false;
      push();
    },
    setEditing() {},
    copyText(text) {
      void navigator.clipboard?.writeText(text);
    },
  };
}
