# phoneai

Screenshot tracker that listens for double-shift keypresses and captures the screen.

## Setup

### 1. Install Bun
```bash
curl -fsSL https://bun.sh/install | bash
```

### 2. Install dependencies
```bash
bun install
```

### 3. Compile the app
```bash
bash build.sh
```

### 4. Grant permissions
Open **System Settings → Privacy & Security → Accessibility** and add:
- `screentime-tracker.app`

Also grant **Screen Recording** permission to your Terminal.

### 5. Reload the launcher
The build script automatically reloads launchd. If needed:
```bash
launchctl load ~/Library/LaunchAgents/com.phoneai.plist
```

## Usage

The app runs in the background after setup. Double-press **Shift** to take a screenshot—it saves to `~/Documents/bgscreenshots/` and copies to clipboard.

## Stop the service
```bash
launchctl unload ~/Library/LaunchAgents/com.phoneai.plist
```
