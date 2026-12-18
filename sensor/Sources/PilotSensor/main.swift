// pilot-sensor: streams what changes on the Mac as JSON lines on stdout.
//
//   {"t":"ax", ...}       accessibility notification from the watched app
//   {"t":"app", ...}      frontmost app changed
//   {"t":"pixels", ...}   screen regions that changed (ScreenCaptureKit dirty rects), batched per 150 ms
//   {"t":"user", ...}     real (hardware) keyboard/mouse input: the user is taking over
//   {"t":"kill"}          Esc pressed twice within 600 ms: stop everything
//
// Commands on stdin (one JSON object per line):
//   {"cmd":"watch","pid":123}      observe this app's accessibility notifications
//   {"cmd":"quit"}

import ApplicationServices
import Cocoa
import CoreMedia
import ScreenCaptureKit

setvbuf(stdout, nil, _IOLBF, 0)
let out = FileHandle.standardOutput
let emitLock = NSLock()

/// The same thing, with everything JSON can't hold replaced: half characters, not-a-number, unknown objects.
func writable(_ v: Any) -> Any {
    switch v {
    case let d as [String: Any]: return d.mapValues(writable)
    case let a as [Any]: return a.map(writable)
    case let s as String: return String(decoding: Array(s.utf16).map { $0 }, as: UTF16.self).unicodeScalars.filter { $0.value != 0 }.reduce(into: "") { $0.unicodeScalars.append($1) }
    case let b as Bool: return b
    case let n as NSNumber: return n.doubleValue.isFinite ? n : 0
    default: return String(describing: v)
    }
}

func emit(_ obj: [String: Any]) {
    var o = obj
    o["ts"] = (Date().timeIntervalSince1970 * 1000).rounded()
    // Some apps hand out broken text or undefined numbers. Never stay silent because of that: whoever asked is waiting.
    if !JSONSerialization.isValidJSONObject(o) { o = writable(o) as? [String: Any] ?? ["t": "error", "msg": "unreadable answer"] }
    var out1 = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
    if out1 == nil { out1 = try? JSONSerialization.data(withJSONObject: writable(o), options: [.sortedKeys]) }
    if out1 == nil { out1 = try? JSONSerialization.data(withJSONObject: ["t": "result", "req": obj["req"] as? Int ?? 0, "ok": false, "msg": "the answer could not be written", "ts": o["ts"] ?? 0]) }
    guard var data = out1 else { return }
    // Qt puts U+2029 between lines of text: an ordinary new line for everyone else.
    if data.range(of: Data([0xE2, 0x80, 0xA8])) != nil || data.range(of: Data([0xE2, 0x80, 0xA9])) != nil, let text = String(data: data, encoding: .utf8) {
        data = Data(text.replacingOccurrences(of: "\u{2028}", with: "\\n").replacingOccurrences(of: "\u{2029}", with: "\\n").utf8)
    }
    emitLock.lock()
    out.write(data)
    out.write("\n".data(using: .utf8)!)
    emitLock.unlock()
}

// MARK: - Accessibility notifications

var axObserver: AXObserver?
var watchedPid: pid_t = 0
let axNotifications: [String] = [
    kAXFocusedUIElementChangedNotification, kAXFocusedWindowChangedNotification,
    kAXWindowCreatedNotification, kAXUIElementDestroyedNotification,
    kAXValueChangedNotification, kAXTitleChangedNotification,
    kAXMenuOpenedNotification, kAXMenuClosedNotification, kAXMenuItemSelectedNotification,
    kAXSheetCreatedNotification, kAXCreatedNotification,
    kAXSelectedChildrenChangedNotification, kAXSelectedTextChangedNotification,
    kAXRowCountChangedNotification, kAXLayoutChangedNotification,
]

func axString(_ el: AXUIElement, _ name: String) -> String? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let v else { return nil }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return nil
}

let axCallback: AXObserverCallback = { _, element, notification, _ in
    var e: [String: Any] = ["t": "ax", "n": (notification as String).replacingOccurrences(of: "AX", with: ""), "pid": Int(watchedPid)]
    if let r = axString(element, kAXRoleAttribute) { e["role"] = r }
    for (key, attr) in [("title", kAXTitleAttribute), ("label", kAXDescriptionAttribute), ("id", "AXIdentifier"), ("value", kAXValueAttribute)] {
        if let s = axString(element, attr), !s.isEmpty { e[key] = String(s.prefix(160)) }
    }
    emit(e)
}

func watch(_ pid: pid_t) {
    if let o = axObserver {
        CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(o), .defaultMode)
    }
    axObserver = nil
    watchedPid = pid
    var created: AXObserver?
    guard AXObserverCreate(pid, axCallback, &created) == .success, let o = created else {
        emit(["t": "error", "msg": "AXObserverCreate failed for pid \(pid) (Accessibility permission?)"])
        return
    }
    let app = AXUIElementCreateApplication(pid)
    var registered = 0
    for n in axNotifications where AXObserverAddNotification(o, app, n as CFString, nil) == .success {
        registered += 1
    }
    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(o), .defaultMode)
    axObserver = o
    emit(["t": "watching", "pid": Int(pid), "notifications": registered])
}

