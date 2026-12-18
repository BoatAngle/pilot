// One fast read of an app's working window: every useful element with its name, value, state, frame and a
// handle that later presses and typing use directly (no second search). All attributes of an element come in
// one request (AXUIElementCopyMultipleAttributeValues) instead of one each.
import ApplicationServices
import Cocoa

@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ element: AXUIElement, _ out: UnsafeMutablePointer<CGWindowID>) -> AXError

private let attrNames: [String] = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute,
    "AXIdentifier", kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute, kAXPositionAttribute,
    kAXSizeAttribute, kAXChildrenAttribute, "AXPlaceholderValue", kAXHelpAttribute,
]
private let attrArray = attrNames as CFArray

/// Elements of recent snapshots, by handle = generation * 10000 + index.
private var snapGen = 0
private var snapStore: [Int: [AXUIElement]] = [:]

func elementFor(_ h: Int) -> AXUIElement? {
    if let e = handles[h] { return e }
    if let list = snapStore[h / 10000], h % 10000 < list.count { return list[h % 10000] }
    return nil
}

func windowId(_ w: AXUIElement) -> Int {
    var id: CGWindowID = 0
    return _AXUIElementGetWindow(w, &id) == .success ? Int(id) : 0
}

private func str(_ v: Any?) -> String? {
    if let s = v as? String { return s.isEmpty ? nil : s }
    if let a = v as? NSAttributedString { return a.string.isEmpty ? nil : a.string }
    return nil
}

private func point(_ v: Any?) -> CGPoint? {
    guard let v = v as CFTypeRef?, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
}

private func size(_ v: Any?) -> CGSize? {
    guard let v = v as CFTypeRef?, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var s = CGSize.zero
    return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
}

private func elements(_ e: AXUIElement, _ attr: String) -> [AXUIElement]? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(e, attr as CFString, &v) == .success else { return nil }
    return v as? [AXUIElement]
}

private func canPress(_ e: AXUIElement) -> Bool {
    var names: CFArray?
    guard AXUIElementCopyActionNames(e, &names) == .success, let list = names as? [String] else { return false }
    return list.contains(kAXPressAction) || list.contains("AXOpen")
}

/// Browsers and Electron apps build their page tree only when asked.
private var enabledPids = Set<Int>()
private func enableWebTree(_ app: AXUIElement, _ pid: Int) {
    guard enabledPids.insert(pid).inserted else { return }
    AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    let id = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier ?? ""
    if id.contains("chrome") || id.contains("Chrome") || id.contains("chromium") || id.contains("edgemac") || id.contains("brave") || id.contains("Safari") {
        AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    }
}

private func describeWindow(_ w: AXUIElement) -> [String: Any] {
    var d: [String: Any] = ["id": windowId(w), "title": axString(w, kAXTitleAttribute) ?? ""]
    if let f = frameOf(w) { d["x"] = f.minX; d["y"] = f.minY; d["w"] = f.width; d["h"] = f.height }
    if let s = axString(w, kAXSubroleAttribute) { d["sub"] = s }
    if axBool(w, kAXMinimizedAttribute) == true { d["min"] = true }
    return d
}

private func isRealWindow(_ info: [String: Any]) -> Bool {
    ["AXStandardWindow", "AXDialog", "AXSystemDialog", "AXFloatingWindow"].contains(info["sub"] as? String ?? "")
}

/// Which window to read: one that just appeared, else the one focus moved to, else the same as before,
/// else the focused, main or largest one.
private func chooseWindow(_ app: AXUIElement, _ wins: [(el: AXUIElement, info: [String: Any])], _ cmd: [String: Any], _ focusedId: Int) -> Int? {
    let open = wins.indices.filter { wins[$0].info["min"] == nil && ((wins[$0].info["w"] as? CGFloat) ?? 0) > 60 && ((wins[$0].info["h"] as? CGFloat) ?? 0) > 40 }
    // Suggestion lists, tooltips and name editors are windows too, but not ones to work in (they are read along).
    let real = open.filter { isRealWindow(wins[$0].info) }
    let usable = real.isEmpty ? open : real
    func idx(_ id: Int) -> Int? { id == 0 ? nil : usable.first { wins[$0].info["id"] as? Int == id } }
    if let t = cmd["prefer_title"] as? String, let i = usable.first(where: { wins[$0].info["title"] as? String == t }) { return i }
    if let known = cmd["known"] as? [Int], !known.isEmpty, let i = usable.first(where: { !known.contains(wins[$0].info["id"] as? Int ?? 0) }) { return i }
    if let last = cmd["last_focus"] as? Int, focusedId != 0, focusedId != last, let i = idx(focusedId) { return i }
    if let cur = cmd["win"] as? Int, let i = idx(cur) { return i }
    if let i = idx(focusedId) { return i }
    var mv: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXMainWindowAttribute as CFString, &mv) == .success, let m = mv, let i = idx(windowId(m as! AXUIElement)) { return i }
    return usable.max { a, b in
        let fa = wins[a].info, fb = wins[b].info
        return ((fa["w"] as? CGFloat) ?? 0) * ((fa["h"] as? CGFloat) ?? 0) < ((fb["w"] as? CGFloat) ?? 0) * ((fb["h"] as? CGFloat) ?? 0)
    }
}

