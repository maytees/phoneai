import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimateHeight } from "@/components/ui/animate-height";
import { CopyButton } from "@/components/ui/copy-button";
import { IconSwap } from "@/components/ui/icon-swap";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ShimmerText } from "@/components/ui/shimmer-text";
import { Spinner } from "@/components/ui/spinner";
import { StreamingText, type StreamStatus } from "@/components/ui/streaming-text";
import { TextMorph } from "@/components/ui/text-morph";
import { cn } from "@/lib/cn";
import { Alert, ArrowUpRight, Info, Settings as SettingsIcon, Sparkle, Warning } from "@/lib/icons";
import { ease } from "@/lib/motion";
import { acceleratorKeys, parseDoubleTap, TAP_GLYPH } from "../shared/hotkeys";
import type { AppState, Notice, Turn } from "../shared/types";
import { SettingsView } from "./SettingsView";
import { bridge, useOverlayState } from "./store";

export function App() {
  const state = useOverlayState();
  return state ? <Panel state={state} /> : null;
}

function Panel({ state }: { state: AppState }) {
  const reduce = useReducedMotion();
  const last = state.turns[state.turns.length - 1];
  const busy = last?.status === "capturing" || last?.status === "thinking" || last?.status === "streaming";

  return (
    // The window is larger than the card so the shadow has room; everything outside the card lets clicks through.
    <div className="flex h-full items-start justify-center px-4 pt-1.5 pb-12">
      <motion.section
        aria-label="phoneai"
        initial={reduce ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.98, filter: "blur(4px)" }}
        animate={{ opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
        transition={{ duration: 0.36, ease: ease.out }}
        onMouseEnter={() => bridge.setInteractive(true)}
        onMouseLeave={() => bridge.setInteractive(false)}
        className="flex max-h-full w-full flex-col overflow-hidden rounded-[18px] border border-line-2 bg-page/[0.94] shadow-pop"
      >
        <Header state={state} busy={busy} failed={last?.status === "error"} />
        <Notices notices={state.notices} />
        {state.settingsOpen ? (
          <AnimateHeight className="min-h-0">
            <SettingsView />
          </AnimateHeight>
        ) : (
          <Conversation state={state} />
        )}
      </motion.section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Header: status, the model (morphing as you switch), and the keys.  */
/* ------------------------------------------------------------------ */

function Header({ state, busy, failed }: { state: AppState; busy: boolean; failed: boolean }) {
  const model = state.models[state.modelIndex] ?? state.models[0];
  const { hotkeys } = state;
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 pr-3 pl-4">
      <IconSwap
        size={16}
        value={failed ? "error" : busy ? "busy" : "idle"}
        label={failed ? "Last request failed" : busy ? "Working" : "Ready"}
        icons={{
          idle: <Sparkle size={16} className="text-fg-2" />,
          busy: <Spinner size={14} label="" className="text-fg-2" />,
          error: <Alert size={16} className="text-danger" />,
        }}
      />
      <div className="flex min-w-0 items-center gap-2.5">
        {model && <TextMorph className="text-[13.5px] font-medium tracking-[-0.01em] text-fg">{model.label}</TextMorph>}
        {state.models.length > 1 && <ModelDots count={state.models.length} index={state.modelIndex} />}
      </div>
      <div className="ml-auto flex items-center gap-1">
        {/* The first binding of each action; settings.json can hold more. */}
        {hotkeys.screenshot[0] && <Hint label="Ask" binding={hotkeys.screenshot[0]} />}
        {hotkeys.toggleWindow[0] && <Hint label="Hide" binding={hotkeys.toggleWindow[0]} />}
        {hotkeys.nextModel[0] && state.models.length > 1 && <Hint label="Model" binding={hotkeys.nextModel[0]} />}
        <button
          type="button"
          aria-label={state.settingsOpen ? "Close settings" : "Settings"}
          onClick={() => (state.settingsOpen ? bridge.closeSettings() : bridge.runAction("openSettings"))}
          className={cn(
            "ml-1 grid size-7 place-items-center rounded-md text-fg-3",
            state.settingsOpen && "bg-fg/[0.07] text-fg",
            "transition-[background-color,color,scale] duration-150 ease-out hover:bg-hover hover:text-fg-2 active:scale-[0.94]",
          )}
        >
          <SettingsIcon size={15} />
        </button>
      </div>
    </header>
  );
}

/** Which of the configured models is active: the current one stretches into a pill. */
function ModelDots({ count, index }: { count: number; index: number }) {
  return (
    <span aria-hidden className="flex items-center gap-[3px]">
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className={cn(
            "h-[5px] rounded-full transition-[width,background-color] duration-300 ease-out-expo",
            i === index ? "w-3.5 bg-fg-2" : "w-[5px] bg-fg-4",
          )}
        />
      ))}
    </span>
  );
}