// MARK: - Fast press (2-3 ms instead of a driver round trip)
//
// Presses an element only if EXACTLY ONE element in the app matches every given field
// (role + AXDescription + AXTitle + cleaned AXIdentifier). Anything else is refused so the
// caller can fall back to a slower but index-exact path. Never guesses.

func cleanId(_ s: String) -> String {
    var cut = s.endIndex
    for sep in [";", ",", ": "] {
        if let r = s.range(of: sep), r.lowerBound < cut { cut = r.lowerBound }
    }
    return String(s[..<cut]).trimmingCharacters(in: .whitespaces)
}

/// The one element in the app matching every given field, or why not.
func findUnique(_ cmd: [String: Any]) -> (element: AXUIElement?, msg: String, visited: Int) {
    guard let pid = cmd["pid"] as? Int, let role = cmd["role"] as? String else { return (nil, "bad request", 0) }
    let label = cmd["label"] as? String
    let title = cmd["title"] as? String
    let ident = cmd["id"] as? String
    var matches: [AXUIElement] = []
    var visited = 0
    func visit(_ e: AXUIElement, _ depth: Int) {
        if depth > 60 || visited > 20000 || matches.count > 1 { return }
        visited += 1
        if axString(e, kAXRoleAttribute) == role,
           label == nil || axString(e, kAXDescriptionAttribute) == label,
           title == nil || axString(e, kAXTitleAttribute) == title,
           ident == nil || cleanId(axString(e, "AXIdentifier") ?? "") == ident {
            matches.append(e)
        }
        var v: CFTypeRef?
        if AXUIElementCopyAttributeValue(e, kAXChildrenAttribute as CFString, &v) == .success, let kids = v as? [AXUIElement] {
            for k in kids { visit(k, depth + 1) }
        }
    }
    let app = AXUIElementCreateApplication(pid_t(pid))
    // Search the working window first (other windows of the app often have identical controls),
    // then the whole app (menu bar, other panels).
    if let title = cmd["window"] as? String {
        var wv: CFTypeRef?
        if AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &wv) == .success, let wins = wv as? [AXUIElement],
           let win = wins.first(where: { axString($0, kAXTitleAttribute) == title }) {
            visit(win, 1)
            if matches.count == 1 { return (matches[0], "ok", visited) }
            if matches.count > 1 { return (nil, "ambiguous", visited) }
        }
    }
    matches.removeAll()
    visit(app, 0)
    if matches.count == 1 { return (matches[0], "ok", visited) }
    return (nil, matches.isEmpty ? "not found" : "ambiguous", visited)
}

/// Screen frame of an element in global top-left coordinates (same space as cua-driver window bounds).
func frameOf(_ e: AXUIElement) -> CGRect? {
    var pv: CFTypeRef?
    var sv: CFTypeRef?
    guard AXUIElementCopyAttributeValue(e, kAXPositionAttribute as CFString, &pv) == .success,
          AXUIElementCopyAttributeValue(e, kAXSizeAttribute as CFString, &sv) == .success,
          let p = pv, let sz = sv else { return nil }
    var pt = CGPoint.zero
    var size = CGSize.zero
    AXValueGetValue(p as! AXValue, .cgPoint, &pt)
    AXValueGetValue(sz as! AXValue, .cgSize, &size)
    return CGRect(origin: pt, size: size)
}

var handles: [Int: AXUIElement] = [:]
var nextHandle = 1

func reply(_ cmd: [String: Any], _ t0: Date, _ ok: Bool, _ msg: String, _ extra: [String: Any] = [:]) {
    var r: [String: Any] = ["t": "result", "req": cmd["req"] as? Int ?? 0, "ok": ok, "msg": msg, "ms": Int(Date().timeIntervalSince(t0) * 1000)]
    r.merge(extra) { $1 }
    emit(r)
}

/// Find the element once, return its frame and a handle so highlight and press hit the same element.
func locate(_ cmd: [String: Any]) {
    let t0 = Date()
    let found = findUnique(cmd)
    guard let el = found.element else { return reply(cmd, t0, false, found.msg, ["visited": found.visited]) }
    let h = nextHandle
    nextHandle += 1
    handles[h] = el
    if handles.count > 64, let oldest = handles.keys.min() { handles.removeValue(forKey: oldest) }
    var extra: [String: Any] = ["handle": h, "visited": found.visited]
    if let f = frameOf(el) { extra["x"] = f.minX; extra["y"] = f.minY; extra["w"] = f.width; extra["h"] = f.height }
    reply(cmd, t0, true, "located", extra)
}

/// The row (list/table/outline view) or list item (icon view) an element belongs to, if it can be selected
/// by setting AXSelected. Only for elements that are content of the item (name, icon, cell text), not controls.
func selectableItem(_ e: AXUIElement) -> AXUIElement? {
    let role = axString(e, kAXRoleAttribute) ?? ""
    guard ["AXTextField", "AXStaticText", "AXImage", "AXCell", "AXRow"].contains(role) else { return nil }
    if role == "AXTextField", let editable = axBool(e, "AXEditable"), editable { return nil }
    var cur: AXUIElement? = e
    for _ in 0..<4 {
        guard let c = cur else { return nil }
        let r = axString(c, kAXRoleAttribute) ?? ""
        var settable: DarwinBoolean = false
        if r == "AXRow" || (r != "AXList" && parentRole(c) == "AXList") {
            if AXUIElementIsAttributeSettable(c, kAXSelectedAttribute as CFString, &settable) == .success, settable.boolValue { return c }
            return nil
        }
        if r == "AXList" || r == "AXOutline" || r == "AXTable" || r == "AXWindow" { return nil }
        var p: CFTypeRef?
        guard AXUIElementCopyAttributeValue(c, kAXParentAttribute as CFString, &p) == .success, let parent = p else { return nil }
        cur = (parent as! AXUIElement)
    }
    return nil
}

