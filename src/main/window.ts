import { BrowserWindow, screen, shell } from "electron";

/** The window is a bit wider and taller than the card so its shadow has room; the rest is transparent and clicks pass through. */
const WIDTH = 640;
const MAX_HEIGHT = 860;
const TOP_GAP = 6;

/**
 * The floating panel. It never takes focus (so the app you're in keeps it),
 * floats over full-screen apps and every Space, stays out of the Dock and
 * Mission Control, and asks macOS to leave it out of screen capture.
 */
export class Overlay {
  readonly win: BrowserWindow;

  constructor(options: { preload: string; url: string; showInCapture: boolean }) {
    const area = screen.getPrimaryDisplay().workArea;
    this.win = new BrowserWindow({
      width: WIDTH,
      height: Math.min(MAX_HEIGHT, area.height - TOP_GAP),
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: area.y + TOP_GAP,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      // A non-activating panel: clicks land without pulling focus from the app underneath.
      type: "panel",
      focusable: false,
      acceptFirstMouse: true,
      hiddenInMissionControl: true,
      webPreferences: {
        preload: options.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });

    // NSWindowSharingNone: screen sharing and recording leave the window out.
    // PHONEAI_SHOW_IN_CAPTURE=1 turns it off, for taking screenshots of the overlay itself.
    this.win.setContentProtection(!options.showInCapture);
    this.win.setAlwaysOnTop(true, "screen-saver");
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    this.setInteractive(false);

    // Links in replies open in the browser, never inside the overlay.
    this.win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    this.win.webContents.on("will-navigate", (event) => event.preventDefault());
    void this.win.loadURL(options.url);
  }

  get visible() {
    return this.win.isVisible();
  }

  show() {
    this.#placeOnActiveDisplay();
    this.win.showInactive();
  }

  hide() {
    this.setInteractive(false);
    this.win.hide();
  }

  toggle() {
    if (this.visible) this.hide();
    else this.show();
  }

  /** For the settings view: the panel takes the keyboard until `release()`. */
  takeFocus() {
    // A non-activating panel takes the keyboard without bringing phoneai to the front,
    // so the app you were in stays active underneath.
    this.win.setFocusable(true);
    this.win.focus();
  }

  /** Back to never taking focus. Re-showing it without activation hands the keyboard back to the app underneath. */
  release() {
    const hadFocus = this.win.isFocused();
    this.win.setFocusable(false);
    if (hadFocus && this.win.isVisible()) {
      this.win.hide();
      this.win.showInactive();
    }
  }

  /** Transparent parts of the window pass clicks through until the pointer is over the card. */
  setInteractive(interactive: boolean) {
    if (interactive) this.win.setIgnoreMouseEvents(false);
    else this.win.setIgnoreMouseEvents(true, { forward: true });
  }

  send(channel: string, payload: unknown) {
    if (!this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  /** Top center of whichever display the pointer is on. */
  #placeOnActiveDisplay() {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const height = Math.min(MAX_HEIGHT, area.height - TOP_GAP);
    this.win.setBounds({
      x: Math.round(area.x + (area.width - WIDTH) / 2),
      y: area.y + TOP_GAP,
      width: WIDTH,
      height,
    });
  }
}
