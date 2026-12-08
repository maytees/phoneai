import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/cn";
import { ArrowUpRight, Plus, Warning } from "@/lib/icons";
import { ease, spring } from "@/lib/motion";
import { isClaude, REASONING_LEVELS, type HotkeyAction, type Settings } from "../shared/settings";
import { bridge } from "./store";

/* ------------------------------------------------------------------ */
/* Rows: every setting is one row; the keyboard moves between them.    */
/* ------------------------------------------------------------------ */

type Base = { id: string; label: string; hint?: string; model?: number };
type Row =
  | (Base & { kind: "text"; value: string; multiline?: boolean; secret?: boolean; placeholder?: string; commit(value: string): Settings })
  | (Base & { kind: "number"; value: number | undefined; placeholder?: string; commit(value: number | undefined): Settings })
  | (Base & { kind: "toggle"; value: boolean; commit(value: boolean): Settings })
  | (Base & { kind: "select"; value: string; options: readonly string[]; commit(value: string): Settings })
  | (Base & { kind: "action"; detail: string; run(): void })
  | (Base & { kind: "group" });

const TABS = [
  { id: "general", label: "General" },
  { id: "models", label: "Models" },
  { id: "hotkeys", label: "Hotkeys" },
  { id: "keys", label: "API keys" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** A copy of the settings with one change applied. */
function edit(settings: Settings, change: (draft: Settings) => void): Settings {
  const draft = structuredClone(settings);
  change(draft);
  return draft;
}

const HOTKEY_ROWS: { action: HotkeyAction; label: string }[] = [
  { action: "screenshot", label: "Screenshot" },
  { action: "toggleWindow", label: "Show / hide" },
  { action: "nextModel", label: "Next model" },
  { action: "openSettings", label: "Settings" },
];

/** Bindings are comma separated; a comma right after "+" is the comma key ("CommandOrControl+,"). */
const splitBindings = (value: string) => value.split(/(?<!\+)\s*,\s*/).map((b) => b.trim()).filter(Boolean);

function rowsFor(tab: Tab, s: Settings, addModel: () => void): Row[] {
  switch (tab) {
    case "general":
      return [
        { kind: "text", id: "prompt", label: "Prompt", hint: "Sent with every screenshot", value: s.prompt, commit: (v) => edit(s, (d) => void (d.prompt = v)) },
        { kind: "text", id: "instructions", label: "Instructions", hint: "The system prompt", multiline: true, value: s.instructions, commit: (v) => edit(s, (d) => void (d.instructions = v)) },
        { kind: "toggle", id: "save", label: "Save screenshots", value: s.screenshots.save, commit: (v) => edit(s, (d) => void (d.screenshots.save = v)) },
        { kind: "text", id: "folder", label: "Folder", value: s.screenshots.folder, commit: (v) => edit(s, (d) => void (d.screenshots.folder = v)) },
        { kind: "toggle", id: "clipboard", label: "Copy to clipboard", value: s.screenshots.copyToClipboard, commit: (v) => edit(s, (d) => void (d.screenshots.copyToClipboard = v)) },
        { kind: "toggle", id: "showOnCapture", label: "Show panel on capture", value: s.window.showOnCapture, commit: (v) => edit(s, (d) => void (d.window.showOnCapture = v)) },
        { kind: "toggle", id: "stackAnswers", label: "Stack answers", hint: "Keep earlier answers above the newest", value: s.window.stackAnswers, commit: (v) => edit(s, (d) => void (d.window.stackAnswers = v)) },
        { kind: "action", id: "file", label: "settings.json", detail: "Open in your editor", run: () => bridge.runAction("openSettingsFile") },
      ];
    case "models":
      return [
        ...s.models.flatMap((m, i): Row[] => {
          const set = (change: (model: Settings["models"][number]) => void) => edit(s, (d) => change(d.models[i]!));
          const rows: Row[] = [
            { kind: "group", id: `m${i}`, label: m.label || m.id || "New model", model: i },
            { kind: "text", id: `m${i}-label`, label: "Name", model: i, value: m.label ?? "", placeholder: "Shown in the panel", commit: (v) => set((x) => void (x.label = v || undefined)) },
            { kind: "text", id: `m${i}-id`, label: "Model id", hint: m.id.startsWith("claude-code:") ? "Your Claude subscription" : undefined, model: i, value: m.id, placeholder: "claude-code:opus, or a gateway id like anthropic/claude-opus-5.5", commit: (v) => set((x) => void (x.id = v)) },
            { kind: "select", id: `m${i}-reasoning`, label: "Reasoning", model: i, value: m.reasoning ?? "provider-default", options: REASONING_LEVELS, commit: (v) => set((x) => void (x.reasoning = v as typeof x.reasoning)) },
            { kind: "number", id: `m${i}-max`, label: "Max output tokens", model: i, value: m.maxOutputTokens, placeholder: "Model default", commit: (v) => set((x) => void (x.maxOutputTokens = v)) },
          ];
          if (isClaude(m.id)) {
            rows.push({
              kind: "toggle",
              id: `m${i}-fallbacks`,
              label: "Fallbacks",
              hint: "Another model answers if a safety filter declines",
              model: i,
              value: m.providerOptions?.anthropic?.fallbacks !== undefined,
              commit: (on) =>
                set((x) => {
                  const anthropic = { ...x.providerOptions?.anthropic };
                  if (on) anthropic.fallbacks = "default";
                  else delete anthropic.fallbacks;
                  x.providerOptions = { ...x.providerOptions, anthropic };
                }),
            });
          }
          return rows;
        }),
        { kind: "action", id: "add-model", label: "Add model", detail: "o", run: addModel },
      ];
    case "hotkeys":
      return [
        ...HOTKEY_ROWS.map(({ action, label }): Row => ({
          kind: "text",
          id: `hk-${action}`,
          label,
          value: s.hotkeys[action].join(", "),
          placeholder: "Off",
          commit: (v) => edit(s, (d) => void (d.hotkeys[action] = splitBindings(v))),
        })),
        { kind: "number", id: "hk-ms", label: "Double-tap window", hint: "Milliseconds between the two taps", value: s.hotkeys.doubleTapMs, commit: (v) => edit(s, (d) => void (d.hotkeys.doubleTapMs = v ?? 300)) },
      ];
    case "keys":
      return (["gateway", "anthropic", "openai", "google"] as const).map((provider): Row => ({
        kind: "text",
        id: `key-${provider}`,
        label: { gateway: "AI Gateway", anthropic: "Anthropic", openai: "OpenAI", google: "Google" }[provider],
        secret: true,
        value: s.apiKeys[provider],
        placeholder: provider === "gateway" ? "vck_…" : "Only for direct provider ids",
        commit: (v) => edit(s, (d) => void (d.apiKeys[provider] = v.trim())),
      }));
  }
}

const mask = (key: string) => (key.length > 10 ? `${key.slice(0, 4)}${"•".repeat(8)}${key.slice(-4)}` : "•".repeat(key.length));

/* ------------------------------------------------------------------ */
/* The view                                                            */
/* ------------------------------------------------------------------ */

export function SettingsView() {
  const reduce = useReducedMotion();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [tabIndex, setTabIndex] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());
  const lastD = useRef(0);

  useEffect(() => {
    void bridge.getSettings().then(setSettings);
    // Keys belong to the rows, not to whichever button opened the view.
    (document.activeElement as HTMLElement | null)?.blur();
  }, []);

  const tab = TABS[tabIndex]!.id;

  /** Saves, then shows the settings as stored. A model still waiting for its id stays local until it has one. */
  const save = useCallback(async (next: Settings) => {
    setSettings(next);
    const pending = next.models.some((m) => !m.id.trim());
    const result = await bridge.saveSettings({ ...next, models: next.models.filter((m) => m.id.trim()) });
    if (!result) return;
    setProblems(result.problems);
    if (!pending) setSettings(result.settings);
  }, []);

  const addModel = useCallback(() => {
    if (!settings) return;
    const next = edit(settings, (d) => void d.models.push({ id: "", label: "", reasoning: "low" }));
    setSettings(next);
    // Straight into typing the new model's id.
    const index = next.models.length - 1;
    const rows = rowsFor("models", next, () => {}).filter((r) => r.kind !== "group");
    setCursor(rows.findIndex((r) => r.id === `m${index}-id`));
    setEditing(`m${index}-id`);
    bridge.setEditing(true);
  }, [settings]);

  const rows = settings ? rowsFor(tab, settings, addModel) : [];
  const selectable = rows.filter((r) => r.kind !== "group");
  const current = selectable[Math.min(cursor, selectable.length - 1)];

  // Keep the cursor on a row, and that row in view.
  useEffect(() => {
    if (cursor > selectable.length - 1) setCursor(Math.max(0, selectable.length - 1));
  }, [cursor, selectable.length]);
  useLayoutEffect(() => {
    if (current) rowRefs.current.get(current.id)?.scrollIntoView({ block: "nearest" });
  }, [current?.id, tabIndex]);

  const flash = (text: string) => {
    setNotice(text);
    setTimeout(() => setNotice((n) => (n === text ? null : n)), 2200);
  };

  const activate = useCallback(
    (row: Row | undefined) => {
      if (!row || !settings) return;
      switch (row.kind) {
        case "text":
        case "number":
          setEditing(row.id);
          bridge.setEditing(true);
          break;
        case "toggle":
          void save(row.commit(!row.value));
          break;
        case "select": {
          const i = row.options.indexOf(row.value);
          void save(row.commit(row.options[(i + 1) % row.options.length]!));
          break;
        }
        case "action":
          row.run();
          break;
      }
    },
    [save, settings],
  );

  const finishEditing = useCallback(
    (row: Row, raw: string | null) => {
      setEditing(null);
      bridge.setEditing(false);
      if (raw === null || !settings) return;
      if (row.kind === "text" && raw !== row.value) void save(row.commit(raw));
      if (row.kind === "number") {
        const value = raw.trim() === "" ? undefined : Number(raw);
        if (value === undefined || (Number.isFinite(value) && value > 0)) {
          if (value !== row.value) void save(row.commit(value === undefined ? undefined : Math.round(value)));
        } else flash("That needs to be a positive number.");
      }
    },
    [save, settings],
  );

  // Vim-style keys while nothing is being typed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing || e.metaKey || e.ctrlKey || e.altKey) return;
      const move = (delta: number) => setCursor((c) => Math.max(0, Math.min(selectable.length - 1, c + delta)));
      const toTab = (i: number) => {
        setTabIndex((i + TABS.length) % TABS.length);
        setCursor(0);
      };
      switch (e.key) {
        case "j":
        case "ArrowDown":
          move(1);
          break;
        case "k":
        case "ArrowUp":
          move(-1);
          break;
        case "h":
        case "ArrowLeft":
          toTab(tabIndex - 1);
          break;
        case "l":
        case "ArrowRight":
        case "Tab":
          toTab(tabIndex + (e.shiftKey ? -1 : 1));
          break;
        case "g":
          setCursor(0);
          break;
        case "G":
          setCursor(selectable.length - 1);
          break;
        case "i":
        case "Enter":
        case " ":
          activate(current);
          break;
        case "o":
          if (tab !== "models") toTab(1);
          addModel();
          break;
        case "d": {
          const now = Date.now();
          if (now - lastD.current < 600 && current?.model !== undefined && settings) {
            lastD.current = 0;
            if (settings.models.length === 1) flash("Keep at least one model.");
            else {
              const gone = settings.models[current.model];
              void save(edit(settings, (d) => void d.models.splice(current.model!, 1)));
              flash(`Removed ${gone?.label || gone?.id || "the model"}.`);
            }
          } else lastD.current = now;
          break;
        }
        case "1":
        case "2":
        case "3":
        case "4":
          toTab(Number(e.key) - 1);
          break;
        case "Escape":
        case "q":
          bridge.closeSettings();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activate, addModel, current, editing, save, selectable.length, settings, tab, tabIndex]);

  if (!settings) return null;

  return (
    <div className="flex flex-col border-t border-line">
      <nav aria-label="Settings sections" className="flex items-center gap-1 px-3 pt-2.5 pb-2">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTabIndex(i);
              setCursor(0);
            }}
            className={cn(
              "relative h-7 rounded-md px-2.5 text-[12.5px] font-medium transition-colors duration-150",
              i === tabIndex ? "text-fg" : "text-fg-3 hover:text-fg-2",
            )}
          >
            {i === tabIndex && <motion.span layoutId="settings-tab" transition={reduce ? { duration: 0 } : spring.snappy} className="absolute inset-0 rounded-md bg-fg/[0.07]" />}
            <span className="relative">{t.label}</span>
          </button>
        ))}
      </nav>

      <AnimatePresence initial={false}>
        {(problems.length > 0 || notice) && (
          <motion.p
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2, ease: ease.out }}
            className="flex items-start gap-2 px-4 pb-2 text-[12px] leading-[17px] text-warning"
          >
            <Warning size={13} className="mt-0.5 shrink-0" />
            {notice ?? problems.join(". ")}
          </motion.p>
        )}
      </AnimatePresence>

      <ScrollArea fade={["top", "bottom"]} aria-label="Settings" className="max-h-[calc(100vh-190px)]" contentClassName="px-2 pb-2">
        <motion.ul key={tab} initial={reduce ? false : { opacity: 0, x: 6 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.2, ease: ease.out }} className="flex flex-col">
          {rows.map((row) => {
            if (row.kind === "group") {
              return (
                <li key={row.id} className="px-2 pt-3 pb-1 text-2xs font-medium uppercase tracking-[0.08em] text-fg-4 first:pt-1">
                  {row.label}
                </li>
              );
            }
            const index = selectable.indexOf(row);
            const active = row === current;
            return (
              <li
                key={row.id}
                ref={(el) => {
                  if (el) rowRefs.current.set(row.id, el);
                  else rowRefs.current.delete(row.id);
                }}
                onClick={() => {
                  setCursor(index);
                  if (editing !== row.id) activate(row);
                }}
                className="relative flex min-h-9 items-start gap-3 rounded-lg px-2 py-[7px]"
              >
                {active && (
                  <motion.span
                    layoutId="settings-row"
                    transition={reduce ? { duration: 0 } : spring.follow}
                    className={cn("absolute inset-0 rounded-lg", editing === row.id ? "bg-fg/[0.06] ring-1 ring-line-2" : "bg-fg/[0.045]")}
                  />
                )}
                <div className="relative w-[136px] shrink-0 pt-[3px]">
                  <div className={cn("text-[12.5px] leading-4", active ? "text-fg" : "text-fg-2")}>{row.label}</div>
                  {row.hint && <div className="mt-0.5 text-[11px] leading-[14px] text-fg-4">{row.hint}</div>}
                </div>
                <div className="relative min-w-0 flex-1">
                  <RowValue row={row} editing={editing === row.id} onDone={(raw) => finishEditing(row, raw)} />
                </div>
              </li>
            );
          })}
        </motion.ul>
      </ScrollArea>

      <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-4 py-2 text-[11px] text-fg-4">
        {editing ? (
          <>
            <Legend keys="esc">save</Legend>
            <Legend keys="enter">{rows.find((r) => r.id === editing && r.kind === "text" && r.multiline) ? "new line" : "save"}</Legend>
            {rows.find((r) => r.id === editing && r.kind === "text" && r.multiline) && <Legend keys="⌘ enter">save</Legend>}
          </>
        ) : (
          <>
            <Legend keys="j k">move</Legend>
            <Legend keys="h l">section</Legend>
            <Legend keys="i">edit</Legend>
            {tab === "models" && <Legend keys="o">add</Legend>}
            {tab === "models" && <Legend keys="dd">delete</Legend>}
            <Legend keys="esc">close</Legend>
          </>
        )}
      </footer>
    </div>
  );
}

