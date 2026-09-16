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

# Reload launchd
launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"

echo "rebuilt + reloaded"