func parentRole(_ e: AXUIElement) -> String? {
    var p: CFTypeRef?
    guard AXUIElementCopyAttributeValue(e, kAXParentAttribute as CFString, &p) == .success, let parent = p else { return nil }
    return axString(parent as! AXUIElement, kAXRoleAttribute)
}

func axBool(_ e: AXUIElement, _ attr: String) -> Bool? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(e, attr as CFString, &v) == .success else { return nil }
    return (v as? NSNumber)?.boolValue
}

func press(_ cmd: [String: Any]) {
    let t0 = Date()
    let action = cmd["action"] as? String ?? kAXPressAction
    var el: AXUIElement?
    var visited = 0
    if let h = cmd["handle"] as? Int {
        el = elementFor(h)
        if el == nil { return reply(cmd, t0, false, "stale handle") }
        if (cmd["reveal"] as? Bool) ?? false { AXUIElementPerformAction(el!, "AXScrollToVisible" as CFString) }
    } else {
        let found = findUnique(cmd)
        visited = found.visited
        guard let e = found.element else { return reply(cmd, t0, false, found.msg, ["visited": visited]) }
        el = e
    }
    // An item in a list or table (a Finder file's name or icon): clicking it selects its row or item.
    // Accessibility presses don't (they focus the name field, or do nothing), so select it directly.
    if action == kAXPressAction, let item = selectableItem(el!) {
        // A plain click selects this one only. (Setting "selected" alone would add it to what is selected already.)
        var s = AXError.failure
        var up: CFTypeRef?
        if AXUIElementCopyAttributeValue(item, kAXParentAttribute as CFString, &up) == .success, let list = up {
            let l = list as! AXUIElement, key = axString(l, kAXRoleAttribute) == "AXList" ? kAXSelectedChildrenAttribute : kAXSelectedRowsAttribute
            var settable: DarwinBoolean = false
            if AXUIElementIsAttributeSettable(l, key as CFString, &settable) == .success, settable.boolValue { s = AXUIElementSetAttributeValue(l, key as CFString, [item] as CFArray) }
        }
        if s != .success || axBool(item, kAXSelectedAttribute) == false { s = AXUIElementSetAttributeValue(item, kAXSelectedAttribute as CFString, kCFBooleanTrue) }
        if s == .success {
            // Keys go to the list the item is in (Return to rename, arrows to move on).
            var cur: AXUIElement = item
            for _ in 0..<6 {
                var p: CFTypeRef?
                guard AXUIElementCopyAttributeValue(cur, kAXParentAttribute as CFString, &p) == .success, let parent = p else { break }
                cur = parent as! AXUIElement
                if ["AXOutline", "AXTable", "AXList", "AXBrowser"].contains(axString(cur, kAXRoleAttribute) ?? "") {
                    AXUIElementSetAttributeValue(cur, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                    break
                }
            }
            return reply(cmd, t0, true, "selected", ["visited": visited])
        }
    }
    // Opening a menu can keep the app busy until the menu closes: don't wait for its answer.
    let opensMenu = action == "AXShowMenu" || ["AXPopUpButton", "AXMenuButton"].contains(axString(el!, kAXRoleAttribute) ?? "")
    if opensMenu { AXUIElementSetMessagingTimeout(el!, 0.35) }
    let err = AXUIElementPerformAction(el!, action as CFString)
    if opensMenu { AXUIElementSetMessagingTimeout(el!, 0) }
    if opensMenu, err == .cannotComplete { return reply(cmd, t0, true, "menu opened", ["visited": visited]) }
    // The app took the press but is busy with what it started (Logic building a track): that is not a failure.
    if err == .cannotComplete { return reply(cmd, t0, true, "pressed, the app is busy", ["visited": visited]) }
    if err == .actionUnsupported {
        // Text areas and fields can't be "pressed": clicking them means putting the cursor there.
        let f = AXUIElementSetAttributeValue(el!, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        return reply(cmd, t0, f == .success, f == .success ? "focused" : "AX error \(f.rawValue)", ["visited": visited])
    }
    reply(cmd, t0, err == .success, err == .success ? "pressed" : "AX error \(err.rawValue)", ["visited": visited])
}

/// Type text as real key events, so apps that ignore text inserted through accessibility (browser address
/// bars, Calculator) still receive it. Into text fields each event carries up to 16 characters; anywhere else
/// (Calculator's display, a canvas) one character per event, since such apps read only an event's first character.
/// Single-line fields get their content selected first, so typing replaces it.
/// Some apps put the cursor in a helper element on top of the field: the same place and also text.
func sameField(_ f: AXUIElement, _ e: AXUIElement) -> Bool {
    guard ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"].contains(axString(f, kAXRoleAttribute) ?? ""), let a = frameOf(f), let b = frameOf(e) else { return false }
    let x = a.intersection(b)
    if x.isNull { return false }
    let shared: CGFloat = x.width * x.height, smaller: CGFloat = min(a.width * a.height, b.width * b.height)
    return shared > 0.6 * smaller
}

func typeText(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int, let text = cmd["text"] as? String else { return reply(cmd, t0, false, "bad request") }
    var el: AXUIElement?
    if let h = cmd["handle"] as? Int {
        el = elementFor(h)
        if el == nil { return reply(cmd, t0, false, "stale handle") } // never type blind: the keys would go wherever the cursor is
    } else if cmd["role"] != nil { el = findUnique(cmd).element }
    let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"]
    var perEvent = 1
    var replaced: String? = nil
    if let e = el {
        let role = axString(e, kAXRoleAttribute) ?? ""
        if textRoles.contains(role) { perEvent = 16 }
        AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        if role != "AXTextArea", let v = axString(e, kAXValueAttribute), !v.isEmpty {
            // A field in a background app takes focus a moment later; select its text once it has, and check:
            // if the selection didn't take (seen in Dictionary's search field), clear the value instead.
            let len = (v as NSString).length
            var range = CFRange(location: 0, length: len)
            for attempt in 0..<3 {
                if attempt > 0 { usleep(30_000) }
                if let rv = AXValueCreate(.cfRange, &range) { AXUIElementSetAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, rv) }
                var sv: CFTypeRef?
                var got = CFRange(location: 0, length: 0)
                if AXUIElementCopyAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, &sv) == .success, let s = sv {
                    AXValueGetValue(s as! AXValue, .cfRange, &got)
                }
                if got.length == len { replaced = "selected"; break }
            }
            if replaced == nil, textRoles.contains(role),
               AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, "" as CFString) == .success {
                replaced = "cleared"
            }
        }
    }
    if cmd["strict"] as? Bool == true, let e = el {
        // In a browser the keys may still go to the address bar: type only once the field really has the focus.
        let app = AXUIElementCreateApplication(pid_t(pid))
        var has = false
        for _ in 0..<15 {
            var fe: CFTypeRef?
            if AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &fe) == .success, let f = fe, CFEqual(f, e) || sameField(f as! AXUIElement, e) { has = true; break }
            // Save dialogs run in a process of their own, so the app doesn't know where the cursor is; the field does.
            if cmd["own"] as? Bool == true, axBool(e, kAXFocusedAttribute) == true { has = true; break }
            usleep(20_000)
        }
        if !has { return reply(cmd, t0, false, "no focus") }
    }
    // "hid": like a keyboard, to whatever has the cursor on this Mac. For fields that live in another process than the app
    // (the folder box of a save dialog), which keys sent to the app don't reach. Only while the app is in front.
    let hid = cmd["hid"] as? Bool == true
    if hid, el == nil || cmd["strict"] as? Bool != true || NSWorkspace.shared.frontmostApplication?.processIdentifier != pid_t(pid) { return reply(cmd, t0, false, "not in front") }
    func post(_ ev: CGEvent) { if hid { ev.post(tap: .cghidEventTap) } else { ev.postToPid(pid_t(pid)) } }
    let src = CGEventSource(stateID: .combinedSessionState)
    let units = Array(text.utf16)
    var i = 0
    while i < units.count {
        var n = min(perEvent, units.count - i)
        // Don't split a surrogate pair (emoji) across events.
        if i + n < units.count, UTF16.isLeadSurrogate(units[i + n - 1]) { n += 1 }
        // New lines and tabs are real key presses, so a field commits or a list moves on as it would for a person.
        var code: CGKeyCode = 0
        if perEvent > 1, let nl = units[i..<(i + n)].firstIndex(where: { $0 == 10 || $0 == 9 }) {
            if nl == i { n = 1; code = units[i] == 10 ? 36 : 48 } else { n = nl - i }
        } else if units[i] == 10 { code = 36 } else if units[i] == 9 { code = 48 }
        let chunk = Array(units[i..<(i + n)])
        for down in [true, false] {
            guard let ev = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down) else { continue }
            ev.flags = []  // a shortcut pressed just before must not stick to the text
            if code != 0 { post(ev); continue }
            chunk.withUnsafeBufferPointer { ev.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
            post(ev)
        }
        usleep(4000)
        i += n
    }
    var extra: [String: Any] = ["chars": units.count, "focused": el != nil, "per_event": perEvent]
    if let r = replaced { extra["replaced"] = r }
    reply(cmd, t0, true, "typed", extra)
}