func snap(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int else { return reply(cmd, t0, false, "bad request") }
    let budget = (cmd["budget_ms"] as? Double ?? 700) / 1000
    let maxEls = cmd["max"] as? Int ?? 1200
    let app = AXUIElementCreateApplication(pid_t(pid))
    enableWebTree(app, pid)

    snapGen += 1
    let gen = snapGen
    var store: [AXUIElement] = []
    var out: [[String: Any]] = []
    var visited = 0
    var offscreen = 0
    var truncated = false
    var busy = false
    var pressChecks = 0
    var focusIndex = -1
    var place: String? = nil
    var placeTries = 0
    let finder = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier == "com.apple.finder"
    let toggles: Set<String> = ["AXCheckBox", "AXRadioButton", "AXSwitch", "AXToggle", "AXDisclosureTriangle"]

    func visit(_ e: AXUIElement, _ depth: Int, _ clipIn: CGRect, _ web: Bool) {
        if depth > 70 || out.count >= maxEls || Date().timeIntervalSince(t0) > budget { truncated = true; return }
        visited += 1
        var vals: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(e, attrArray, AXCopyMultipleAttributeOptions(rawValue: 0), &vals) == .success, let a = vals as? [Any], a.count == attrNames.count else { return }
        var role = (a[0] as? String) ?? "AXUnknown"
        let sub = a[1] as? String
        switch sub {
        case "AXSearchField", "AXSecureTextField", "AXSwitch", "AXToggle": role = sub!
        case "AXTabButton": role = "AXTab"
        default: break
        }
        if (role == "AXMenuBar" && !web) || role == "AXScrollBar" || sub == "AXCloseButton" || sub == "AXMinimizeButton" || sub == "AXZoomButton" || sub == "AXFullScreenButton" { return }
        var clip = clipIn
        var frame: CGRect?
        if let p = point(a[9]), let s = size(a[10]) { frame = CGRect(origin: p, size: s) }
        if let f = frame, f.width > 0, f.height > 0, role != "AXMenu", role != "AXMenuItem" {
            // Far outside what its scroll area shows: skip it and everything in it. One screenful past the edge is
            // kept, so a whole form can be filled without scrolling first.
            let near = clip.insetBy(dx: -clip.width * 0.5, dy: -clip.height)
            if !near.intersects(f) { offscreen += 1; return }
        }
        if role == "AXMenu" { clip = CGRect(x: -1e5, y: -1e5, width: 2e5, height: 2e5) }
        if role == "AXScrollArea", let f = frame, f.width > 0 { clip = clip.intersection(f) }
        var isWeb = web
        if role == "AXWebArea" {
            isWeb = true
            if axBool(e, "AXElementBusy") == true { busy = true }
        }
        let idx = out.count
        var it: [String: Any] = ["d": depth, "r": String(role.dropFirst(2)), "i": idx]
        store.append(e)
        if isWeb, role == "AXGroup", let sb = sub, sb.hasSuffix("Dialog") { it["dlg"] = 1 }
        if let s = str(a[2]) { it["t"] = String(s.prefix(200)) }
        if let s = str(a[3]) { it["l"] = String(s.prefix(200)) }
        if let s = str(a[5]) { it["id"] = String(cleanId(s).prefix(80)) }
        if let s = str(a[12]) { it["ph"] = String(s.prefix(80)) }
        if let s = str(a[13]) { it["help"] = String(s.prefix(80)) }
        if (a[6] as? NSNumber)?.boolValue == false { it["dis"] = 1 }
        if (a[8] as? NSNumber)?.boolValue == true { it["sel"] = 1 }
        if (a[7] as? NSNumber)?.boolValue == true, role != "AXWindow", role != "AXWebArea", role != "AXGroup" { it["foc"] = 1; focusIndex = idx }
        if let f = frame, sane(f) { it["f"] = [Int(f.minX), Int(f.minY), Int(f.width), Int(f.height)] }
        if toggles.contains(role) || role == "AXTab" {
            if let n = a[4] as? NSNumber { it["on"] = n.intValue } else if let s = a[4] as? String { it["v"] = s }
        } else if let s = str(a[4]) {
            it["v"] = String(s.prefix(role == "AXTextArea" ? 4000 : 400))
            if role == "AXTextArea" { it["len"] = s.count }
        } else if let n = a[4] as? NSNumber, CFGetTypeID(n) != AXUIElementGetTypeID() {
            it["v"] = n.stringValue
        }
        if place == nil, placeTries < 4, role == "AXTextField", !isWeb, finder {
            // Finder doesn't say which folder a window shows, but its items know where they are.
            placeTries += 1
            var u: CFTypeRef?
            if AXUIElementCopyAttributeValue(e, kAXURLAttribute as CFString, &u) == .success, let url = u as? URL { place = url.deletingLastPathComponent().path }
        }
        if ["AXSlider", "AXIncrementor", "AXStepper", "AXLevelIndicator", "AXProgressIndicator"].contains(role) {
            // What the control shows ("5", "41%"), which can be quite different from its raw number.
            var vd: CFTypeRef?
            if AXUIElementCopyAttributeValue(e, kAXValueDescriptionAttribute as CFString, &vd) == .success, let s = vd as? String, !s.isEmpty { it["vd"] = String(s.prefix(60)).replacingOccurrences(of: "\t", with: " ") }
        }
        if role == "AXTextArea" || role == "AXTextField" || role == "AXSearchField" || role == "AXComboBox" {
            if role == "AXTextField", !isWeb {
                var settable: DarwinBoolean = false
                if AXUIElementIsAttributeSettable(e, kAXValueAttribute as CFString, &settable) == .success, settable.boolValue { it["ed"] = 1 }
            }
            if role == "AXTextArea" {
                var r: CFTypeRef?
                if AXUIElementCopyAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, &r) == .success, let rv = r, CFGetTypeID(rv) == AXValueGetTypeID() {
                    var range = CFRange()
                    if AXValueGetValue(rv as! AXValue, .cfRange, &range) { it["caret"] = range.location; it["seln"] = range.length }
                }
                if it["v"] == nil { it["len"] = 0 }
            }
            // A label that is its own text element (AppKit forms).
            if it["l"] == nil, it["t"] == nil {
                var tv: CFTypeRef?
                if AXUIElementCopyAttributeValue(e, kAXTitleUIElementAttribute as CFString, &tv) == .success, let t = tv, CFGetTypeID(t) == AXUIElementGetTypeID() {
                    if let s = axString(t as! AXUIElement, kAXValueAttribute) ?? axString(t as! AXUIElement, kAXTitleAttribute), !s.isEmpty { it["l"] = String(s.prefix(80)) }
                }
            }
        }
        // Plain containers, pictures and text can be clickable too (web pages, custom controls): ask.
        if role == "AXGroup" || role == "AXImage" || role == "AXStaticText" || role == "AXCell" || role == "AXHeading", isWeb || role == "AXImage" || role == "AXGroup", pressChecks < 400 {
            pressChecks += 1
            if canPress(e) { it["p"] = 1 }
        }
        out.append(it)
        if role == "AXTextField" || role == "AXSearchField" || role == "AXTextArea" || role == "AXStaticText" || toggles.contains(role) {
            // Nothing of interest inside, except a menu opened on it.
            for k in a[11] as? [AXUIElement] ?? [] where axString(k, kAXRoleAttribute) == "AXMenu" { visit(k, depth + 1, clip, isWeb) }
            return
        }
        // Tables and lists: only the rows near the visible part.
        var kids: [AXUIElement]?
        if role == "AXTable" || role == "AXOutline" {
            let all = elements(e, kAXRowsAttribute)
            // A short list is given whole (no scrolling needed to use it); a long one as far as it is visible.
            let short = (all?.count ?? 0) <= 60
            let rows = short && all != nil ? all : elements(e, kAXVisibleRowsAttribute)
            if short { clip = CGRect(x: -1e5, y: -1e5, width: 2e5, height: 2e5) }
            if let total = all?.count, let shown = rows?.count, total > shown { out[idx]["more"] = total - shown }
            kids = rows
            if let header = elements(e, "AXHeader") { kids = header + (rows ?? []) }
            if rows == nil || rows!.isEmpty { kids = a[11] as? [AXUIElement] }
        } else {
            kids = a[11] as? [AXUIElement]
        }
        for k in kids ?? [] { visit(k, depth + 1, clip, isWeb) }
    }

    let wins = (elements(app, kAXWindowsAttribute) ?? []).map { (el: $0, info: describeWindow($0)) }
    var focusedId = 0
    var fw: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &fw) == .success, let w = fw { focusedId = windowId(w as! AXUIElement) }
    let big = CGRect(x: -1e5, y: -1e5, width: 2e5, height: 2e5)
    var chosen: [String: Any]?
    if let i = chooseWindow(app, wins, cmd, focusedId) {
        chosen = wins[i].info
        let mine = frameOf(wins[i].el) ?? big
        visit(wins[i].el, 0, mine, false)
        // Small helper windows on top of it: a file's name editor, a list of suggestions.
        for (j, w) in wins.enumerated() where j != i && !isRealWindow(w.info) && w.info["min"] == nil {
            if let f = frameOf(w.el), f.width > 4, f.height > 4, f.intersects(mine), f.width * f.height < mine.width * mine.height * 0.6 {
                let at = out.count
                visit(w.el, 0, f, false)
                if at < out.count { out[at]["aux"] = 1 }
            }
        }
    }
    // An open menu (context menu, menu bar menu) is not part of the window.
    for k in elements(app, kAXChildrenAttribute) ?? [] {
        let r = axString(k, kAXRoleAttribute)
        if r == "AXMenu" { visit(k, 0, big, false) }
        if r == "AXWindow", chosen == nil { visit(k, 0, frameOf(k) ?? big, false) }
    }
    // Where keys go. (Many apps mark every cell as focused, so the attribute alone doesn't say.)
    var fe: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &fe) == .success, let f = fe {
        if let i = store.firstIndex(where: { CFEqual($0, f) }) { focusIndex = i } else { focusIndex = -1 }
    }
    // A context menu opened by a right click belongs to nothing in the window; the pointer is on or beside it.
    if !out.contains(where: { $0["r"] as? String == "MenuItem" }), let at = CGEvent(source: nil)?.location {
        for (dx, dy) in [(12.0, 12.0), (30.0, 40.0), (-12.0, 12.0), (12.0, -12.0)] {
            var hit: AXUIElement?
            guard AXUIElementCopyElementAtPosition(app, Float(at.x + dx), Float(at.y + dy), &hit) == .success, var cur = hit else { continue }
            var menu: AXUIElement?
            for _ in 0..<6 {
                let r = axString(cur, kAXRoleAttribute)
                if r == "AXMenu" { menu = cur; break }
                if r != "AXMenuItem" { break }
                var p: CFTypeRef?
                guard AXUIElementCopyAttributeValue(cur, kAXParentAttribute as CFString, &p) == .success, let parent = p else { break }
                cur = parent as! AXUIElement
            }
            if let m = menu { visit(m, 0, big, false); break }
        }
    }
    var menus: [String] = []
    var mb: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXMenuBarAttribute as CFString, &mb) == .success, let bar = mb, CFGetTypeID(bar) == AXUIElementGetTypeID() {
        for m in elements(bar as! AXUIElement, kAXChildrenAttribute) ?? [] {
            if let t = axString(m, kAXTitleAttribute), !t.isEmpty { menus.append(t) }
        }
    }
    snapStore[gen] = store
    // Kept for a while: one dropdown choice alone can read the window a dozen times.
    for g in snapStore.keys where g < gen - 80 { snapStore.removeValue(forKey: g) }
    var extra: [String: Any] = ["gen": gen, "els": out, "windows": wins.map { $0.info }, "menus": menus, "focused_window": focusedId, "visited": visited]
    if let c = chosen { extra["window"] = c }
    if place == nil, let w = wins.first(where: { $0.info["id"] as? Int == chosen?["id"] as? Int })?.el {
        var d: CFTypeRef?
        if AXUIElementCopyAttributeValue(w, kAXDocumentAttribute as CFString, &d) == .success, let s = d as? String, let url = URL(string: s), url.isFileURL { place = url.path }
    }
    if let p = place { extra["place"] = (p as NSString).abbreviatingWithTildeInPath }
    if offscreen > 0 { extra["offscreen"] = offscreen }
    if truncated { extra["truncated"] = true }
    if busy { extra["busy"] = true }
    if focusIndex >= 0 { extra["focus"] = focusIndex }
    reply(cmd, t0, true, "ok", extra)
}

