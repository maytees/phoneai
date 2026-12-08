// phoneai-helper: the native half of phoneai.
//
// It does two things the Electron app can't do on its own:
//   1. watches for double taps of modifier keys (a listen-only event tap), and
//   2. captures a display with ScreenCaptureKit, leaving the app's own windows out.
//
// It talks to the app over stdio, one JSON object per line.
//
//   events (stdout)    {"type":"ready","input":true,"screen":true,"tap":true,"keys":true}
//                      {"type":"doubleTap","key":"shift"}
//                      {"type":"tap","active":true}
//                      {"type":"permissions","input":true,"screen":true,"tap":true}
//                      {"type":"captured","id":"…","path":"…","width":3024,"height":1964}
//                      {"type":"error","id":"…","message":"…"}
//   commands (stdin)   {"cmd":"capture","id":"…","displayId":1,"excludePid":123,"path":"/…/shot.png"}
//                      {"cmd":"permissions"}
//                      {"cmd":"requestPermissions"}
//                      {"cmd":"frontmost","id":"…"}  → {"type":"frontmost","id":"…","pid":123}
//                      {"cmd":"activate","pid":123}   (hands focus back to an app)
//
// Flags: --double-tap shift,option (the modifiers to watch; none means no event tap), --double-tap-ms <n>.
// It exits when stdin closes, so it never outlives the app.

import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

// MARK: - Output

let stdoutQueue = DispatchQueue(label: "phoneai.helper.stdout")

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    stdoutQueue.async {
        FileHandle.standardOutput.write(data + Data([0x0A]))
    }
}

// MARK: - Options

enum TapKey: String, CaseIterable {
    case shift, command, option, control

    var flag: CGEventFlags {
        switch self {
        case .shift: return .maskShift
        case .command: return .maskCommand
        case .option: return .maskAlternate
        case .control: return .maskControl
        }
    }
}

let arguments = CommandLine.arguments
func option(_ name: String) -> String? {
    guard let i = arguments.firstIndex(of: name), i + 1 < arguments.count else { return nil }
    return arguments[i + 1]
}
let watchedKeys = (option("--double-tap") ?? "").split(separator: ",").compactMap { TapKey(rawValue: String($0)) }
let keysEnabled = !watchedKeys.isEmpty
let doubleTapWindow: TimeInterval = max(0.1, min(1.0, (Double(option("--double-tap-ms") ?? "") ?? 300) / 1000))

// MARK: - Double taps

/// A tap is a modifier pressed and released on its own, quickly, with nothing else in between.
/// Two taps of the same key whose presses are less than `doubleTapWindow` apart fire once, on the second press.
let maxTapHold: TimeInterval = 0.35
let allModifiers: CGEventFlags = [.maskShift, .maskCommand, .maskAlternate, .maskControl, .maskSecondaryFn]

struct TapState {
    var down = false
    var clean = false
    var pressedAt: TimeInterval = 0
    var lastTapAt: TimeInterval = 0
}

var tapStates: [TapKey: TapState] = Dictionary(uniqueKeysWithValues: watchedKeys.map { ($0, TapState()) })
var eventTap: CFMachPort?

func resetTaps() {
    for key in tapStates.keys {
        tapStates[key]!.clean = false
        tapStates[key]!.lastTapAt = 0
    }
}

func onFlagsChanged(_ flags: CGEventFlags) {
    let now = ProcessInfo.processInfo.systemUptime
    for key in watchedKeys {
        var state = tapStates[key]!
        let isDown = flags.contains(key.flag)
        let otherModifiers = !flags.intersection(allModifiers.subtracting(key.flag)).isEmpty

        if isDown && !state.down {
            state.down = true
            if otherModifiers {
                state.clean = false
                state.lastTapAt = 0
            } else if state.lastTapAt > 0 && now - state.lastTapAt < doubleTapWindow {
                state.clean = false
                state.lastTapAt = 0
                emit(["type": "doubleTap", "key": key.rawValue])
            } else {
                state.pressedAt = now
                state.clean = true
            }
        } else if !isDown && state.down {
            state.down = false
            state.lastTapAt = (state.clean && now - state.pressedAt < maxTapHold) ? state.pressedAt : 0
            state.clean = false
        } else {
            // Another modifier went up or down: that's a shortcut, not a tap.
            state.clean = false
            state.lastTapAt = 0
        }
        tapStates[key] = state
    }
}

let tapCallback: CGEventTapCallBack = { _, type, event, _ in
    switch type {
    case .flagsChanged:
        onFlagsChanged(event.flags)
    case .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown:
        resetTaps()
    case .tapDisabledByTimeout, .tapDisabledByUserInput:
        if let tap = eventTap { CGEvent.tapEnable(tap: tap, enable: true) }
    default:
        break
    }
    return Unmanaged.passUnretained(event)
}