/// What's at a screen point, and the outermost web page area containing it (for DevTools clicks).
func hit(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int else { return reply(cmd, t0, false, "bad request") }
    let x = (cmd["x"] as? Double) ?? Double(cmd["x"] as? Int ?? 0)
    let y = (cmd["y"] as? Double) ?? Double(cmd["y"] as? Int ?? 0)
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid_t(pid)), Float(x), Float(y), &found) == .success, var cur = found else {
        return reply(cmd, t0, false, "nothing at point")
    }
    var extra: [String: Any] = ["role": axString(cur, kAXRoleAttribute) ?? ""]
    for _ in 0..<80 {
        if axString(cur, kAXRoleAttribute) == "AXWebArea", let f = frameOf(cur) {
            extra["web_x"] = f.minX; extra["web_y"] = f.minY; extra["web_w"] = f.width; extra["web_h"] = f.height
        }
        var p: CFTypeRef?
        guard AXUIElementCopyAttributeValue(cur, kAXParentAttribute as CFString, &p) == .success, let parent = p else { break }
        cur = parent as! AXUIElement
    }
    reply(cmd, t0, true, "ok", extra)
}

/// Make the window with this title the app's main window and bring it to the front of the app.
func raiseWindow(_ cmd: [String: Any]) {
    let t0 = Date()
    if let h = cmd["handle"] as? Int, let win = elementFor(h) {
        let m = AXUIElementSetAttributeValue(win, kAXMainAttribute as CFString, kCFBooleanTrue)
        let r = AXUIElementPerformAction(win, kAXRaiseAction as CFString)
        AXUIElementSetAttributeValue(win, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        return reply(cmd, t0, m == .success || r == .success, "raised")
    }
    guard let pid = cmd["pid"] as? Int, let title = cmd["title"] as? String else { return reply(cmd, t0, false, "bad request") }
    let app = AXUIElementCreateApplication(pid_t(pid))
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &v) == .success, let wins = v as? [AXUIElement],
          let win = wins.first(where: { axString($0, kAXTitleAttribute) == title }) else { return reply(cmd, t0, false, "no such window") }
    let m = AXUIElementSetAttributeValue(win, kAXMainAttribute as CFString, kCFBooleanTrue)
    let r = AXUIElementPerformAction(win, kAXRaiseAction as CFString)
    reply(cmd, t0, m == .success || r == .success, "raised")
}

