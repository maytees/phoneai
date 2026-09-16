#!/bin/bash
set -e

# Get the directory where this script is located
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"

APP="$SCRIPT_DIR/screentime-tracker.app"
PLIST="$HOME/Library/LaunchAgents/com.phoneai.plist"

# Create app bundle structure
mkdir -p "$APP/Contents/MacOS"
mkdir -p "$APP/Contents/Resources"

# Compile
swiftc "$SCRIPT_DIR/phoneai.swift" \
  -o "$APP/Contents/MacOS/screentime-tracker"

# Re-sign (keeps same identity = TCC trust persists)
codesign --force --deep --sign - "$APP"

# Create/update plist with correct paths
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
        <string>$APP/Contents/MacOS/screentime-tracker</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>/tmp/phoneai.log</string>
    <key>StandardErrorPath</key>
    <string>/tmp/phoneai.log</string>
</dict>
</plist>
EOF

# Reload launchd
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"

echo "rebuilt + reloaded"
