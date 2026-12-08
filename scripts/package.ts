// Packs dist/ and the Swift helper into phoneai.app (in the repo root), ad-hoc signed.
// Run `bun run package` (it builds first), or ./build.sh to also install it as a login agent.
import { packager } from "@electron/packager";
import { $ } from "bun";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
process.chdir(root);
for (const needed of ["dist/main.js", "dist/preload.cjs", "dist/renderer/index.html", "build/phoneai-helper"]) {
  if (!existsSync(needed)) throw new Error(`${needed} is missing: run \`bun run build\` first`);
}

const arch = process.arch === "arm64" ? "arm64" : "x64";
const [outDir] = await packager({
  dir: root,
  name: "phoneai",
  out: "out",
  overwrite: true,
  platform: "darwin",
  arch,
  appBundleId: "com.phoneai.app",
  asar: true,
  prune: false,
  quiet: true,
  // Everything is bundled into dist/; the app needs nothing else from the repo.
  ignore: (path) => path !== "" && !/^\/(dist|package\.json)(\/|$)/.test(path),
  extraResource: ["build/phoneai-helper"],
  // An agent app: no Dock icon, no Cmd-Tab entry, no menu bar.
  extendInfo: { LSUIElement: true },
});

const built = join(outDir!, "phoneai.app");
const app = join(root, "phoneai.app");
rmSync(app, { recursive: true, force: true });
renameSync(built, app);
rmSync("out", { recursive: true, force: true });

// Packaging edits the bundle, which breaks Electron's signature; macOS won't run it unsigned.
// With the local "phoneai Local Signing" certificate, every build has the same signing identity, so
// Screen Recording and Input Monitoring stay granted across rebuilds. Without it, sign ad hoc
// (macOS then treats each build as a new app and asks again).
const IDENTITY = "phoneai Local Signing";
const identities = await $`security find-identity -p codesigning`.quiet().nothrow().text();
const hash = identities.split("\n").find((line) => line.includes(`"${IDENTITY}"`))?.match(/\b[0-9A-F]{40}\b/)?.[0];
await $`codesign --force --sign ${hash ?? "-"} ${join(app, "Contents/Resources/phoneai-helper")}`.quiet();
await $`codesign --force --deep --sign ${hash ?? "-"} ${app}`.quiet();
console.log(`built ${app} (${hash ? `signed with "${IDENTITY}"` : "signed ad hoc"})`);