/// On/off state of every checkbox, radio button and switch (cua-driver's tree doesn't include it).
func toggles(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int else { return reply(cmd, t0, false, "bad request") }
    let roles: Set<String> = ["AXCheckBox", "AXRadioButton", "AXSwitch", "AXToggle"]
    var items: [[String: Any]] = []
    // Text areas: cua-driver's tree leaves out document text, so report it (with the caret) per window.
    var texts: [[String: Any]] = []
    var visited = 0
    func visit(_ e: AXUIElement, _ depth: Int, _ win: String) {
        if depth > 60 || visited > 20000 || Date().timeIntervalSince(t0) > 0.25 { return }
        visited += 1
        let role = axString(e, kAXRoleAttribute)
        var win = win
        if role == "AXWindow" { win = axString(e, kAXTitleAttribute) ?? "" }
        if role == "AXTextArea" {
            var it: [String: Any] = ["window": win]
            var v: CFTypeRef?
            if AXUIElementCopyAttributeValue(e, kAXValueAttribute as CFString, &v) == .success, let str = v as? String {
                it["length"] = str.count
                it["value"] = String(str.prefix(4000))
            }
            var r: CFTypeRef?
            if AXUIElementCopyAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, &r) == .success, let rv = r,
               CFGetTypeID(rv) == AXValueGetTypeID() {
                var range = CFRange()
                if AXValueGetValue(rv as! AXValue, .cfRange, &range) { it["caret"] = range.location; it["selected"] = range.length }
            }
            if it["value"] != nil { texts.append(it) }
        }
        if let role = role, roles.contains(role) {
            var v: CFTypeRef?
            if AXUIElementCopyAttributeValue(e, kAXValueAttribute as CFString, &v) == .success, let n = v as? NSNumber {
                var it: [String: Any] = ["role": role, "value": n.intValue]
                if let s = axString(e, kAXDescriptionAttribute), !s.isEmpty { it["label"] = s }
                if let s = axString(e, kAXTitleAttribute), !s.isEmpty { it["title"] = s }
                if let s = axString(e, "AXIdentifier"), !s.isEmpty { it["id"] = cleanId(s) }
                items.append(it)
            }
        }
        var v: CFTypeRef?
        if AXUIElementCopyAttributeValue(e, kAXChildrenAttribute as CFString, &v) == .success, let kids = v as? [AXUIElement] {
            for k in kids { visit(k, depth + 1, win) }
        }
    }
    let app = AXUIElementCreateApplication(pid_t(pid))
    visit(app, 0, "")
    var extra: [String: Any] = ["items": items, "texts": texts, "visited": visited]
    // Where keystrokes go: the focused window and the focused element.
    var fw: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &fw) == .success, let w = fw {
        let win = w as! AXUIElement
        var info: [String: Any] = ["title": axString(win, kAXTitleAttribute) ?? ""]
        if let f = frameOf(win) { info["x"] = f.minX; info["y"] = f.minY; info["w"] = f.width; info["h"] = f.height }
        extra["window"] = info
    }
    var fe: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &fe) == .success, let e = fe {
        let el = e as! AXUIElement
        var info: [String: Any] = [:]
        if let s = axString(el, kAXRoleAttribute) { info["role"] = s }
        if let s = axString(el, kAXDescriptionAttribute), !s.isEmpty { info["label"] = s }
        if let s = axString(el, kAXTitleAttribute), !s.isEmpty { info["title"] = s }
        if let s = axString(el, "AXIdentifier"), !s.isEmpty { info["id"] = cleanId(s) }
        extra["focused"] = info
    }
    reply(cmd, t0, true, "ok", extra)
}