/// macOS's own questions ("Allow X to use the microphone?") belong to helper processes, not to the app they are about.
func prompts(_ cmd: [String: Any]) {
    let t0 = Date()
    var found: [[String: Any]] = []
    for w in CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [] {
        guard let owner = w[kCGWindowOwnerName as String] as? String, ["UserNotificationCenter", "CoreServicesUIAgent", "SecurityAgent"].contains(owner),
              let pid = w[kCGWindowOwnerPID as String] as? Int, let b = w[kCGWindowBounds as String] as? [String: Any],
              let width = b["Width"] as? Double, let height = b["Height"] as? Double, width > 120, height > 60 else { continue }
        found.append(["pid": pid, "owner": owner, "window": w[kCGWindowNumber as String] as? Int ?? 0])
    }
    reply(cmd, t0, true, "ok", ["prompts": found])
}

// MARK: - Menu commands by path ("File > Export as PDF…")

/// Some apps report endless or undefined sizes; turning those into whole numbers would crash.
func sane(_ r: CGRect) -> Bool {
    [r.minX, r.minY, r.width, r.height].allSatisfy { $0.isFinite && abs($0) < 1_000_000 }
}

private func normTitle(_ s: String) -> String {
    s.replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "").trimmingCharacters(in: .whitespaces).lowercased()
}

