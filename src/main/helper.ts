import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { DoubleTapKey } from "../shared/hotkeys";

export type HelperStatus = {
  /** Input Monitoring is granted (needed to see double taps). */
  input: boolean;
  /** Screen Recording is granted. */
  screen: boolean;
  /** The double-tap watcher is running. */
  tap: boolean;
  /** The double-tap watcher was asked for. */
  keys: boolean;
};

export type Shot = { path: string; width: number; height: number };

export class CaptureError extends Error {
  constructor(
    message: string,
    readonly code: "screenPermission" | "capture" | "helper",
  ) {
    super(message);
  }
}

type Pending = { resolve(shot: Shot): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
export type HelperOptions = { tapKeys: DoubleTapKey[]; doubleTapMs: number };

type HelperEvents = {
  doubleTap: [key: DoubleTapKey];
  status: [HelperStatus];
};

/**
 * Runs the Swift helper (double-tap watcher + ScreenCaptureKit capture) and speaks
 * its line-delimited JSON. Restarts it if it dies.
 */
export class Helper extends EventEmitter<HelperEvents> {
  status: HelperStatus = { input: false, screen: false, tap: false, keys: false };
  #proc?: ChildProcessWithoutNullStreams;
  #pending = new Map<string, Pending>();
  #frontmost = new Map<string, (pid: number | null) => void>();
  #buffer = "";
  #options?: HelperOptions;
  #stopping = false;
  #restarts = 0;

  constructor(readonly binary: string) {
    super();
  }

  start(options: HelperOptions) {
    this.#options = options;
    this.#stopping = false;
    const args = ["--double-tap", options.tapKeys.join(","), "--double-tap-ms", String(options.doubleTapMs)];

    const proc = spawn(this.binary, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.#proc = proc;
    this.#buffer = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => this.#read(chunk));
    proc.stderr.on("data", (chunk: Buffer) => console.error(`[helper] ${chunk.toString().trim()}`));
    proc.on("error", (error) => console.error(`[helper] failed to start: ${error.message}`));
    proc.on("exit", (code, signal) => {
      if (this.#proc !== proc) return;
      this.#proc = undefined;
      this.#failAll(new CaptureError("The capture helper stopped", "helper"));
      if (this.#stopping) return;
      console.error(`[helper] exited (${signal ?? code}); restarting`);
      // Back off if it keeps crashing.
      const delay = Math.min(30_000, 1000 * 2 ** this.#restarts++);
      setTimeout(() => !this.#stopping && this.#options && this.start(this.#options), delay);
    });
  }

  /** Restart with new options, e.g. after the double-tap hotkeys change. */
  restart(options: HelperOptions) {
    this.stop();
    this.start(options);
  }

  /** Restarts and resolves once the new process has reported in (or after `timeoutMs`). */
  restartAndWait(timeoutMs = 3000) {
    const options = this.#options;
    if (!options) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.off("status", done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.restart(options);
      this.on("status", done);
    });
  }

  stop() {
    this.#stopping = true;
    const proc = this.#proc;
    this.#proc = undefined;
    this.#failAll(new CaptureError("The capture helper stopped", "helper"));
    if (proc) {
      proc.stdin.end();
      proc.kill();
    }
  }

  /** Captures a display to a PNG at `path`, leaving out the windows of process `excludePid`. */
  capture(request: { displayId: number; excludePid: number; path: string }): Promise<Shot> {
    const proc = this.#proc;
    if (!proc) return Promise.reject(new CaptureError("The capture helper isn't running", "helper"));
    const id = randomUUID();
    return new Promise<Shot>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new CaptureError("The screenshot took too long", "capture"));
      }, 15_000);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send({ cmd: "capture", id, ...request });
    });
  }

  /** The app in front right now, so focus can go back to it later. */
  frontmost(): Promise<number | null> {
    if (!this.#proc) return Promise.resolve(null);
    const id = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => done(null), 500);
      const done = (pid: number | null) => {
        clearTimeout(timer);
        this.#frontmost.delete(id);
        resolve(pid);
      };
      this.#frontmost.set(id, done);
      this.#send({ cmd: "frontmost", id });
    });
  }

  activate(pid: number) {
    this.#send({ cmd: "activate", pid });
  }

  requestPermissions() {
    this.#send({ cmd: "requestPermissions" });
  }

  refreshPermissions() {
    this.#send({ cmd: "permissions" });
  }

  #send(message: object) {
    this.#proc?.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #read(chunk: string) {
    this.#buffer += chunk;
    let newline: number;
    while ((newline = this.#buffer.indexOf("\n")) !== -1) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line) continue;
      try {
        this.#handle(JSON.parse(line));
      } catch {
        console.error(`[helper] unreadable line: ${line.slice(0, 200)}`);
      }
    }
  }

  #handle(message: Record<string, unknown>) {
    switch (message.type) {
      case "ready":
        this.#restarts = 0;
        this.#setStatus({ input: !!message.input, screen: !!message.screen, tap: !!message.tap, keys: !!message.keys });
        break;
      case "permissions":
        this.#setStatus({ ...this.status, input: !!message.input, screen: !!message.screen, tap: !!message.tap });
        break;
      case "tap":
        this.#setStatus({ ...this.status, tap: !!message.active, input: this.status.input || !!message.active });
        break;
      case "doubleTap":
        if (typeof message.key === "string") this.emit("doubleTap", message.key as DoubleTapKey);
        break;
      case "captured": {
        const pending = this.#take(message.id);
        if (pending) {
          this.#setStatus({ ...this.status, screen: true });
          pending.resolve({ path: String(message.path), width: Number(message.width), height: Number(message.height) });
        }
        break;
      }
      case "error": {
        const pending = this.#take(message.id);
        const code = message.code === "screenPermission" ? "screenPermission" : "capture";
        if (code === "screenPermission") this.#setStatus({ ...this.status, screen: false });
        pending?.reject(new CaptureError(String(message.message ?? "The screenshot failed"), code));
        break;
      }
      case "frontmost":
        this.#frontmost.get(String(message.id))?.(Number(message.pid) || null);
        break;
      case "log":
        console.log(`[helper] ${message.message}`);
        break;
    }
  }

  #take(id: unknown) {
    const pending = typeof id === "string" ? this.#pending.get(id) : undefined;
    if (!pending) return undefined;
    clearTimeout(pending.timer);
    this.#pending.delete(id as string);
    return pending;
  }

  #failAll(error: Error) {
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.#pending.delete(id);
    }
  }

  #setStatus(status: HelperStatus) {
    this.status = status;
    this.emit("status", status);
  }
}
