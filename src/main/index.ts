import { app, clipboard, globalShortcut, ipcMain, net, protocol, shell, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { dirname, isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AppState, Notice, OverlayEvent } from "../shared/types";
import { checkSetup, SetupError } from "./ai";
import { Helper } from "./helper";
import { Session } from "./session";
import { parseDoubleTap, type DoubleTapKey } from "../shared/hotkeys";
import { doubleTapKeys, HOTKEY_ACTIONS, modelLabel, SettingsStore, type HotkeyAction, type Settings } from "./settings";
import { Overlay } from "./window";

const here = dirname(fileURLToPath(import.meta.url)); // dist/
const RENDERER_DIR = join(here, "renderer");
const PRELOAD = join(here, "preload.cjs");
const HELPER = app.isPackaged ? join(process.resourcesPath, "phoneai-helper") : join(here, "..", "build", "phoneai-helper");
const ORIGIN = "app://phoneai";

const PRIVACY_PANES = {
  openInputMonitoring: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
  openScreenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
} as const;

// The overlay is served from app://phoneai so it has a real origin (and the screenshot thumbnails a URL).
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(start, (error) => {
    console.error(error);
    app.exit(1);
  });
}

function start() {
  // No Dock icon and no Cmd-Tab entry. The packaged app also sets LSUIElement.
  app.dock?.hide();

  const store = new SettingsStore(join(app.getPath("userData"), "settings.json"));
  const helper = new Helper(HELPER);
  let helperReported = false;
  let hotkeyProblems: string[] = [];

  const session = new Session({
    settings: () => store.current.settings,
    helper,
    onChange: () => pushState(),
    onDelta: (turnId, text, reasoning) => send({ type: "delta", turnId, text, reasoning }),
    showOverlay: () => overlay.show(),
  });

  protocol.handle("app", (request) => serve(request, session));
  const overlay = new Overlay({
    preload: PRELOAD,
    url: `${ORIGIN}/index.html`,
    showInCapture: process.env.PHONEAI_SHOW_IN_CAPTURE === "1",
  });

  function send(event: OverlayEvent) {
    overlay.send("overlay:event", event);
  }

  function pushState() {
    send({ type: "state", state: buildState() });
  }

  function buildState(): AppState {
    const { settings } = store.current;
    const { turns, modelIndex, session: id } = session.snapshot();
    return {
      settingsOpen,
      stackAnswers: settings.window.stackAnswers,
      models: settings.models.map((m) => ({ id: m.id, label: modelLabel(m) })),
      modelIndex,
      session: id,
      turns,
      hotkeys: settings.hotkeys,
      notices: notices(),
      settingsPath: store.path,
    };
  }

  /** Whatever stands between the user and a working setup, in the order they'd fix it. */
  function notices(): Notice[] {
    const { settings, problems } = store.current;
    const list: Notice[] = [];
    const who = app.isPackaged ? app.getName() : "the terminal you started phoneai from";
    if (problems.length) list.push({ kind: "warning", text: problems.join(". "), action: "openSettings" });
    for (const text of hotkeyProblems) list.push({ kind: "warning", text, action: "openSettings" });
    try {
      checkSetup(session.currentModel().id, settings.apiKeys);
    } catch (error) {
      if (error instanceof SetupError) list.push({ kind: "error", text: error.message, action: "openSettings" });
    }
    if (helperReported && doubleTapKeys(settings).length && !helper.status.tap) {
      list.push({ kind: "warning", text: `Double-tap hotkeys need Input Monitoring. Turn it on for ${who} in System Settings.`, action: "openInputMonitoring" });
    }
    if (helperReported && !helper.status.screen) {
      list.push({ kind: "warning", text: `Screenshots need Screen Recording. Turn it on for ${who}, then reopen it.`, action: "openScreenRecording" });
    }
    return list;
  }

  // The settings view: while it's open the panel has the keyboard; closing it hands focus back.
  let settingsOpen = false;
  let editing = false;
  let previousApp: number | null = null;

  async function openSettings() {
    if (settingsOpen) return;
    previousApp = await helper.frontmost();
    settingsOpen = true;
    overlay.show();
    overlay.takeFocus();
    pushState();
  }

  function closeSettings() {
    if (!settingsOpen) return;
    settingsOpen = false;
    setEditing(false);
    overlay.release();
    // If phoneai itself ended up in front (you clicked the panel), give the front back too.
    if (previousApp && previousApp !== process.pid) helper.activate(previousApp);
    pushState();
  }

  /** Hotkeys pause while a field is being typed in, so typing can't fire them. */
  function setEditing(next: boolean) {
    if (editing === next) return;
    editing = next;
    if (editing) globalShortcut.unregisterAll();
    else registerHotkeys(store.current.settings);
  }

  const actions: Record<HotkeyAction, () => void> = {
    screenshot: () => {
      closeSettings();
      void session.capture();
    },
    toggleWindow: () => {
      if (settingsOpen) closeSettings();
      overlay.toggle();
    },
    nextModel: () => {
      session.nextModel();
      if (!overlay.visible) overlay.show();
    },
    openSettings: () => (settingsOpen ? closeSettings() : void openSettings()),
  };
  const ACTION_NAMES: Record<HotkeyAction, string> = {
    screenshot: "screenshot",
    toggleWindow: "show and hide",
    nextModel: "switch model",
    openSettings: "settings",
  };
  /** Which action each double-tapped modifier runs; the helper does the watching. */
  let tapActions = new Map<DoubleTapKey, HotkeyAction>();

  function registerHotkeys(settings: Settings) {
    globalShortcut.unregisterAll();
    if (editing) return;
    hotkeyProblems = [];
    tapActions = new Map();
    for (const action of HOTKEY_ACTIONS) {
      for (const binding of settings.hotkeys[action]) {
        const tap = parseDoubleTap(binding);
        if (tap) {
          if (tapActions.has(tap)) hotkeyProblems.push(`"${binding}" is bound twice. Each double tap can run one action.`);
          else tapActions.set(tap, action);
          continue;
        }
        try {
          if (!globalShortcut.register(binding, actions[action])) {
            hotkeyProblems.push(`${binding} (${ACTION_NAMES[action]}) is already used by another app. Pick another in settings.json.`);
          }
        } catch {
          hotkeyProblems.push(`"${binding}" (${ACTION_NAMES[action]}) isn't a shortcut Electron understands, or a double tap like "Shift Shift".`);
        }
      }
    }
  }

  // macOS asks for Input Monitoring when the double-tap watcher starts and for Screen Recording on the
  // first capture; the notices' buttons ask again (and open the right pane) if those were dismissed.
  const helperOptions = (settings: Settings) => ({
    tapKeys: doubleTapKeys(settings),
    doubleTapMs: settings.hotkeys.doubleTapMs,
  });

  helper.on("doubleTap", (key) => {
    const action = tapActions.get(key);
    if (action && !editing) actions[action]();
  });
  helper.on("status", () => {
    helperReported = true;
    pushState();
  });
  helper.start(helperOptions(store.current.settings));
  registerHotkeys(store.current.settings);

  // The store swaps in new settings before calling back, so keep the previous ones to diff against.
  let lastSettings = store.current.settings;
  store.watch((next) => {
    session.modelsChanged(lastSettings.models, next.settings.models);
    registerHotkeys(next.settings);
    const before = helperOptions(lastSettings);
    const after = helperOptions(next.settings);
    if (before.tapKeys.join() !== after.tapKeys.join() || before.doubleTapMs !== after.doubleTapMs) helper.restart(after);
    lastSettings = next.settings;
    pushState();
  });

  // Only the overlay page may talk to the main process.
  const fromOverlay = (event: IpcMainEvent | IpcMainInvokeEvent) => event.senderFrame?.url.startsWith(`${ORIGIN}/`) ?? false;

  ipcMain.handle("state:get", (event) => (fromOverlay(event) ? buildState() : undefined));
  ipcMain.on("overlay:interactive", (event, interactive: unknown) => {
    if (fromOverlay(event)) overlay.setInteractive(interactive === true);
  });
  ipcMain.on("overlay:copy", (event, text: unknown) => {
    if (fromOverlay(event) && typeof text === "string") clipboard.writeText(text).catch(() => {});
  });
  ipcMain.handle("settings:get", (event) => (fromOverlay(event) ? store.current.settings : undefined));
  ipcMain.handle("settings:save", (event, next: unknown) => {
    if (!fromOverlay(event) || typeof next !== "object" || next === null) return undefined;
    // Normalized on the way in: whatever the editor sends, the file only gets valid settings.
    return store.save(next as Settings);
  });
  ipcMain.on("settings:close", (event) => {
    if (fromOverlay(event)) closeSettings();
  });
  ipcMain.on("settings:editing", (event, value: unknown) => {
    if (fromOverlay(event)) setEditing(value === true);
  });
  ipcMain.on("overlay:action", (event, action: unknown) => {
    if (!fromOverlay(event)) return;
    if (action === "openSettings") void openSettings();
    else if (action === "openSettingsFile") void shell.openPath(store.path);
    else if (action === "openInputMonitoring" || action === "openScreenRecording") {
      helper.requestPermissions();
      void shell.openExternal(PRIVACY_PANES[action]);
    }
  });

  overlay.win.webContents.once("did-finish-load", () => overlay.show());
  // Opening the app again (it has no Dock icon to click) brings the panel back.
  app.on("second-instance", () => overlay.show());
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    session.close();
    helper.stop();
    store.close();
  });
}

// Keep running with no windows; the overlay hides rather than closes.
app.on("window-all-closed", () => {});

/** app://phoneai/… → the built overlay, plus screenshot thumbnails from memory. */
async function serve(request: Request, session: Session): Promise<Response> {
  const url = new URL(request.url);
  const shot = /^\/shots\/([\w-]+)\.jpg$/.exec(url.pathname);
  if (shot) {
    const thumb = session.thumb(shot[1]!);
    return thumb
      ? new Response(new Uint8Array(thumb), { headers: { "content-type": "image/jpeg", "cache-control": "no-store" } })
      : new Response(null, { status: 404 });
  }
  let path: string;
  try {
    path = normalize(join(RENDERER_DIR, decodeURIComponent(url.pathname)));
  } catch {
    return new Response(null, { status: 400 });
  }
  const inside = relative(RENDERER_DIR, path);
  if (inside.startsWith("..") || isAbsolute(inside)) return new Response(null, { status: 403 });
  return net.fetch(pathToFileURL(path).toString());
}