/// Press a menu bar command by its path without opening the menus. A path that ends at a menu lists its items.
func menuPath(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int, let path = cmd["path"] as? [String], !path.isEmpty else { return reply(cmd, t0, false, "bad request") }
    let app = AXUIElementCreateApplication(pid_t(pid))
    var mb: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXMenuBarAttribute as CFString, &mb) == .success, let bar = mb else { return reply(cmd, t0, false, "no menu bar") }
    let activate = (cmd["activate"] as? Bool) ?? false
    let previous = NSWorkspace.shared.frontmostApplication
    var brought = false
    if activate, previous?.processIdentifier != pid_t(pid), let target = NSRunningApplication(processIdentifier: pid_t(pid)) {
        target.activate(options: [])
        brought = true
        for _ in 0..<20 { if target.isActive { break }; Thread.sleep(forTimeInterval: 0.015) }
    }
    defer { if brought, let p = previous, (cmd["restore"] as? Bool) ?? true { Thread.sleep(forTimeInterval: 0.1); p.activate(options: []) } }
    /// Titles of a menu's items, looking through the AXMenu in between.
    func items(_ e: AXUIElement) -> [AXUIElement] {
        var list: [AXUIElement] = []
        for k in elements(e, kAXChildrenAttribute) ?? [] {
            if axString(k, kAXRoleAttribute) == "AXMenu" { list += elements(k, kAXChildrenAttribute) ?? [] } else { list.append(k) }
        }
        return list
    }
    var cur = bar as! AXUIElement
    var done: [String] = []
    for part in path {
        let kids = items(cur)
        let want = normTitle(part)
        let titled = kids.compactMap { k -> (AXUIElement, String)? in
            guard let t = axString(k, kAXTitleAttribute), !t.isEmpty else { return nil }
            return (k, t)
        }
        let hit = titled.first { normTitle($0.1) == want } ?? { let c = titled.filter { normTitle($0.1).hasPrefix(want) }; return c.count == 1 ? c[0] : nil }()
        guard let h = hit else {
            return reply(cmd, t0, false, "no \"\(part)\" in \(done.isEmpty ? "the menu bar" : done.joined(separator: " > "))", ["items": titled.map { $0.1 }])
        }
        cur = h.0
        done.append(h.1)
    }
    let sub = items(cur)
    if !sub.isEmpty {
        return reply(cmd, t0, true, "listed", ["items": sub.compactMap { k -> String? in
            guard let t = axString(k, kAXTitleAttribute), !t.isEmpty else { return nil }
            // (No tick marks: apps update those only when the menu really opens.)
            return t + (axBool(k, kAXEnabledAttribute) == false ? " (off)" : "")
        }, "path": done])
    }
    let enabled = axBool(cur, kAXEnabledAttribute) ?? true
    if cmd["press"] as? Bool == false {
        var mark: CFTypeRef?
        let ticked = AXUIElementCopyAttributeValue(cur, kAXMenuItemMarkCharAttribute as CFString, &mark) == .success && !((mark as? String) ?? "").isEmpty
        return reply(cmd, t0, true, "seen", ["path": done, "enabled": enabled, "ticked": ticked])
    }
    let r = AXUIElementPerformAction(cur, kAXPressAction as CFString)
    reply(cmd, t0, r == .success, r == .success ? "pressed" : "AX error \(r.rawValue)", ["path": done, "enabled": enabled])
}

