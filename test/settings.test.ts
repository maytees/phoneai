import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, doubleTapKeys, modelLabel, normalizeSettings, SettingsStore } from "../src/main/settings";

describe("normalizeSettings", () => {
  test("an empty object gets every default", () => {
    const { settings, problems } = normalizeSettings({});
    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(problems).toEqual([]);
  });

  test("keeps what's valid and reports what isn't", () => {
    const { settings, problems } = normalizeSettings({
      models: ["openai:gpt-6.2-astra", { id: "anthropic:claude-haiku-5-5", reasoning: "turbo" }, { label: "no id" }],
      hotkeys: { toggleWindow: null, doubleTapMs: 5000 },
    });
    expect(settings.models.map((m) => m.id)).toEqual(["openai:gpt-6.2-astra", "anthropic:claude-haiku-5-5"]);
    expect(settings.models[1]!.reasoning).toBeUndefined();
    expect(settings.hotkeys.toggleWindow).toEqual([]);
    expect(settings.hotkeys.nextModel).toEqual(DEFAULT_SETTINGS.hotkeys.nextModel);
    expect(settings.hotkeys.doubleTapMs).toBe(1000);
    expect(problems).toHaveLength(2);
    expect(problems.join(" ")).toContain("models[1].reasoning");
    expect(problems.join(" ")).toContain('models[2] needs an "id"');
  });

  test("falls back to the default models when none are usable", () => {
    const { settings, problems } = normalizeSettings({ models: [] });
    expect(settings.models).toEqual(DEFAULT_SETTINGS.models);
    expect(problems[0]).toContain("No usable models");
  });

  test("hotkeys take one binding, a list, or null", () => {
    const { settings, problems } = normalizeSettings({
      hotkeys: { screenshot: ["Option Option", "CommandOrControl+Enter"], toggleWindow: "Control+Space", nextModel: [42] },
    });
    expect(settings.hotkeys.screenshot).toEqual(["Option Option", "CommandOrControl+Enter"]);
    expect(settings.hotkeys.toggleWindow).toEqual(["Control+Space"]);
    expect(settings.hotkeys.nextModel).toEqual([]);
    expect(problems[0]).toContain("hotkeys.nextModel");
    expect(doubleTapKeys(settings)).toEqual(["option"]);
    expect(doubleTapKeys(DEFAULT_SETTINGS)).toEqual(["shift"]);
  });

  test("labels default to the model name", () => {
    expect(modelLabel({ id: "gateway:openai/gpt-6.2-astra" })).toBe("gpt-6.2-astra");
    expect(modelLabel({ id: "anthropic:claude-opus-5-5", label: "Opus" })).toBe("Opus");
  });
});

describe("SettingsStore", () => {
  test("writes the defaults on first run, readable only by the user", () => {
    const path = join(mkdtempSync(join(tmpdir(), "phoneai-")), "settings.json");
    const store = new SettingsStore(path);
    const written = JSON.parse(readFileSync(path, "utf8"));
    // A single binding reads as a plain string in the file…
    expect(written.hotkeys.screenshot).toBe("Shift Shift");
    // …and reads back as the defaults.
    expect(normalizeSettings(written)).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(store.current.settings).toEqual(DEFAULT_SETTINGS);
  });

  test("reloads on save, and keeps the last good settings through a typo", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "phoneai-")), "settings.json");
    const store = new SettingsStore(path);
    const seen: string[][] = [];
    store.watch((next) => seen.push(next.problems));

    writeFileSync(path, JSON.stringify({ models: ["openai:gpt-6.2-astra"] }));
    await Bun.sleep(400);
    expect(store.current.settings.models.map((m) => m.id)).toEqual(["openai:gpt-6.2-astra"]);

    writeFileSync(path, "{ not json");
    await Bun.sleep(400);
    expect(store.current.settings.models.map((m) => m.id)).toEqual(["openai:gpt-6.2-astra"]);
    expect(store.current.problems[0]).toContain("isn't valid JSON");
    store.close();
  });
});
