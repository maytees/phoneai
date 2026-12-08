// Small pure helpers, kept free of Electron so they can be tested with `bun test`.

/**
 * Size an image to send to a vision model: current Claude models read up to
 * 2576px on the long edge and about 3.75 megapixels, so anything larger only
 * costs upload time.
 */
export function fitWithin(width: number, height: number, maxEdge = 2576, maxPixels = 3_750_000) {
  const scale = Math.min(1, maxEdge / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)), scale };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The name the original tool used, so new screenshots sort with the old ones: screenshot_2026-12-07_15-59-19.png */
export function screenshotName(date: Date) {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return `screenshot_${day}_${time}.png`;
}