// MARK: - Opening things, coming to the front, real mouse input

private func appURL(_ name: String) -> URL? {
    let ws = NSWorkspace.shared
    if name.range(of: #"^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+){2,}$"#, options: .regularExpression) != nil, let u = ws.urlForApplication(withBundleIdentifier: name) { return u }
    let want = name.lowercased().replacingOccurrences(of: ".app", with: "")
    if let r = ws.runningApplications.first(where: { $0.activationPolicy == .regular && $0.localizedName?.lowercased() == want }), let u = r.bundleURL { return u }
    let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities", NSHomeDirectory() + "/Applications", "/System/Library/CoreServices"]
    var partial: URL?
    for d in dirs {
        for f in (try? FileManager.default.contentsOfDirectory(atPath: d)) ?? [] where f.hasSuffix(".app") {
            let base = f.dropLast(4).lowercased()
            if base == want { return URL(fileURLWithPath: d + "/" + f) }
            if partial == nil, base.hasSuffix(" " + want) || base.hasPrefix(want + " ") { partial = URL(fileURLWithPath: d + "/" + f) }
        }
    }
    return partial
}

/// Open an app by name, or a file or web address in its app, without bringing it to the front (unless front is set).
func openThing(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let what = cmd["what"] as? String else { return reply(cmd, t0, false, "bad request") }
    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = (cmd["front"] as? Bool) ?? false
    cfg.addsToRecentItems = false
    let finish: (NSRunningApplication?, Error?) -> Void = { app, err in
        DispatchQueue.main.async {
            guard let a = app else { return reply(cmd, t0, false, err?.localizedDescription ?? "could not open") }
            reply(cmd, t0, true, "opened", ["pid": Int(a.processIdentifier), "name": a.localizedName ?? what, "bundle": a.bundleIdentifier ?? ""])
        }
    }
    var url: URL?
    if what.range(of: #"^([a-z][a-z0-9+.-]*://|x-apple\.systempreferences:|mailto:)"#, options: [.regularExpression, .caseInsensitive]) != nil { url = URL(string: what) }
    else if what.hasPrefix("/") || what.hasPrefix("~") {
        let p = (what as NSString).expandingTildeInPath
        if FileManager.default.fileExists(atPath: p) { url = URL(fileURLWithPath: p) } else { return reply(cmd, t0, false, "no file at \(what)") }
    }
    let with = (cmd["with"] as? String).flatMap(appURL)
    if let u = url {
        if u.pathExtension == "app" { return NSWorkspace.shared.openApplication(at: u, configuration: cfg, completionHandler: finish) }
        guard let a = with ?? NSWorkspace.shared.urlForApplication(toOpen: u) else { return reply(cmd, t0, false, "no app opens \(what)") }
        return NSWorkspace.shared.open([u], withApplicationAt: a, configuration: cfg, completionHandler: finish)
    }
    guard let a = appURL(what) else { return reply(cmd, t0, false, "no app called \"\(what)\"") }
    NSWorkspace.shared.openApplication(at: a, configuration: cfg, completionHandler: finish)
}

func activateApp(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int, let a = NSRunningApplication(processIdentifier: pid_t(pid)) else { return reply(cmd, t0, false, "no such app") }
    let prev = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
    if prev != pid_t(pid) {
        a.activate(options: [])
        for _ in 0..<40 { if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid_t(pid) { break }; RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
    }
    reply(cmd, t0, a.isActive, a.isActive ? "front" : "still behind", ["previous": Int(prev)])
}

private let keyCodes: [String: CGKeyCode] = [
    "return": 36, "tab": 48, "space": 49, "delete": 51, "escape": 53, "left": 123, "right": 124, "down": 125, "up": 126,
    "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "forwarddelete": 117,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
    "`": 50, ",": 43, ".": 47, "=": 24, "-": 27, "[": 33, "]": 30, ";": 41, "'": 39, "/": 44, "\\": 42,
]

/// Press a key (with modifiers) as the keyboard would. Goes to the app in front, so only used when that is the one.
func tapKey(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let key = cmd["key"] as? String, let code = keyCodes[key] else { return reply(cmd, t0, false, "unknown key") }
    if let pid = cmd["pid"] as? Int, NSWorkspace.shared.frontmostApplication?.processIdentifier != pid_t(pid) { return reply(cmd, t0, false, "not in front") }
    var flags: CGEventFlags = []
    for m in cmd["mods"] as? [String] ?? [] {
        switch m { case "cmd": flags.insert(.maskCommand); case "shift": flags.insert(.maskShift); case "option": flags.insert(.maskAlternate); case "ctrl": flags.insert(.maskControl); default: break }
    }
    if code >= 123 && code <= 126 { flags.insert(.maskNumericPad); flags.insert(.maskSecondaryFn) }
    let src = CGEventSource(stateID: .combinedSessionState)
    // Apps that draw their own window (Blender, games) watch the modifier keys themselves go down and up.
    let holding: [(CGKeyCode, CGEventFlags)] = (cmd["real"] as? Bool) == true
        ? [(59, .maskControl), (58, .maskAlternate), (56, .maskShift), (55, .maskCommand)].filter { flags.contains($0.1) } : []
    var now: CGEventFlags = []
    for (k, f) in holding {
        now.insert(f)
        if let e = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: true) { e.flags = now; e.post(tap: .cghidEventTap); usleep(12_000) }
    }
    for down in [true, false] {
        guard let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down) else { continue }
        e.flags = flags
        e.post(tap: .cghidEventTap)
        usleep(down ? ((cmd["real"] as? Bool) == true ? 30_000 : 12_000) : 6_000)
    }
    for (k, f) in holding.reversed() {
        now.remove(f)
        if let e = CGEvent(keyboardEventSource: src, virtualKey: k, keyDown: false) { e.flags = now; e.post(tap: .cghidEventTap); usleep(8_000) }
    }
    reply(cmd, t0, true, "pressed")
}

/// Real mouse input at a screen point (the pointer moves and comes back). Used only when the app is in front.
func mouse(_ cmd: [String: Any]) {
    let t0 = Date()
    let x = num(cmd["x"]), y = num(cmd["y"])
    let src = CGEventSource(stateID: .combinedSessionState)
    let before = CGEvent(source: nil)?.location
    let p = CGPoint(x: x, y: y)
    let kind = cmd["kind"] as? String ?? "click"
    var held: CGEventFlags = []
    for m in cmd["mods"] as? [String] ?? [] {
        switch m {
        case "cmd": held.insert(.maskCommand)
        case "shift": held.insert(.maskShift)
        case "option": held.insert(.maskAlternate)
        case "ctrl": held.insert(.maskControl)
        default: break
        }
    }
    func post(_ type: CGEventType, _ at: CGPoint, _ button: CGMouseButton, _ clicks: Int64) {
        guard let e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: at, mouseButton: button) else { return }
        e.flags = held
        e.setIntegerValueField(.mouseEventClickState, value: clicks)
        e.post(tap: .cghidEventTap)
    }
    post(.mouseMoved, p, .left, 0)
    usleep(12_000)
    switch kind {
    case "move": break
    case "right":
        post(.rightMouseDown, p, .right, 1); usleep(20_000); post(.rightMouseUp, p, .right, 1)
    case "double":
        for n in 1...2 { post(.leftMouseDown, p, .left, Int64(n)); usleep(12_000); post(.leftMouseUp, p, .left, Int64(n)); usleep(40_000) }
    case "drag":
        let q = CGPoint(x: num(cmd["x2"]), y: num(cmd["y2"]))
        post(.leftMouseDown, p, .left, 1)
        usleep(120_000)
        let steps = 18
        for i in 1...steps {
            let f = Double(i) / Double(steps)
            post(.leftMouseDragged, CGPoint(x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f), .left, 1)
            usleep(14_000)
        }
        usleep(160_000)
        post(.leftMouseUp, q, .left, 1)
    default:
        post(.leftMouseDown, p, .left, 1); usleep(20_000); post(.leftMouseUp, p, .left, 1)
    }
    if kind != "right", (cmd["restore"] as? Bool) ?? true, let b = before { // a context menu follows the pointer: leave it there
        usleep(30_000)
        CGWarpMouseCursorPosition(b)
    }
    reply(cmd, t0, true, kind)
}