function Hint({ label, binding }: { label: string; binding: string }) {
  const tap = parseDoubleTap(binding);
  return (
    <span className="flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[11.5px] text-fg-3">
      {tap ? (
        // A double tap: the modifier's glyph twice, in the sans face like Kbd's own symbol keys.
        <Kbd size="sm" aria-label={`${tap} twice`}>
          <span className="font-sans text-[1.2em] leading-none tracking-[0.06em]">{TAP_GLYPH[tap].repeat(2)}</span>
        </Kbd>
      ) : (
        <Kbd size="sm" keys={acceleratorKeys(binding)} />
      )}
      {label}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Notices: missing keys and permissions, each with a way to fix it.   */
/* ------------------------------------------------------------------ */

const ACTION_LABEL: Record<NonNullable<Notice["action"]>, string> = {
  openInputMonitoring: "System Settings",
  openScreenRecording: "System Settings",
  openSettings: "Settings",
  openSettingsFile: "settings.json",
};

function Notices({ notices }: { notices: Notice[] }) {
  return (
    <AnimateHeight className="shrink-0">
      {notices.length > 0 && (
        <ul className="flex flex-col gap-2 border-t border-line px-4 py-3">
          <AnimatePresence initial={false}>
            {notices.map((notice) => (
              <motion.li
                key={notice.text}
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                transition={{ duration: 0.24, ease: ease.out }}
                className="flex items-start gap-2.5 text-[12.5px] leading-[18px]"
              >
                <NoticeIcon kind={notice.kind} />
                <p className="min-w-0 flex-1 text-fg-2">{notice.text}</p>
                {notice.action && (
                  <button
                    type="button"
                    onClick={() => bridge.runAction(notice.action!)}
                    className={cn(
                      "-my-1 inline-flex h-[26px] shrink-0 items-center gap-1 rounded-md border border-line-2 px-2 text-[12px] font-medium text-fg-2",
                      "transition-[background-color,color,scale] duration-150 ease-out hover:bg-hover hover:text-fg active:scale-[0.97]",
                    )}
                  >
                    {ACTION_LABEL[notice.action]}
                    <ArrowUpRight size={12} className="text-fg-3" />
                  </button>
                )}
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
      )}
    </AnimateHeight>
  );
}

function NoticeIcon({ kind }: { kind: Notice["kind"] }) {
  if (kind === "error") return <Alert size={14} className="mt-0.5 shrink-0 text-danger" />;
  if (kind === "warning") return <Warning size={14} className="mt-0.5 shrink-0 text-warning" />;
  return <Info size={14} className="mt-0.5 shrink-0 text-info" />;
}

/* ------------------------------------------------------------------ */
/* Conversation: one block per screenshot, newest at the bottom.       */
/* ------------------------------------------------------------------ */

function Conversation({ state }: { state: AppState }) {
  const reduce = useReducedMotion();
  const viewport = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = state.turns[state.turns.length - 1];

  // A streaming reply is followed until you scroll up; scrolling back to the bottom follows again.
  const hasTurns = state.turns.length > 0;
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onScroll = () => {
      following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [state.session, hasTurns]);

  // A new screenshot always brings its block into view.
  useLayoutEffect(() => {
    following.current = true;
    const el = viewport.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [last?.id]);
  useEffect(() => {
    const el = viewport.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [last?.text.length, last?.status]);

  return (
    <AnimateHeight className="min-h-0">
      <AnimatePresence initial={false} mode="popLayout">
        {state.turns.length > 0 && (
          <motion.div
            key={state.session}
            initial={reduce ? { opacity: 0 } : { opacity: 0, filter: "blur(4px)" }}
            animate={{ opacity: 1, filter: "blur(0px)" }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, filter: "blur(4px)", transition: { duration: 0.16, ease: ease.in } }}
            transition={{ duration: 0.28, ease: ease.out }}
            className="border-t border-line"
          >
            <ScrollArea
              viewportRef={viewport}
              fade={["top", "bottom"]}
              aria-label="Replies"
              className="max-h-[calc(100vh-150px)]"
              contentClassName="px-4 pt-3 pb-4"
            >
              {/* One answer at a time unless "Stack answers" is on; earlier ones stay in the model's context either way. */}
              {(state.stackAnswers ? state.turns : state.turns.slice(-1)).map((turn, i) => (
                <TurnView key={turn.id} turn={turn} first={i === 0} />
              ))}
            </ScrollArea>
          </motion.div>
        )}
      </AnimatePresence>
    </AnimateHeight>
  );
}

function TurnView({ turn, first }: { turn: Turn; first: boolean }) {
  const reduce = useReducedMotion();
  return (
    <motion.article
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 6, filter: "blur(3px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      transition={{ duration: 0.32, ease: ease.out }}
      className={cn("flex flex-col gap-2.5", !first && "mt-4 border-t border-line pt-4")}
    >
      <TurnMeta turn={turn} />
      <TurnBody turn={turn} />
    </motion.article>
  );
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function TurnMeta({ turn }: { turn: Turn }) {
  const finished = turn.status === "done" || turn.status === "stopped";
  return (
    <div className="flex h-7 items-center gap-2.5 text-[12px] text-fg-3">
      <Thumb turn={turn} />
      <span className="tabular">{timeFormat.format(turn.startedAt)}</span>
      <span aria-hidden className="size-[3px] rounded-full bg-fg-4" />
      <span className="truncate">{turn.model}</span>
      <span className="ml-auto flex items-center gap-1.5">
        <TurnStatus turn={turn} />
        {finished && turn.text && <CopyButton value={turn.text} iconOnly variant="ghost" size="sm" label="Copy reply" />}
      </span>
    </div>
  );
}

function Thumb({ turn }: { turn: Turn }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <span className="relative h-7 w-[43px] shrink-0 overflow-hidden rounded-[5px] border border-line-2 bg-fg/[0.04]">
      {turn.thumb ? (
        <img
          src={turn.thumb}
          alt="Screenshot"
          draggable={false}
          onLoad={() => setLoaded(true)}
          className={cn("size-full object-cover transition-opacity duration-300", loaded ? "opacity-100" : "opacity-0")}
        />
      ) : (
        turn.status === "capturing" && <span className="absolute inset-0 animate-pulse-soft bg-fg/[0.06]" />
      )}
    </span>
  );
}

function TurnStatus({ turn }: { turn: Turn }) {
  switch (turn.status) {
    case "capturing":
      return <ShimmerText className="text-fg-3">Capturing screen</ShimmerText>;
    case "thinking":
      return (
        <>
          <ShimmerText className="text-fg-3">Thinking</ShimmerText>
          <Elapsed since={turn.startedAt} />
        </>
      );
    case "streaming":
      return <Elapsed since={turn.startedAt} />;
    case "done":
      return <span className="tabular">{seconds((turn.endedAt ?? Date.now()) - turn.startedAt)}</span>;
    case "stopped":
      return <span>Stopped</span>;
    case "error":
      return <span className="text-danger">Failed</span>;
  }
}

/** A live seconds counter, so a slow answer visibly isn't stuck. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);
  return <span className="tabular text-fg-4">{seconds(now - since)}</span>;
}

const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)}s`;

const STREAM_STATUS: Partial<Record<Turn["status"], StreamStatus>> = {
  streaming: "streaming",
  done: "done",
  stopped: "stopped",
  error: "error",
};

function TurnBody({ turn }: { turn: Turn }) {
  if (turn.status === "error" && !turn.text) {
    return (
      <div className="flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2.5 text-[12.5px] leading-[18px] text-danger">
        <Alert size={14} className="mt-0.5 shrink-0" />
        <p className="select-text">{turn.error ?? "Something went wrong."}</p>
      </div>
    );
  }
  if (!turn.text) {
    // Some models stream a reasoning summary before the answer: show its latest line under the status.
    const thought = latestLine(turn.reasoning);
    return thought ? <p className="truncate text-[12.5px] text-fg-3">{thought}</p> : null;
  }
  return (
    <StreamingText
      className="select-text"
      text={turn.text}
      status={STREAM_STATUS[turn.status] ?? "streaming"}
      stoppedLabel={turn.error ?? "Stopped"}
      errorLabel={turn.error ?? "The reply didn't finish"}
    />
  );
}

function latestLine(text: string) {
  const lines = text.trim().split("\n").filter((l) => l.trim());
  return lines[lines.length - 1]?.replace(/[*_#`>]/g, "").trim() ?? "";
}
