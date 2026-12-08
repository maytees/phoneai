#!/bin/bash
# Builds phoneai.app and runs it at login as the com.phoneai launch agent.
# It's the same agent label the old screenshot tool used, so this replaces it.
set -euo pipefail

SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
cd "$SCRIPT_DIR"

APP="$SCRIPT_DIR/phoneai.app"
PLIST="$HOME/Library/LaunchAgents/com.phoneai.plist"

command -v bun >/dev/null || { echo "Bun is required: curl -fsSL https://bun.sh/install | bash"; exit 1; }
command -v swiftc >/dev/null || { echo "Xcode Command Line Tools are required: xcode-select --install"; exit 1; }
command -v claude >/dev/null || echo "Note: Claude Code isn't installed. The default models need it: brew install --cask claude-code, then run claude and log in."

# A stable signing identity keeps macOS permissions across rebuilds (made once per Mac).
scripts/signing-cert.sh || echo "Couldn't create the signing certificate; signing ad hoc instead."

bun install
# Builds dist/ and the Swift helper, then packs and signs phoneai.app.
bun run package

mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.phoneai</string>
    <key>ProgramArguments</key>
    <array>
        <string>$APP/Contents/MacOS/phoneai</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>StandardOutPath</key>
    <string>/tmp/phoneai.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/phoneai.log</string>
</dict>
</plist>
EOF

# Reload launchd (stops the previous build, or the old screenshot tool, first).
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"

echo "phoneai is running. Settings: ~/Library/Application Support/phoneai/settings.json"
