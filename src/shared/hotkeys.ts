// Hotkey bindings from settings.json. A binding is either an Electron accelerator
// ("CommandOrControl+Shift+K") or a double tap of one modifier ("Shift Shift").

export type DoubleTapKey = "shift" | "command" | "option" | "control";

const TAP_KEYS: Record<string, DoubleTapKey> = {
  shift: "shift",
  command: "command",
  cmd: "command",
  option: "option",
  alt: "option",
  control: "control",
  ctrl: "control",
};

/** "Shift Shift" → "shift". Anything else (a normal shortcut) → null. */
export function parseDoubleTap(binding: string): DoubleTapKey | null {
  const parts = binding.trim().toLowerCase().split(/\s+/);
  if (parts.length !== 2) return null;
  const [a, b] = parts.map((p) => TAP_KEYS[p]);
  return a && a === b ? a : null;
}

export const TAP_GLYPH: Record<DoubleTapKey, string> = { shift: "⇧", command: "⌘", option: "⌥", control: "⌃" };

const NAMES: Record<string, string> = {
  commandorcontrol: "mod",
  cmdorctrl: "mod",
  command: "meta",
  cmd: "meta",
  super: "meta",
  meta: "meta",
  control: "ctrl",
  ctrl: "ctrl",
  alt: "alt",
  option: "alt",
  altgr: "alt",
  shift: "shift",
  return: "enter",
  enter: "enter",
  esc: "esc",
  escape: "esc",
  space: "space",
  tab: "tab",
  backspace: "backspace",
  delete: "delete",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
  plus: "+",
};

/** An Electron accelerator as the key names the Kbd component draws. */
export function acceleratorKeys(accelerator: string): string[] {
  // "Plus" names the + key, so a literal "+" only appears as a separator.
  return accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => NAMES[part.toLowerCase()] ?? part.toLowerCase());
}
