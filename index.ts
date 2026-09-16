import { GlobalKeyboardListener } from "node-global-key-listener";
import { $ } from "bun";

const DOUBLE_TAP_WINDOW = 300; // ms between two shift presses
let lastShiftTime = 0;

const listener = new GlobalKeyboardListener();

listener.addListener((event) => {
  if (event.state !== "DOWN") return;
  if (event.name !== "LEFT SHIFT" && event.name !== "RIGHT SHIFT") return;

  const now = Date.now();
  const delta = now - lastShiftTime;

  if (delta > 0 && delta < DOUBLE_TAP_WINDOW) {
    lastShiftTime = 0;
    capture();
  } else {
    lastShiftTime = now;
  }
});

async function capture() {
  try {
    // -c = copy to clipboard, -x = no sound
    await $`screencapture -cx`.quiet();
  } catch {
    // fail silently — totally invisible
  }
}

// Keep the process alive
setInterval(() => {}, 1 << 30);