/// Scroll by about a page: moves the scroll bar of the enclosing scroll area (works in the background).
func scrollArea(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int else { return reply(cmd, t0, false, "bad request") }
    let dir = cmd["direction"] as? String ?? "down"
    let vertical = dir == "up" || dir == "down"
    let barAttr = vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute
    func bar(_ area: AXUIElement) -> AXUIElement? {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(area, barAttr as CFString, &v) == .success, let b = v, CFGetTypeID(b) == AXUIElementGetTypeID() else { return nil }
        return (b as! AXUIElement)
    }
    var area: AXUIElement?
    if let h = cmd["handle"] as? Int, var cur = elementFor(h) {
        for _ in 0..<40 {
            if axString(cur, kAXRoleAttribute) == "AXScrollArea", bar(cur) != nil { area = cur; break }
            var p: CFTypeRef?
            guard AXUIElementCopyAttributeValue(cur, kAXParentAttribute as CFString, &p) == .success, let parent = p else { break }
            cur = parent as! AXUIElement
        }
    } else {
        // The largest scroll area of the window that can scroll this way.
        let app = AXUIElementCreateApplication(pid_t(pid))
        let win = (elements(app, kAXWindowsAttribute) ?? []).first { windowId($0) == cmd["win"] as? Int ?? 0 }
        var best: CGFloat = 0
        func visit(_ e: AXUIElement, _ d: Int) {
            if d > 14 || Date().timeIntervalSince(t0) > 0.3 { return }
            if axString(e, kAXRoleAttribute) == "AXScrollArea", bar(e) != nil, let f = frameOf(e), f.width * f.height > best { best = f.width * f.height; area = e }
            for k in elements(e, kAXChildrenAttribute) ?? [] { visit(k, d + 1) }
        }
        if let w = win { visit(w, 0) }
    }
    guard let a = area, let b = bar(a), let before = Double(axString(b, kAXValueAttribute) ?? "") else { return reply(cmd, t0, false, "nothing to scroll by its scroll bar") }
    var step = 0.3
    if let content = elements(a, kAXContentsAttribute)?.first, let cf = frameOf(content), let af = frameOf(a) {
        let total = vertical ? cf.height : cf.width, seen = vertical ? af.height : af.width
        if total > seen + 1 { step = min(1, Double(seen / (total - seen)) * 0.85) }
    }
    let next = max(0, min(1, before + (dir == "down" || dir == "right" ? step : -step)))
    let r = AXUIElementSetAttributeValue(b, kAXValueAttribute as CFString, next as CFNumber)
    reply(cmd, t0, r == .success, r == .success ? (next == before ? "already at the end" : "scrolled") : "AX error \(r.rawValue)", ["at": next, "was": before])
}