/// Press the menu item whose keyboard shortcut is this chord (cmd+s -> File > Save) through accessibility.
/// Works while the app is in the background, where a posted keystroke often never reaches the menu.
func menuKey(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int, let key = cmd["key"] as? String, key.count == 1 else { return reply(cmd, t0, false, "bad request") }
    let mods = Set((cmd["mods"] as? [String]) ?? [])
    // AXMenuItemCmdModifiers: 1 shift, 2 option, 4 control, 8 = no command key.
    var want = 0
    if mods.contains("shift") { want |= 1 }
    if mods.contains("option") { want |= 2 }
    if mods.contains("ctrl") { want |= 4 }
    if !mods.contains("cmd") { want |= 8 }
    let app = AXUIElementCreateApplication(pid_t(pid))
    var mb: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXMenuBarAttribute as CFString, &mb) == .success, let barRef = mb,
          CFGetTypeID(barRef) == AXUIElementGetTypeID() else { return reply(cmd, t0, false, "no menu bar") }
    var found: AXUIElement?
    var title = ""
    var visited = 0
    var seen: [String] = []  // same key, other modifiers or disabled (for the reply)
    var stale: AXUIElement?  // right shortcut but reported disabled: a background app's menus aren't re-validated
    func visit(_ e: AXUIElement, _ depth: Int) {
        if found != nil || depth > 8 || visited > 5000 || Date().timeIntervalSince(t0) > 0.5 { return }
        visited += 1
        if axString(e, kAXRoleAttribute) == "AXMenuItem", let ch = axString(e, "AXMenuItemCmdChar"), ch.lowercased() == key.lowercased() {
            var m: CFTypeRef?
            var mv = 0
            if AXUIElementCopyAttributeValue(e, "AXMenuItemCmdModifiers" as CFString, &m) == .success, let n = m as? NSNumber { mv = n.intValue }
            var en: CFTypeRef?
            let enabled = AXUIElementCopyAttributeValue(e, kAXEnabledAttribute as CFString, &en) == .success ? ((en as? Bool) ?? true) : true
            if mv == want && enabled {
                found = e
                title = axString(e, kAXTitleAttribute) ?? ""
                return
            }
            seen.append("\(axString(e, kAXTitleAttribute) ?? "?") mods=\(mv) enabled=\(enabled)")
            if mv == want && stale == nil { stale = e }
        }
        var v: CFTypeRef?
        if AXUIElementCopyAttributeValue(e, kAXChildrenAttribute as CFString, &v) == .success, let kids = v as? [AXUIElement] {
            for k in kids { visit(k, depth + 1) }
        }
    }
    visit(barRef as! AXUIElement, 0)
    if found == nil, let st = stale, (cmd["allow_stale"] as? Bool) ?? true {
        found = st
        title = axString(st, kAXTitleAttribute) ?? ""
    }
    guard let item = found else { return reply(cmd, t0, false, "no menu item for that shortcut", ["visited": visited, "seen": seen]) }
    if (cmd["press"] as? Bool) == false { return reply(cmd, t0, true, "found", ["title": title]) }
    // activate: commands that act on "the current document" (Save, Close) do nothing in a background app.
    // Bring it forward for this one press, then give focus back to the app that had it.
    let activate = (cmd["activate"] as? Bool) ?? false
    let previous = NSWorkspace.shared.frontmostApplication
    if activate, let target = NSRunningApplication(processIdentifier: pid_t(pid)) {
        target.activate(options: [])
        Thread.sleep(forTimeInterval: 0.25)
    }
    let r = AXUIElementPerformAction(item, kAXPressAction as CFString)
    if activate, let prev = previous, prev.processIdentifier != pid_t(pid) {
        Thread.sleep(forTimeInterval: 0.25)
        prev.activate(options: [])
    }
    reply(cmd, t0, r == .success, r == .success ? "pressed \(title)" : "AX error \(r.rawValue)", ["title": title, "activated": activate])
}

/// Select all text in the app's focused text element by setting its selection (what cmd+a does), through
/// accessibility: works in the background, where the Select All menu item reads as disabled.
func selectAll(_ cmd: [String: Any]) {
    let t0 = Date()
    guard let pid = cmd["pid"] as? Int else { return reply(cmd, t0, false, "bad request") }
    let app = AXUIElementCreateApplication(pid_t(pid))
    var fe: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &fe) == .success, let f = fe else { return reply(cmd, t0, false, "no focused element") }
    let el = f as! AXUIElement
    let role = axString(el, kAXRoleAttribute) ?? ""
    guard ["AXTextArea", "AXTextField", "AXSearchField", "AXComboBox"].contains(role) else { return reply(cmd, t0, false, "focus is not text (\(role))") }
    var n: CFTypeRef?
    var length = 0
    if AXUIElementCopyAttributeValue(el, kAXNumberOfCharactersAttribute as CFString, &n) == .success, let num = n as? NSNumber { length = num.intValue }
    else if let v = axString(el, kAXValueAttribute) { length = (v as NSString).length }
    var range = CFRange(location: 0, length: length)
    guard let rv = AXValueCreate(.cfRange, &range) else { return reply(cmd, t0, false, "range") }
    let r = AXUIElementSetAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, rv)
    reply(cmd, t0, r == .success, r == .success ? "selected \(length)" : "AX error \(r.rawValue)", ["length": length])
}

