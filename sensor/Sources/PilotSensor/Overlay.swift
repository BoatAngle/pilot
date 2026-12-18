// On-screen layer: target highlight, ghost cursor, click ripple, caption bar with a Stop
// button, and a review banner (Allow / Don't). Click-through everywhere except the two panels.
// Lives in the sensor process so the sensor's own screen-change tracking can exclude it.

import AppKit

func nsColor(_ hex: String, _ fallback: NSColor) -> NSColor {
    var s = hex.trimmingCharacters(in: .whitespaces)
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6 || s.count == 8, let v = UInt64(s, radix: 16) else { return fallback }
    let hasAlpha = s.count == 8
    let r = CGFloat((v >> (hasAlpha ? 24 : 16)) & 0xFF) / 255
    let g = CGFloat((v >> (hasAlpha ? 16 : 8)) & 0xFF) / 255
    let b = CGFloat((v >> (hasAlpha ? 8 : 0)) & 0xFF) / 255
    let a = hasAlpha ? CGFloat(v & 0xFF) / 255 : 1
    return NSColor(srgbRed: r, green: g, blue: b, alpha: a)
}

struct OverlayStyle {
    var accent = NSColor(srgbRed: 0.04, green: 0.52, blue: 1.0, alpha: 1)   // acting
    var risk = NSColor(srgbRed: 1.0, green: 0.27, blue: 0.23, alpha: 1)     // needs your OK
    var point = NSColor(srgbRed: 0.19, green: 0.82, blue: 0.35, alpha: 1)   // teach mode: you do it
    var captionBg = NSColor(white: 0.08, alpha: 0.88)
    var captionFg = NSColor.white
}

/// One transparent, click-through view per screen; draws in global AppKit coordinates.
final class OverlayView: NSView {
    weak var overlay: Overlay?
    let screenFrame: NSRect

    init(screenFrame: NSRect) {
        self.screenFrame = screenFrame
        super.init(frame: NSRect(origin: .zero, size: screenFrame.size))
        wantsLayer = true
    }
    required init?(coder: NSCoder) { fatalError() }

    private func local(_ r: NSRect) -> NSRect { r.offsetBy(dx: -screenFrame.minX, dy: -screenFrame.minY) }
    private func local(_ p: NSPoint) -> NSPoint { NSPoint(x: p.x - screenFrame.minX, y: p.y - screenFrame.minY) }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.set()
        dirtyRect.fill(using: .copy)
        guard let o = overlay else { return }
        if let h = o.highlight, h.rect.insetBy(dx: -40, dy: -40).intersects(screenFrame) {
            let color = o.color(for: h.style)
            let r = local(h.rect).insetBy(dx: -5, dy: -5)
            let path = NSBezierPath(roundedRect: r, xRadius: 9, yRadius: 9)
            color.withAlphaComponent(0.14).setFill()
            path.fill()
            color.setStroke()
            path.lineWidth = 3
            path.stroke()
            if !h.label.isEmpty { drawPill(h.label, color: color, above: r) }
        }
        if let rp = o.ripple {
            let t = min(1, Date().timeIntervalSince(rp.start) / 0.35)
            let radius = 8 + 26 * t
            let c = local(rp.center)
            let circle = NSBezierPath(ovalIn: NSRect(x: c.x - radius, y: c.y - radius, width: radius * 2, height: radius * 2))
            o.style.accent.withAlphaComponent(0.6 * (1 - t)).setStroke()
            circle.lineWidth = 3
            circle.stroke()
        }
        if let p = o.cursor, screenFrame.insetBy(dx: -30, dy: -30).contains(p) { drawCursor(at: local(p), color: o.cursorColor) }
    }

    private func drawPill(_ text: String, color: NSColor, above r: NSRect) {
        let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 13, weight: .semibold), .foregroundColor: NSColor.white]
        let s = NSAttributedString(string: text, attributes: attrs)
        let size = s.size()
        var box = NSRect(x: r.minX, y: r.maxY + 6, width: size.width + 16, height: size.height + 8)
        if box.maxY > bounds.maxY - 4 { box.origin.y = r.minY - box.height - 6 } // no room above: go below
        box.origin.x = min(max(4, box.origin.x), bounds.maxX - box.width - 4)
        color.setFill()
        NSBezierPath(roundedRect: box, xRadius: box.height / 2, yRadius: box.height / 2).fill()
        s.draw(at: NSPoint(x: box.minX + 8, y: box.minY + 4))
    }

    private func drawCursor(at p: NSPoint, color: NSColor) {
        // Arrow pointing up-left with its tip at p (AppKit y grows upward).
        let path = NSBezierPath()
        path.move(to: p)
        path.line(to: NSPoint(x: p.x, y: p.y - 22))
        path.line(to: NSPoint(x: p.x + 6, y: p.y - 16))
        path.line(to: NSPoint(x: p.x + 10, y: p.y - 25))
        path.line(to: NSPoint(x: p.x + 14, y: p.y - 23))
        path.line(to: NSPoint(x: p.x + 10, y: p.y - 14))
        path.line(to: NSPoint(x: p.x + 17, y: p.y - 14))
        path.close()
        NSGraphicsContext.current?.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowBlurRadius = 4
        shadow.shadowOffset = NSSize(width: 0, height: -1)
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.4)
        shadow.set()
        color.setFill()
        path.fill()
        NSGraphicsContext.current?.restoreGraphicsState()
        NSColor.white.setStroke()
        path.lineWidth = 1.5
        path.stroke()
    }
}