/// Set an element's value directly: sliders, steppers, and text fields that ignore typing.
func setValue(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let h = cmd["handle"] as? Int, let e = elementFor(h) else { return reply(cmd, t0, false, "stale handle") }
    let r: AXError
    if let n = cmd["number"] as? Double ?? (cmd["number"] as? Int).map(Double.init) {
        r = AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, n as CFNumber)
    } else {
        r = AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, (cmd["text"] as? String ?? "") as CFString)
    }
    usleep(20_000)
    reply(cmd, t0, r == .success, r == .success ? "set" : "AX error \(r.rawValue)", ["value": axString(e, kAXValueAttribute) ?? ""])
}

/// Value of one element now (to check that a press did something).
func peekValue(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let h = cmd["handle"] as? Int, let e = elementFor(h) else { return reply(cmd, t0, false, "stale handle") }
    var extra: [String: Any] = [:]
    if let v = axString(e, kAXValueAttribute) { extra["len"] = v.count; extra["value"] = v.count > 400 ? String(v.prefix(200)) + String(v.suffix(200)) : v }
    if let d = axString(e, kAXValueDescriptionAttribute), !d.isEmpty { extra["shows"] = d }
    if let s = axBool(e, kAXSelectedAttribute) { extra["selected"] = s }
    if let f = frameOf(e) { extra["x"] = f.minX; extra["y"] = f.minY; extra["w"] = f.width; extra["h"] = f.height }
    let alive = axString(e, kAXRoleAttribute) != nil
    reply(cmd, t0, alive, alive ? "ok" : "gone", extra)
}