// MARK: - Frontmost app

NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
) { note in
    guard let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
    emit(["t": "app", "name": app.localizedName ?? "", "pid": Int(app.processIdentifier), "bundle": app.bundleIdentifier ?? ""])
}

// MARK: - Kill switch and user takeover (hardware input only)

var eventTap: CFMachPort?
var lastEsc: Double = 0
var lastUserEmit: Double = 0

func kindName(_ type: CGEventType) -> String {
    switch type {
    case .keyDown: return "key"
    case .scrollWheel: return "scroll"
    case .mouseMoved, .leftMouseDragged: return "mouse_move"
    default: return "click"
    }
}

let tapCallback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let t = eventTap { CGEvent.tapEnable(tap: t, enable: true) }
        return Unmanaged.passUnretained(event)
    }
    // Only physical input counts. Events the agent posts to an app come from other sources.
    let source = event.getIntegerValueField(.eventSourceStateID)
    guard source == Int64(CGEventSourceStateID.hidSystemState.rawValue) else {
        return Unmanaged.passUnretained(event)
    }
    let now = Date().timeIntervalSince1970
    if type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == 53 {  // Escape
        if now - lastEsc < 0.6 {
            emit(["t": "kill"])
            lastEsc = 0
        } else {
            lastEsc = now
        }
    }
    if now - lastUserEmit > 0.25 {
        lastUserEmit = now
        emit(["t": "user", "kind": kindName(type)])
    }
    return Unmanaged.passUnretained(event)
}

func startEventTap() {
    let types: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown, .mouseMoved, .leftMouseDragged, .scrollWheel]
    let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
    guard let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
        eventsOfInterest: mask, callback: tapCallback, userInfo: nil)
    else {
        emit(["t": "error", "msg": "kill switch unavailable: event tap refused (grant Input Monitoring to the app running pilot)"])
        return
    }
    eventTap = tap
    let src = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), src, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    emit(["t": "ready", "part": "kill_switch"])
}

// MARK: - Pixel changes via ScreenCaptureKit dirty rects

final class PixelWatcher: NSObject, SCStreamOutput, SCStreamDelegate {
    var stream: SCStream?
    let queue = DispatchQueue(label: "pilot.pixels")
    var pending: [CGRect] = []
    var scale: CGFloat = 1

