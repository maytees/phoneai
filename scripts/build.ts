// Builds everything the app runs from:
//   build/phoneai-helper   the Swift helper (Shift watcher + screen capture)
//   dist/main.js           Electron main process (ESM; the AI SDK is ESM-only)
//   dist/preload.cjs       preload bridge (sandboxed preloads must be CommonJS)
//   dist/renderer/         the overlay page
import { $ } from "bun";
import tailwind from "bun-plugin-tailwind";
import { existsSync, rmSync, statSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
process.chdir(root);
const production = process.env.NODE_ENV !== "development";

async function helper() {
  const source = "native/helper.swift";
  const binary = "build/phoneai-helper";
  if (existsSync(binary) && statSync(binary).mtimeMs > statSync(source).mtimeMs) return;
  await $`mkdir -p build && swiftc -O ${source} -o ${binary}`;
  console.log(`built ${binary}`);
}

async function bundle(name: string, config: Parameters<typeof Bun.build>[0]) {
  const result = await Bun.build(config);
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    throw new Error(`${name} build failed`);
  }
  for (const output of result.outputs) {
    if (output.kind === "entry-point") console.log(`built ${output.path.replace(`${root}`, "")}`);
  }
}

rmSync("dist", { recursive: true, force: true });

await Promise.all([
  helper(),
  bundle("main", {
    entrypoints: ["src/main/index.ts"],
    outdir: "dist",
    naming: "main.js",
    target: "node",
    format: "esm",
    external: ["electron"],
    sourcemap: "linked",
  }),
  bundle("preload", {
    entrypoints: ["src/preload/index.ts"],
    outdir: "dist",
    naming: "preload.cjs",
    target: "node",
    format: "cjs",
    external: ["electron"],
  }),
  bundle("renderer", {
    entrypoints: ["src/renderer/index.html"],
    outdir: "dist/renderer",
    target: "browser",
    minify: production,
    sourcemap: production ? "none" : "linked",
    plugins: [tailwind],
    define: { "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development") },
  }),
]);
