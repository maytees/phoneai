# phoneai

A hidden assistant for your Mac. Double-tap **Shift** and phoneai screenshots your screen, sends it to Claude on your Claude subscription (or to any model through the [Vercel AI SDK](https://ai-sdk.dev)), and streams the answer into a floating panel that screen sharing doesn't pick up. There's no text box: the screenshot is the question.

The screenshot is still saved to `~/Documents/bgscreenshots/` and copied to the clipboard, so Universal Clipboard can paste it on your iPhone.

## Hotkeys

| Keys | What it does |
| --- | --- |
| <kbd>⇧</kbd> <kbd>⇧</kbd> (double-tap Shift) | Screenshot, then ask the current model |
| <kbd>⌘</kbd> <kbd>\\</kbd> | Show or hide the panel |
| <kbd>⌘</kbd> <kbd>'</kbd> | Switch to the next model. This clears the conversation. |
| <kbd>⌘</kbd> <kbd>;</kbd> | Open or close settings (the gear in the panel does the same) |

Every hotkey can be changed in settings. A new screenshot while a reply is still streaming stops that reply and starts the new one.

## Setup

On a Mac (Apple silicon or Intel, macOS 14 or later):

1. Install the tools:
   ```bash
   xcode-select --install                     # Swift compiler, for the native helper
   curl -fsSL https://bun.sh/install | bash   # Bun
   brew install --cask claude-code            # Claude Code, for the default models
   ```
2. Log in to Claude Code once with your Claude account: run `claude`, then `/login`.
3. Clone and install:
   ```bash
   git clone https://github.com/maytees/phoneai.git
   cd phoneai
   ./build.sh
   ```
   `build.sh` builds `phoneai.app` inside the clone and installs it as the `com.phoneai` login agent, so it starts every time you log in (and restarts if it quits). On first run it also creates a local code-signing certificate, **phoneai Local Signing**, in your login keychain, so macOS remembers phoneai's permissions across rebuilds. Keep the clone where it is: the login agent runs the app from there.
4. Allow **Input Monitoring** (for the Shift taps) and **Screen Recording** (for the screenshots) for **phoneai** when macOS asks. The panel shows a button for each until they're granted.

To update later, run `git pull && ./build.sh`.

## Settings

Press <kbd>⌘</kbd> <kbd>;</kbd> or click the gear to edit everything in the panel. While settings are open the panel takes the keyboard, and closing them hands it back to the app you were in. Changes save as you make them.

| Key | In settings |
| --- | --- |
| <kbd>j</kbd> <kbd>k</kbd> | Move down and up a row (or arrow keys) |
| <kbd>h</kbd> <kbd>l</kbd> | Previous and next section: General, Models, Hotkeys, API keys (or <kbd>1</kbd>–<kbd>4</kbd>) |
| <kbd>g</kbd> <kbd>G</kbd> | First and last row |
| <kbd>i</kbd> or <kbd>Enter</kbd> | Edit a field, flip a switch, or step through a choice like reasoning |
| <kbd>Esc</kbd> | Save the field you're editing, or close settings |
| <kbd>o</kbd> | Add a model |
| <kbd>d</kbd> <kbd>d</kbd> | Delete the model under the cursor |

Hotkeys pause while you're typing in a field. Everything is stored in `~/Library/Application Support/phoneai/settings.json`, which you can also edit by hand; saving it applies right away. The defaults:

```jsonc
{
  "models": [
    { "id": "claude-code:opus", "label": "Opus", "reasoning": "low" },
    { "id": "claude-code:sonnet", "label": "Sonnet", "reasoning": "low" },
    { "id": "claude-code:haiku", "label": "Haiku", "reasoning": "low" }
  ],
  "apiKeys": { "gateway": "", "anthropic": "", "openai": "", "google": "" },
  "hotkeys": {
    "screenshot": "Shift Shift",
    "toggleWindow": "CommandOrControl+\\",
    "nextModel": "CommandOrControl+'",
    "openSettings": "CommandOrControl+;",
    "doubleTapMs": 300
  },
  "instructions": "…",           // the system prompt
  "prompt": "Help me with what's on my screen.",
  "screenshots": { "save": true, "folder": "~/Documents/bgscreenshots", "copyToClipboard": true },
  "window": { "showOnCapture": true, "stackAnswers": false }
}
```

**Hotkeys.** Each action takes one binding, a list of them, or `null` to turn it off. A binding is either:

- a shortcut in [Electron's format](https://www.electronjs.org/docs/latest/api/accelerator), like `"CommandOrControl+Enter"` or `"Control+Option+Space"`, or
- a double tap of one modifier: `"Shift Shift"`, `"Command Command"`, `"Option Option"` or `"Control Control"`. Two taps count when they're less than `doubleTapMs` apart, with nothing else pressed.

For example, `"screenshot": ["Option Option", "CommandOrControl+Shift+Return"]` binds two triggers. The panel shows each action's first binding, and lists a hotkey that's invalid or already taken by another app.

**Models** are cycled in list order.

**Your Claude subscription.** An id like `claude-code:opus`, `claude-code:sonnet`, `claude-code:haiku` or `claude-code:fable` (or a full name such as `claude-code:claude-opus-5-5`) runs through your own logged-in Claude Code CLI in headless mode. It uses your plan's usage limits instead of paid tokens, and needs no API key. Each conversation is one `claude -p` process with no tools, MCP servers or settings loaded, so a screenshot costs about 3k tokens. Switching models ends that process. `reasoning` becomes Claude Code's `--effort`. This is for your own use on your own account.

**API models.** With the AI Gateway, an id is just `creator/model`, and one key reaches every provider. The current list is at `https://ai-gateway.vercel.sh/v1/models`. Direct provider keys work too:

| Provider | Example id | Key |
| --- | --- | --- |
| Claude subscription | `claude-code:opus` | none: Claude Code's own login |
| Vercel AI Gateway | `anthropic/claude-opus-5.5`, `openai/gpt-6.2-astra`, `google/gemini-4-neon`, `spacexai/grok-4.7` | `apiKeys.gateway` or `AI_GATEWAY_API_KEY` |
| Anthropic | `anthropic:claude-sonnet-5-5` | `apiKeys.anthropic`, `ANTHROPIC_API_KEY`, or `ant auth login` |
| OpenAI | `openai:gpt-6.2-astra` | `apiKeys.openai` or `OPENAI_API_KEY` |
| Google | `google:gemini-4-neon` | `apiKeys.google` or `GOOGLE_GENERATIVE_AI_API_KEY` |

Because the app runs from launchd, keys in `settings.json` are the reliable option: launchd doesn't see your shell's environment.

- **`reasoning`** sets how long the model thinks before answering: `low` (the default here, for fast answers), then `medium`, `high`, `xhigh` and `max`. Raise it for hard problems.
- **`fallbacks: "default"`** is set on Opus and Sonnet. If Anthropic's safety classifiers decline a screenshot, a fallback model answers instead of the request failing. Remove it to turn this off.
- **`providerOptions`** and **`maxOutputTokens`** are passed straight to the AI SDK.

The panel shows one answer at a time; turn on **Stack answers** (`window.stackAnswers`) to keep earlier ones above the newest. Either way the model still sees the earlier screenshots in the conversation.

Screenshots are sent at up to 2576 px on the long edge (the limit for current Claude models). The last 12 stay in the conversation; older ones are replaced by a note.

## Hidden from screen sharing

The panel uses macOS's content-protection flag (`NSWindowSharingNone`, through Electron's `setContentProtection`), so screen recordings and shares don't include it. It also never takes focus from the app you're in, and stays out of the Dock, Cmd-Tab and Mission Control.

On macOS 26.7 both ScreenCaptureKit (the API Zoom, Meet and Teams use) and `screencapture` leave the panel out. Apple doesn't promise this for every capture method, though, and there are reports that macOS 15 ignored the flag for ScreenCaptureKit. Do a test share in your own meeting app before you rely on it. The screenshots sent to the model always leave the panel out either way, because the helper excludes phoneai's windows when it captures.

## How it fits together

- `native/helper.swift` is a small native helper. It watches for double taps of modifier keys (a listen-only event tap) and captures the display under the pointer with ScreenCaptureKit. It talks to the app as JSON lines over stdio.
- `src/main/` is the Electron main process: settings, hotkeys, the conversation, and the AI SDK calls (`ai.ts`).
- `src/renderer/` is the panel, built with React and [Stealth UI](https://www.stealth.pm/ui) components in `src/renderer/components/ui`. Add more with `bunx shadcn add @stealth/<name>`.
- `scripts/` holds the build (`Bun.build`), packaging (`@electron/packager`) and the UI preview.

## Development

```bash
bun run dev        # build and run from the repo (permissions then belong to your terminal)
bun run preview    # the panel in a browser with demo data at http://localhost:4590 (keys: c, m, e, n)
bun test
bun run typecheck
```

`PHONEAI_SHOW_IN_CAPTURE=1 bun run start` turns content protection off, so you can screenshot the panel itself.

## Stop the service

```bash
launchctl unload ~/Library/LaunchAgents/com.phoneai.plist
```

Logs go to `/tmp/phoneai.log`.