    func start() async {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
                emit(["t": "error", "msg": "no display for pixel watcher"]); return
            }
            // Our own overlay must not count as "the screen changed": exclude its windows by id
            // (a bare executable isn't always listed as an application).
            let ours = Set(overlay?.windowIds ?? [])
            let mine = content.windows.filter { ours.contains(Int($0.windowID)) || $0.owningApplication?.processID == getpid() }
            let filter = SCContentFilter(display: display, excludingWindows: mine)
            emit(["t": "ready", "part": "pixels_filter", "excluded_windows": mine.count])
            let cfg = SCStreamConfiguration()
            // Capture at half the point size: dirty-rect detection only, never sent to the model.
            scale = 2
            cfg.width = max(1, display.width / 2)
            cfg.height = max(1, display.height / 2)
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 20)
            cfg.queueDepth = 3
            cfg.showsCursor = false
            let s = SCStream(filter: filter, configuration: cfg, delegate: self)
            try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try await s.startCapture()
            stream = s
            emit(["t": "ready", "part": "pixels", "display_w": display.width, "display_h": display.height])
            queue.async { self.scheduleFlush() }
        } catch {
            emit(["t": "error", "msg": "pixel watcher unavailable: \(error.localizedDescription)"])
        }
    }

    // Only changes inside this rect (global screen points) are reported. Unset = report nothing,
    // because the rest of the screen (videos, other apps streaming text) is noise for the agent.
    var focus: CGRect?

    func setFocus(_ r: CGRect?) { queue.async { self.focus = r; self.pending.removeAll() } }

    func scheduleFlush() {
        queue.asyncAfter(deadline: .now() + 0.15) { [weak self] in
            guard let self else { return }
            if !self.pending.isEmpty, let focus = self.focus {
                // To points; drop tiny changes (caret blink, clock) under 24x24 points; keep the part inside focus.
                var inside: [CGRect] = []
                let s = self.scale
                for r in self.pending {
                    let pts = CGRect(x: r.minX * s, y: r.minY * s, width: r.width * s, height: r.height * s)
                    if pts.width * pts.height < 576 { continue }
                    let clipped = pts.intersection(focus)
                    if clipped.isNull || clipped.width <= 0 || clipped.height <= 0 { continue }
                    inside.append(clipped)
                }
                if !inside.isEmpty {
                    let u = inside.dropFirst().reduce(inside[0]) { $0.union($1) }
                    emit(["t": "pixels", "n": inside.count,
                          "x": Int(u.minX), "y": Int(u.minY), "w": Int(u.width), "h": Int(u.height)])
                }
            }
            self.pending.removeAll()
            self.scheduleFlush()
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen,
              let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let info = atts.first,
              let raw = info[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete,
              let rects = info[.dirtyRects] as? [NSDictionary]
        else { return }
        for r in rects {
            if let rect = CGRect(dictionaryRepresentation: r) { pending.append(rect) }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        emit(["t": "error", "msg": "pixel stream stopped: \(error.localizedDescription)"])
    }
}

// MARK: - stdin commands

func readCommands() {
    DispatchQueue.global().async {
        while let line = readLine() {
            guard let data = line.data(using: .utf8),
                  let cmd = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let name = cmd["cmd"] as? String else { continue }
            switch name {
            case "watch":
                if let pid = cmd["pid"] as? Int { DispatchQueue.main.async { watch(pid_t(pid)) } }
            case "press":
                DispatchQueue.main.async { press(cmd) }
            case "locate":
                DispatchQueue.main.async { locate(cmd) }
            case "type":
                DispatchQueue.main.async { typeText(cmd) }
            case "hit":
                DispatchQueue.main.async { hit(cmd) }
            case "raise":
                DispatchQueue.main.async { raiseWindow(cmd) }
            case "menukey":
                DispatchQueue.main.async { menuKey(cmd) }
            case "selectall":
                DispatchQueue.main.async { selectAll(cmd) }
            case "snap":
                DispatchQueue.main.async { snap(cmd) }
            case "menu":
                DispatchQueue.main.async { menuPath(cmd) }
            case "open":
                DispatchQueue.main.async { openThing(cmd) }
            case "activate":
                DispatchQueue.main.async { activateApp(cmd) }
            case "key":
                DispatchQueue.main.async { tapKey(cmd) }
            case "mouse":
                DispatchQueue.main.async { mouse(cmd) }
            case "scroll":
                DispatchQueue.main.async { scrollArea(cmd) }
            case "setvalue":
                DispatchQueue.main.async { setValue(cmd) }
            case "prompts":
                DispatchQueue.main.async { prompts(cmd) }
            case "peek":
                DispatchQueue.main.async { peekValue(cmd) }
            case "toggles", "state":
                DispatchQueue.main.async { toggles(cmd) }
            case "highlight", "cursor", "ripple", "caption", "ask", "dismiss_ask", "clear", "style":
                DispatchQueue.main.async { overlayCommand(name, cmd) }
            case "focus":
                if let x = cmd["x"] as? Double, let y = cmd["y"] as? Double, let w = cmd["w"] as? Double, let h = cmd["h"] as? Double {
                    pixels.setFocus(CGRect(x: x, y: y, width: w, height: h))
                } else {
                    pixels.setFocus(nil)
                }
            case "quit":
                exit(0)
            default:
                emit(["t": "error", "msg": "unknown command \(name)"])
            }
        }
        exit(0)  // stdin closed: parent went away
    }
}

// MARK: - Overlay commands (main thread)

var overlay: Overlay?

func num(_ v: Any?) -> Double { (v as? Double) ?? Double(v as? Int ?? 0) }

func overlayCommand(_ name: String, _ cmd: [String: Any]) {
    guard let o = overlay else {
        if name == "cursor" { emit(["t": "cursor_done", "req": cmd["req"] as? Int ?? 0]) }
        return
    }
    switch name {
    case "highlight":
        o.setHighlight(x: num(cmd["x"]), y: num(cmd["y"]), w: num(cmd["w"]), h: num(cmd["h"]), label: cmd["label"] as? String ?? "", style: cmd["style"] as? String ?? "act")
    case "cursor":
        let req = cmd["req"] as? Int ?? 0
        o.moveCursor(x: num(cmd["x"]), y: num(cmd["y"]), ms: cmd["ms"] as? Int ?? 0, style: cmd["style"] as? String ?? "act") {
            emit(["t": "cursor_done", "req": req])
        }
    case "ripple":
        o.showRipple(x: num(cmd["x"]), y: num(cmd["y"]))
    case "caption":
        o.setCaption(cmd["text"] as? String ?? "", kind: cmd["kind"] as? String ?? "info", showStop: cmd["stop"] as? Bool ?? false, hideAfterMs: cmd["hide_ms"] as? Int ?? 0)
    case "ask":
        o.ask(id: cmd["id"] as? Int ?? 1, text: cmd["text"] as? String ?? "")
    case "dismiss_ask":
        o.dismissAsk()
    case "clear":
        o.clear()
    case "style":
        o.applyStyle(cmd)
    default:
        break
    }
}

// MARK: - main

let args = CommandLine.arguments
let wantPixels = !args.contains("--no-pixels")
let wantOverlay = !args.contains("--no-overlay")
let wantTap = !args.contains("--no-kill-switch")

// An app that hangs must not hang Pilot: no single question waits longer than this.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.7)
emit(["t": "ready", "part": "sensor", "ax_trusted": AXIsProcessTrusted()])
if let front = NSWorkspace.shared.frontmostApplication {
    emit(["t": "app", "name": front.localizedName ?? "", "pid": Int(front.processIdentifier), "bundle": front.bundleIdentifier ?? "", "initial": true])
}
if wantTap { startEventTap() }
// Accessory: may show windows, never a Dock icon or menu bar, never takes focus on its own.
NSApplication.shared.setActivationPolicy(.accessory)
if wantOverlay {
    let o = Overlay()
    o.setup()
    overlay = o
    emit(["t": "ready", "part": "overlay", "windows": o.windowIds, "screens": NSScreen.screens.count])
}
let pixels = PixelWatcher()
if wantPixels { Task { await pixels.start() } }
readCommands()
NSApplication.shared.run() // AppKit event loop: drawing and the overlay's buttons need it