function Legend({ keys, children }: { keys: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <kbd className="rounded-[4px] border border-line-2 bg-fg/[0.035] px-1 font-mono text-[10.5px] leading-[15px] text-fg-3">{keys}</kbd>
      {children}
    </span>
  );
}

function RowValue({ row, editing, onDone }: { row: Row; editing: boolean; onDone(raw: string | null): void }) {
  switch (row.kind) {
    case "text":
    case "number": {
      const value = row.value === undefined ? "" : String(row.value);
      if (editing) return <Editor row={row} initial={value} onDone={onDone} />;
      if (!value) return <span className="block pt-[3px] text-[12.5px] leading-4 text-fg-4">{row.placeholder ?? "Empty"}</span>;
      const shown = row.kind === "text" && row.secret ? mask(value) : value;
      return (
        <span
          className={cn(
            "block pt-[3px] text-[12.5px] leading-[18px] text-fg [overflow-wrap:anywhere]",
            row.kind === "text" && row.multiline ? "line-clamp-3 whitespace-pre-wrap text-fg-2" : "truncate",
            (row.kind === "number" || (row.kind === "text" && (row.secret || row.id.startsWith("hk-") || row.id.endsWith("-id")))) && "font-mono text-[12px]",
          )}
        >
          {shown}
        </span>
      );
    }
    case "toggle":
      return (
        <span className="flex h-[22px] items-center">
          <span className={cn("relative h-4 w-7 rounded-full transition-colors duration-200", row.value ? "bg-success" : "bg-fg-4")}>
            <motion.span layout transition={spring.snappy} className={cn("absolute top-0.5 size-3 rounded-full bg-white shadow-sm", row.value ? "right-0.5" : "left-0.5")} />
          </span>
        </span>
      );
    case "select":
      return (
        <span className="flex h-[22px] items-center gap-1.5 font-mono text-[12px] text-fg">
          {row.value}
          <span className="text-fg-4">↵ next</span>
        </span>
      );
    case "action":
      return (
        <span className="flex h-[22px] items-center gap-1 text-[12.5px] text-fg-2">
          {row.id === "add-model" ? <Plus size={13} /> : null}
          {row.detail === "o" ? "New model below" : row.detail}
          {row.id === "file" && <ArrowUpRight size={12} className="text-fg-3" />}
        </span>
      );
    case "group":
      return null;
  }
}

/** A text box that commits on Esc, Enter (or ⌘Enter in a multi-line box) and when it loses focus. */
function Editor({ row, initial, onDone }: { row: Row; initial: string; onDone(raw: string | null): void }) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const done = useRef(false);
  const finish = (raw: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(raw);
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const multiline = row.kind === "text" && row.multiline;
  const props = {
    ref,
    defaultValue: initial,
    spellCheck: false,
    placeholder: row.kind === "text" || row.kind === "number" ? row.placeholder : undefined,
    onBlur: () => finish(ref.current?.value ?? null),
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape" || (e.key === "Enter" && (!multiline || e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        finish(ref.current?.value ?? null);
      }
    },
    className: cn(
      "w-full resize-none rounded-md border border-line-2 bg-page px-2 py-1 text-[12.5px] leading-[18px] text-fg outline-none select-text",
      "focus:border-fg-4",
      (row.kind === "number" || (row.kind === "text" && (row.secret || row.id.startsWith("hk-") || row.id.endsWith("-id")))) && "font-mono text-[12px]",
    ),
  };
  return multiline ? <textarea rows={9} {...props} /> : <input inputMode={row.kind === "number" ? "numeric" : undefined} {...props} />;
}