/// Non-activating floating panel: clickable without taking focus from the app Pilot is driving.
final class FloatingPanel: NSPanel {
    init() {
        super.init(contentRect: NSRect(x: 0, y: 0, width: 400, height: 44), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isFloatingPanel = true
        level = .statusBar
        backgroundColor = .clear
        isOpaque = false
        hasShadow = true
        hidesOnDeactivate = false
        becomesKeyOnlyIfNeeded = true
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
    }
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class Overlay: NSObject {
    var style = OverlayStyle()
    var highlight: (rect: NSRect, label: String, style: String)?
    var cursor: NSPoint?
    var cursorColor: NSColor = OverlayStyle().accent
    var ripple: (center: NSPoint, start: Date)?
    private var views: [OverlayView] = []
    private var windows: [NSWindow] = []
    private var animTimer: Timer?
    private var hideCaptionWork: DispatchWorkItem?

    private let captionPanel = FloatingPanel()
    private let captionText = NSTextField(labelWithString: "")
    private let stopButton = NSButton(title: "Stop", target: nil, action: nil)
    private let askPanel = FloatingPanel()
    private let askText = NSTextField(wrappingLabelWithString: "")
    private let allowButton = NSButton(title: "Allow", target: nil, action: nil)
    private let denyButton = NSButton(title: "Don't", target: nil, action: nil)
    private var askId = 0

    var windowIds: [Int] { (windows + [captionPanel, askPanel]).map { $0.windowNumber } }

    func setup() {
        for screen in NSScreen.screens {
            let w = NSWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
            w.level = .statusBar
            w.backgroundColor = .clear
            w.isOpaque = false
            w.hasShadow = false
            w.ignoresMouseEvents = true
            w.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
            let v = OverlayView(screenFrame: screen.frame)
            v.overlay = self
            w.contentView = v
            w.setFrame(screen.frame, display: false)
            w.orderFrontRegardless()
            windows.append(w)
            views.append(v)
        }
        buildCaption()
        buildAsk()
    }

    // MARK: coordinates — AX/CG use a top-left origin on the main screen; AppKit uses bottom-left.

    private var mainHeight: CGFloat { NSScreen.screens.first?.frame.height ?? 0 }
    func toAppKit(x: Double, y: Double, w: Double, h: Double) -> NSRect {
        NSRect(x: x, y: Double(mainHeight) - y - h, width: w, height: h)
    }
    func toAppKit(x: Double, y: Double) -> NSPoint { NSPoint(x: x, y: Double(mainHeight) - y) }

    func color(for style: String) -> NSColor {
        switch style {
        case "risk": return self.style.risk
        case "point": return self.style.point
        default: return self.style.accent
        }
    }

    private func redraw() { views.forEach { $0.needsDisplay = true } }

    // MARK: drawing commands

    func setHighlight(x: Double, y: Double, w: Double, h: Double, label: String, style: String) {
        highlight = (toAppKit(x: x, y: y, w: w, h: h), label, style)
        redraw()
    }

    func clear() {
        highlight = nil
        cursor = nil
        ripple = nil
        animTimer?.invalidate()
        redraw()
    }

    /// Glide the ghost cursor to (x, y) over `ms` (ease-in-out), then call done.
    func moveCursor(x: Double, y: Double, ms: Int, style: String, done: @escaping () -> Void) {
        cursorColor = color(for: style)
        let target = toAppKit(x: x, y: y)
        animTimer?.invalidate()
        guard ms > 0, let from = cursor else {
            cursor = target
            redraw()
            done()
            return
        }
        let t0 = Date()
        let dur = Double(ms) / 1000
        animTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] timer in
            guard let self else { return timer.invalidate() }
            let t = min(1, Date().timeIntervalSince(t0) / dur)
            let e = t < 0.5 ? 2 * t * t : 1 - pow(-2 * t + 2, 2) / 2
            self.cursor = NSPoint(x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e)
            self.redraw()
            if t >= 1 {
                timer.invalidate()
                done()
            }
        }
    }

