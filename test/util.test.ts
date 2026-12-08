import { describe, expect, test } from "bun:test";
import { fitWithin, screenshotName } from "../src/main/util";
import { acceleratorKeys, parseDoubleTap } from "../src/shared/hotkeys";

describe("fitWithin", () => {
  test("a Retina screen is scaled to the model's limits", () => {
    const { width, height } = fitWithin(3024, 1964);
    expect(Math.max(width, height)).toBeLessThanOrEqual(2576);
    expect(width * height).toBeLessThanOrEqual(3_750_000);
    expect(width / height).toBeCloseTo(3024 / 1964, 2);
  });
  test("a 5K display is capped by its long edge and pixel count", () => {
    const { width, height } = fitWithin(5120, 2880);
    expect(width).toBeLessThanOrEqual(2576);
    expect(width * height).toBeLessThanOrEqual(3_750_000);
  });
  test("small images are left alone", () => {
    expect(fitWithin(1512, 982)).toEqual({ width: 1512, height: 982, scale: 1 });
  });
});

test("screenshot names match the old tool's", () => {
  expect(screenshotName(new Date(2026, 11, 7, 15, 59, 9))).toBe("screenshot_2026-12-07_15-59-09.png");
});

test("accelerators become Kbd keys", () => {
  expect(acceleratorKeys("CommandOrControl+\\")).toEqual(["mod", "\\"]);
  expect(acceleratorKeys("CmdOrCtrl+Shift+'")).toEqual(["mod", "shift", "'"]);
  expect(acceleratorKeys("Alt+Space")).toEqual(["alt", "space"]);
  expect(acceleratorKeys("Control+Plus")).toEqual(["ctrl", "+"]);
});

test("double taps are a modifier named twice", () => {
  expect(parseDoubleTap("Shift Shift")).toBe("shift");
  expect(parseDoubleTap("option  option")).toBe("option");
  expect(parseDoubleTap("Cmd Command")).toBe("command");
  expect(parseDoubleTap("Ctrl Ctrl")).toBe("control");
  expect(parseDoubleTap("Shift Option")).toBeNull();
  expect(parseDoubleTap("CommandOrControl+Enter")).toBeNull();
  expect(parseDoubleTap("Shift")).toBeNull();
});