/// Listen-only, so it needs Input Monitoring rather than Accessibility.
func startTap() -> Bool {
    let types: [CGEventType] = [.flagsChanged, .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]
    let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
    guard let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap,
        place: .headInsertEventTap,
        options: .listenOnly,
        eventsOfInterest: mask,
        callback: tapCallback,
        userInfo: nil
    ) else { return false }
    eventTap = tap
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    return true
}

/// Keeps trying every 2s until permission is granted, then reports it once.
func ensureTap() {
    if eventTap != nil || startTap() { return }
    Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { timer in
        if startTap() {
            timer.invalidate()
            emit(["type": "tap", "active": true])
        }
    }
}

// MARK: - Capture

struct HelperError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

func writePNG(_ image: CGImage, to url: URL) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        throw HelperError("Couldn't create \(url.path)")
    }
    CGImageDestinationAddImage(destination, image, nil)
    guard CGImageDestinationFinalize(destination) else { throw HelperError("Couldn't write \(url.path)") }
}

func capture(id: String, displayId: CGDirectDisplayID?, excludePid: pid_t?, path: String) {
    Task {
        do {
            guard !path.isEmpty else { throw HelperError("No output path") }
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == displayId }) ?? content.displays.first else {
                throw HelperError("No display to capture")
            }
            // The app's own windows never end up in what the model sees.
            let excluded = content.applications.filter { $0.processID == excludePid }
            let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])
            let scale = CGFloat(filter.pointPixelScale)
            let config = SCStreamConfiguration()
            config.width = Int((CGFloat(display.width) * scale).rounded())
            config.height = Int((CGFloat(display.height) * scale).rounded())
            // The cursor stays in (as it did before): it shows the model what you're pointing at.
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            try writePNG(image, to: URL(fileURLWithPath: path))
            emit(["type": "captured", "id": id, "path": path, "width": image.width, "height": image.height])
        } catch {
            let screen = CGPreflightScreenCaptureAccess()
            emit([
                "type": "error",
                "id": id,
                "code": screen ? "capture" : "screenPermission",
                "message": screen ? error.localizedDescription : "Screen Recording permission is off",
            ])
        }
    }
}

// MARK: - Commands

func permissionsEvent() -> [String: Any] {
    ["type": "permissions", "input": CGPreflightListenEventAccess(), "screen": CGPreflightScreenCaptureAccess(), "tap": eventTap != nil]
}

func handleCommand(_ line: Data) {
    guard let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
          let command = object["cmd"] as? String else { return }
    switch command {
    case "capture":
        capture(
            id: object["id"] as? String ?? "",
            displayId: (object["displayId"] as? NSNumber)?.uint32Value,
            excludePid: (object["excludePid"] as? NSNumber)?.int32Value,
            path: object["path"] as? String ?? ""
        )
    case "frontmost":
        let id = object["id"] as? String ?? ""
        DispatchQueue.main.async {
            emit(["type": "frontmost", "id": id, "pid": NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0])
        }
    case "activate":
        if let pid = (object["pid"] as? NSNumber)?.int32Value {
            DispatchQueue.main.async { _ = NSRunningApplication(processIdentifier: pid)?.activate() }
        }
    case "permissions":
        DispatchQueue.main.async { emit(permissionsEvent()) }
    case "requestPermissions":
        DispatchQueue.main.async {
            if keysEnabled && !CGPreflightListenEventAccess() { CGRequestListenEventAccess() }
            if !CGPreflightScreenCaptureAccess() { CGRequestScreenCaptureAccess() }
            emit(permissionsEvent())
        }
    default:
        emit(["type": "log", "message": "Unknown command: \(command)"])
    }
}

var pending = Data()
FileHandle.standardInput.readabilityHandler = { stdin in
    let chunk = stdin.availableData
    if chunk.isEmpty { exit(0) } // stdin closed: the app is gone
    pending.append(chunk)
    while let newline = pending.firstIndex(of: 0x0A) {
        let line = pending.subdata(in: pending.startIndex..<newline)
        pending.removeSubrange(pending.startIndex...newline)
        if !line.isEmpty { handleCommand(line) }
    }
}

// MARK: - Start

if keysEnabled { ensureTap() }
emit([
    "type": "ready",
    "input": CGPreflightListenEventAccess(),
    "screen": CGPreflightScreenCaptureAccess(),
    "tap": eventTap != nil,
    "keys": keysEnabled,
])
CFRunLoopRun()