    func showRipple(x: Double, y: Double) {
        ripple = (toAppKit(x: x, y: y), Date())
        var frames = 0
        Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] timer in
            frames += 1
            self?.redraw()
            if frames > 24 {
                timer.invalidate()
                self?.ripple = nil
                self?.redraw()
            }
        }
    }

    // MARK: caption bar (+ Stop)

    private func styledBox() -> NSView {
        let box = NSView()
        box.wantsLayer = true
        box.layer?.backgroundColor = style.captionBg.cgColor
        box.layer?.cornerRadius = 14
        return box
    }

    private func buildCaption() {
        let box = styledBox()
        captionText.font = NSFont.systemFont(ofSize: 15, weight: .medium)
        captionText.textColor = style.captionFg
        captionText.lineBreakMode = .byTruncatingTail
        captionText.maximumNumberOfLines = 2
        stopButton.bezelStyle = .rounded
        stopButton.setAccessibilityIdentifier("pilot-stop")
        stopButton.target = self
        stopButton.action = #selector(stopClicked)
        for v in [captionText, stopButton] {
            v.translatesAutoresizingMaskIntoConstraints = false
            box.addSubview(v)
        }
        NSLayoutConstraint.activate([
            captionText.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 18),
            captionText.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            stopButton.leadingAnchor.constraint(equalTo: captionText.trailingAnchor, constant: 14),
            stopButton.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -10),
            stopButton.centerYAnchor.constraint(equalTo: box.centerYAnchor),
        ])
        captionPanel.contentView = box
    }

    /// kind: info | listen | speak | done | fail | ask. Empty text hides the bar.
    func setCaption(_ text: String, kind: String, showStop: Bool, hideAfterMs: Int) {
        hideCaptionWork?.cancel()
        guard !text.isEmpty else {
            captionPanel.orderOut(nil)
            return
        }
        let icon = ["listen": "🎙 ", "speak": "🔊 ", "done": "✓ ", "fail": "✕ ", "ask": "⚠︎ ", "point": "👉 "][kind] ?? "● "
        captionText.stringValue = icon + text
        stopButton.isHidden = !showStop
        let textW = min(860, captionText.intrinsicContentSize.width)
        let width = textW + 36 + (showStop ? 84 : 0)
        let screen = NSScreen.screens.first?.visibleFrame ?? .zero
        captionPanel.setFrame(NSRect(x: screen.midX - width / 2, y: screen.minY + 28, width: width, height: 46), display: true)
        captionPanel.orderFrontRegardless()
        if hideAfterMs > 0 {
            let work = DispatchWorkItem { [weak self] in self?.captionPanel.orderOut(nil) }
            hideCaptionWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(hideAfterMs), execute: work)
        }
    }

    @objc private func stopClicked() { emit(["t": "stop_clicked"]) }

    // MARK: review banner (Allow / Don't)

    private func buildAsk() {
        let box = styledBox()
        box.layer?.borderColor = style.risk.cgColor
        box.layer?.borderWidth = 2
        askText.font = NSFont.systemFont(ofSize: 15, weight: .semibold)
        askText.textColor = style.captionFg
        allowButton.bezelStyle = .rounded
        allowButton.setAccessibilityIdentifier("pilot-allow")
        allowButton.target = self
        allowButton.action = #selector(allowClicked)
        denyButton.bezelStyle = .rounded
        denyButton.setAccessibilityIdentifier("pilot-deny")
        denyButton.target = self
        denyButton.action = #selector(denyClicked)
        denyButton.keyEquivalent = "\u{1b}"
        for v in [askText, allowButton, denyButton] {
            v.translatesAutoresizingMaskIntoConstraints = false
            box.addSubview(v)
        }
        NSLayoutConstraint.activate([
            askText.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 18),
            askText.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            askText.widthAnchor.constraint(lessThanOrEqualToConstant: 640),
            denyButton.leadingAnchor.constraint(equalTo: askText.trailingAnchor, constant: 16),
            denyButton.centerYAnchor.constraint(equalTo: box.centerYAnchor),
            allowButton.leadingAnchor.constraint(equalTo: denyButton.trailingAnchor, constant: 8),
            allowButton.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -12),
            allowButton.centerYAnchor.constraint(equalTo: box.centerYAnchor),
        ])
        askPanel.contentView = box
    }

    func ask(id: Int, text: String) {
        askId = id
        askText.stringValue = text
        let width = min(640, askText.intrinsicContentSize.width) + 36 + 170
        let screen = NSScreen.screens.first?.visibleFrame ?? .zero
        askPanel.setFrame(NSRect(x: screen.midX - width / 2, y: screen.minY + 84, width: width, height: 56), display: true)
        askPanel.orderFrontRegardless()
    }

    func dismissAsk() {
        askId = 0
        askPanel.orderOut(nil)
    }

    @objc private func allowClicked() { answer(true) }
    @objc private func denyClicked() { answer(false) }
    private func answer(_ allow: Bool) {
        guard askId != 0 else { return }
        emit(["t": "answer", "id": askId, "allow": allow])
        dismissAsk()
    }

    func applyStyle(_ c: [String: Any]) {
        if let s = c["accent"] as? String { style.accent = nsColor(s, style.accent) }
        if let s = c["risk"] as? String { style.risk = nsColor(s, style.risk) }
        if let s = c["point"] as? String { style.point = nsColor(s, style.point) }
        if let s = c["caption_bg"] as? String { style.captionBg = nsColor(s, style.captionBg) }
        if let s = c["caption_fg"] as? String { style.captionFg = nsColor(s, style.captionFg) }
        captionPanel.contentView?.layer?.backgroundColor = style.captionBg.cgColor
        askPanel.contentView?.layer?.backgroundColor = style.captionBg.cgColor
        askPanel.contentView?.layer?.borderColor = style.risk.cgColor
        captionText.textColor = style.captionFg
        askText.textColor = style.captionFg
        redraw()
    }
}
