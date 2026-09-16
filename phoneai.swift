import Cocoa
import Carbon
import ScreenCaptureKit

let doubleTapWindow: TimeInterval = 0.3
var lastShiftTime: TimeInterval = 0

func capture() {
    Task {
        do {
            let content = try await SCShareableContent.current
            guard let display = content.displays.first else { return }

            let filter = SCContentFilter(display: display, excludingApplications: [], exceptingWindows: [])
            let config = SCStreamConfiguration()
            config.width = display.width
            config.height = display.height

            SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { cgImage, error in
                guard let cgImage else { return }
                let image = NSImage(cgImage: cgImage, size: NSSize(width: cgImage.width, height: cgImage.height))

                // Save to ~/Documents/bgscreenshots/
                let folder = FileManager.default.homeDirectoryForCurrentUser
                    .appendingPathComponent("Documents/bgscreenshots")
                try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

                let formatter = DateFormatter()
                formatter.dateFormat = "yyyy-MM-dd_HH-mm-ss"
                let filePath = folder.appendingPathComponent("screenshot_\(formatter.string(from: Date())).png")

                if let tiff = image.tiffRepresentation,
                   let bitmap = NSBitmapImageRep(data: tiff),
                   let png = bitmap.representation(using: .png, properties: [:]) {
                    try? png.write(to: filePath)
                }

                // Copy to clipboard for Universal Clipboard → iPhone paste
                NSPasteboard.general.clearContents()
                NSPasteboard.general.writeObjects([image])
            }
        } catch {
            // fail silently
        }
    }
}

func handleEvent(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    if type == .flagsChanged {
        let flags = event.flags
        let isShift = flags.contains(.maskShift)

        print("shift event, isShift=\(isShift)")
        if isShift {
            let now = ProcessInfo.processInfo.systemUptime
            let delta = now - lastShiftTime
            print("delta=\(delta) lastShiftTime=\(lastShiftTime)")

            if delta > 0 && delta < doubleTapWindow && lastShiftTime > 0 {
                lastShiftTime = 0
                print("double-shift! capturing...")
                capture()
            } else {
                lastShiftTime = now
            }
        }
    }
    return Unmanaged.passRetained(event)
}

// Create event tap for flag key changes (shift, ctrl, etc.)
print("starting up...")

let eventMask = (1 << CGEventType.flagsChanged.rawValue)

guard let eventTap = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .defaultTap,
    eventsOfInterest: CGEventMask(eventMask),
    callback: handleEvent,
    userInfo: nil
) else {
    print("Failed to create event tap. Grant Accessibility permission in System Settings → Privacy & Security → Accessibility.")
    exit(1)
}

let runLoopSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, eventTap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), runLoopSource, .commonModes)
CGEvent.tapEnable(tap: eventTap, enable: true)

CFRunLoopRun()
