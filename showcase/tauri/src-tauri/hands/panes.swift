import Cocoa

// Scrolling one part of a mail page: the open message or the list of messages. The wheel moves whatever is under the
// pointer, so with both on screen the part is found first, and what really moved is checked afterwards.

struct PaneNode { let role: String; let sub: String; let frame: CGRect; let parent: Int; var end: Int } // end: just past its last descendant
enum PaneKind: String {
    case message, list
    var name: String { self == .message ? "open message" : "message list" }
    var other: PaneKind { self == .message ? .list : .message }
}

/// Scrolling with no part named means the open message (or the list when none is open) only where that layout is known.
func isMailPage(_ url: String) -> Bool { URL(string: url)?.host?.lowercased() == "mail.google.com" }

func paneAncestors(_ n: [PaneNode], _ i: Int) -> [Int] {
    var out: [Int] = [], cur = n[i].parent
    while cur >= 0 { out.append(cur); cur = n[cur].parent }
    return out
}
/// The smallest node that holds all of `items`.
func paneAround(_ n: [PaneNode], _ items: [Int]) -> Int? {
    guard let lo = items.min(), let hi = items.max() else { return nil }
    return ([lo] + paneAncestors(n, lo)).first { n[$0].end > hi }
}
/// Where the message list and the open message are, in a page's nodes (parents before children, the page first). The list
/// is told by its rows with checkboxes, never by which side it is on; the message is the big part beside it.
func findPanes(_ n: [PaneNode]) -> [PaneKind: Int] {
    guard let page = n.first else { return [:] }
    var tables = Set<Int>(), hidden = Set<Int>()
    for i in n.indices where n[i].role == "AXCheckBox" {
        let up = paneAncestors(n, i)
        guard let row = up.firstIndex(where: { n[$0].role == "AXRow" }), let table = up[row...].first(where: { ["AXTable", "AXOutline", "AXGrid"].contains(n[$0].role) }) else { continue }
        let f = n[table].frame.intersection(page.frame)
        if !f.isNull, f.width > 100, f.height > 20 { tables.insert(table) } else { hidden.insert(table) }
    }
    let side = ["AXLandmarkNavigation", "AXLandmarkBanner", "AXLandmarkComplementary", "AXLandmarkContentInfo", "AXLandmarkSearch"]
    func area(_ i: Int) -> CGFloat { let f = n[i].frame.intersection(page.frame); return f.isNull ? 0 : f.width * f.height }
    let least = page.frame.width * page.frame.height * 0.1
    func fits(_ i: Int) -> Bool {
        area(i) >= least && !(i..<n[i].end).contains { side.prefix(2).contains(n[$0].sub) } && !side.contains(n[i].sub)
            && (i..<n[i].end).contains { n[$0].role == "AXStaticText" }
    }
    // An inbox in sections has a table for each, some scrolled out of view: the list is what holds them all, not the first
    // one, whose end isn't the list's. Not one that would take in more than the list's own place on screen.
    var whole = paneAround(n, Array(tables))
    if let some = whole, let all = paneAround(n, Array(tables.union(hidden))), area(all) <= area(some) * 1.3 { whole = all }
    guard let list = whole else {
        // No list on screen: the message has the page's main part to itself.
        let main = n.indices.filter { n[$0].sub == "AXLandmarkMain" && area($0) >= least }.max { area($0) < area($1) }
        return [.message: main ?? 0]
    }
    var inside = list
    for up in paneAncestors(n, list) {
        let beside = n.indices[(up + 1)..<n[up].end].filter { n[$0].parent == up && $0 != inside && fits($0) }
        if let m = beside.max(by: { area($0) < area($1) }) { return [.list: list, .message: m] }
        inside = up
    }
    return [.list: list]
}

/// One part's place, the things in it to watch, and whether more of it is out of view.
struct PaneView {
    let kind: PaneKind, box: CGRect, held: [AXUIElement] // everything in it, in page order
    let seen: [(AXUIElement, CGRect)], before: [AXUIElement], after: [AXUIElement] // in view, and out of view above and below
    init(kind: PaneKind, box: CGRect, held: [AXUIElement], frames: [CGRect]) {
        let s = paneSplit(frames, box: box)
        self.kind = kind; self.box = box; self.held = held
        seen = s.seen.map { (held[$0], frames[$0]) }; before = s.above.map { held[$0] }; after = s.below.map { held[$0] }
    }
    /// Where the same things are now: a fraction of the time reading the whole page takes.
    func now() -> PaneView {
        PaneView(kind: kind, box: box, held: held, frames: held.map { let a = attrs($0, [kAXPositionAttribute, kAXSizeAttribute]); return frameOf(a[0], a[1]) ?? .zero })
    }
    /// Up to 40 of them, spread out, to see whether it moved.
    var watch: [(AXUIElement, CGRect)] { stride(from: 0, to: seen.count, by: max(1, seen.count / 40)).map { seen[$0] } }
}
let PANE_LEAVES: Set<String> = ["AXStaticText", "AXImage", "AXButton", "AXLink"]
/// Chrome reports what's scrolled out of view as a flat box on an edge of its pane: not always the edge it went past.
func paneCollapsed(_ f: CGRect) -> Bool { f.width < 1 || f.height <= 1 }
/// Which of a part's things (in page order) are out of view above its box, in view, and out of view below it.
func paneSplit(_ f: [CGRect], box: CGRect) -> (above: [Int], seen: [Int], below: [Int]) {
    let seen = f.indices.filter { !paneCollapsed(f[$0]) && box.contains(CGPoint(x: f[$0].midX, y: f[$0].midY)) }
    // Which way a flat one went is told by its place in the page: before what's in view, or after it.
    let middle = seen.isEmpty ? f.count : seen[seen.count / 2]
    func gone(_ i: Int, up: Bool) -> Bool {
        if !paneCollapsed(f[i]) { return up ? f[i].maxY <= box.minY + 1.5 : f[i].minY >= box.maxY - 1.5 }
        return (f[i].minY <= box.minY + 1.5 || f[i].minY >= box.maxY - 1.5) && (i < middle) == up
    }
    return (f.indices.filter { gone($0, up: true) }, seen, f.indices.filter { gone($0, up: false) })
}
/// The part's scrolling box and the things in it, in page order.
func paneBox(_ n: [PaneNode], _ at: Int, page: CGRect) -> (box: CGRect, held: [Int]) {
    let leaves = (at..<n[at].end).filter { PANE_LEAVES.contains(n[$0].role) }
    let hold = paneAround(n, leaves.filter { paneCollapsed(n[$0].frame) })
        .flatMap { s in ([s] + paneAncestors(n, s)).first { $0 >= at && n[$0].frame.height > 40 && n[$0].frame.width > 100 } } ?? at
    return (n[hold].frame.intersection(page), leaves.filter { (hold..<n[hold].end).contains($0) })
}

/// The mail parts of the page a browser window shows.
func readPanes(_ app: AXUIElement, _ w: Win) -> (url: String, panes: [PaneKind: PaneView])? {
    guard let root = axWindow(app, w), let (page, url) = webArea(root) else { return nil }
    var nodes: [PaneNode] = [], els: [AXUIElement] = [], stack: [(AXUIElement, Int, Int)] = [(page, -1, 0)]
    while let (el, parent, depth) = stack.popLast(), nodes.count < 12000 {
        let a = attrs(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXChildrenAttribute])
        let me = nodes.count, role = strOf(a[0]) ?? ""
        if role == "AXColumn" { continue } // a table's cells again, by column
        nodes.append(PaneNode(role: role, sub: strOf(a[1]) ?? "", frame: frameOf(a[2], a[3]) ?? .zero, parent: parent, end: me + 1)); els.append(el)
        if depth < 80, let kids = a[4] as? [AXUIElement] { for k in kids.reversed() { stack.append((k, me, depth + 1)) } }
    }
    for i in nodes.indices.reversed() where nodes[i].parent >= 0 { nodes[nodes[i].parent].end = max(nodes[nodes[i].parent].end, nodes[i].end) }
    let view = nodes[0].frame.intersection(CGRect(x: w.x, y: w.y, width: w.w, height: w.h))
    var out: [PaneKind: PaneView] = [:]
    for (kind, at) in findPanes(nodes) {
        let b = paneBox(nodes, at, page: view)
        out[kind] = PaneView(kind: kind, box: b.box, held: b.held.map { els[$0] }, frames: b.held.map { nodes[$0].frame })
    }
    return (url, out)
}

/// How far to go: about a screenful by default. An amount is in wheel steps, but models also send it in points (300).
func paneDistance(_ amount: Int?, height: CGFloat) -> CGFloat {
    guard let a = amount.map({ abs($0) }), a > 0 else { return height * 0.85 }
    return a <= 30 ? CGFloat(a * 120) : CGFloat(min(a, 3600))
}
/// Whether things moved: a header that stays put doesn't count against it, one thing changing by itself doesn't count for it.
func paneMoved(_ was: [CGRect], _ now: [CGRect?]) -> Bool {
    let moved = zip(was, now).filter { a, b in b.map { paneCollapsed($0) || abs($0.minY - a.minY) > 2 } ?? true }.count
    return moved > 0 && moved >= min(2, was.count)
}
func paneFrames(_ p: PaneView) -> [CGRect?] { p.watch.map { frame($0.0) } }
/// Waits for the watched things to start moving (Chrome reports a scroll late, more so behind another app), then until
/// they hold still.
func paneSettled(_ p: PaneView, start: Double) -> [CGRect?] {
    let was = p.watch.map { $0.1 }, began = Date()
    var last = paneFrames(p), still = 0
    while -began.timeIntervalSinceNow < start + 1.5 {
        if paneMoved(was, last) ? still >= 3 : -began.timeIntervalSinceNow > start { break }
        checkCancellation()
        Thread.sleep(forTimeInterval: 0.08)
        let now = paneFrames(p)
        still = now == last ? still + 1 : 0
        last = now
    }
    return last
}

func paneShow(_ e: AXUIElement) { AXUIElementPerformAction(e, "AXScrollToVisible" as CFString) }

enum PaneScroll { case done(String, atEdge: Bool), failed(String) }
/// Scrolls one part of a mail page and checks that it moved and the other part didn't. What's just out of view is asked
/// to come into view, which puts it mid-pane: that needs no pointer, and can't move the part beside it. The wheel (with
/// the real cursor: Chrome ignores wheel events sent to it behind) is only for a page that doesn't answer to that.
func scrollPane(_ app: AXUIElement, _ w: Win, _ kind: PaneKind, up: Bool, amount: Int?, toEnd: Bool, first: [PaneKind: PaneView]) -> PaneScroll {
    guard let start = first[kind] else {
        return .failed(kind == .message ? "no open message on this page, only the list, so nothing was scrolled" : "no message list on screen (the open message fills the page), so nothing was scrolled")
    }
    let way = up ? "up" : "down", edge = up ? "top" : "end", other = first[kind.other]
    func ahead(_ p: PaneView) -> [AXUIElement] { up ? p.before.reversed() : p.after }
    var pane = start, went = false
    func moved(_ p: PaneView, wait: Double) -> Bool { paneMoved(p.watch.map { $0.1 }, paneSettled(p, start: wait)) }
    // Its end is only believed after reading the page itself again: more may have loaded.
    func again() -> PaneView? { let quick = pane.now(); return ahead(quick).isEmpty || quick.seen.isEmpty ? readPanes(app, w)?.panes[kind] : quick }
    let deadline = Date().addingTimeInterval(toEnd ? 20 : 8)
    // Most of a view, so the last lines stay in it as the place to go on reading from.
    var left = toEnd ? CGFloat.infinity : paneDistance(amount, height: pane.box.height)
    while left > 40, Date() < deadline, let next = ahead(pane).first, let far = ahead(pane).last {
        checkCancellation()
        let was = pane, half = pane.box.height / 2
        if toEnd {
            paneShow(far)
        } else if left > half * 0.95 {
            // A tall picture the bottom edge cuts through: more of it first, not the words after it.
            let cut = up ? nil : pane.seen.first { $0.1.maxY >= pane.box.maxY - 1.5 && $0.1.height > 80 && axRole($0.0) == "AXImage" }
            paneShow(cut?.0 ?? next)
        } else {
            // Less than half a view: the thing that far from the middle goes to the middle. Only something out of view
            // moves when asked, so it goes out of view first; the page draws only the last of the two.
            let mid = pane.box.midY, inner = pane.box.insetBy(dx: -2, dy: 2)
            guard let to = pane.seen.filter({ inner.contains($0.1) && (up ? mid - $0.1.midY : $0.1.midY - mid) <= left }).max(by: { up ? $0.1.midY > $1.1.midY : $0.1.midY < $1.1.midY }),
                  abs(to.1.midY - mid) > 20 else { break }
            paneShow(far); paneShow(to.0)
            // Near the end it was still in view from there, so it stayed off the middle and lines were jumped: from the other side.
            let back = up ? pane.after.last : pane.before.first
            _ = paneSettled(pane, start: 0.6)
            if let back, let f = frame(to.0), up ? f.midY > mid + 20 : f.midY < mid - 20 { paneShow(back); paneShow(to.0) }
            left = 0
        }
        let now = paneSettled(pane, start: 0.6)
        guard paneMoved(was.watch.map { $0.1 }, now) else { break }
        went = true
        let steps = zip(was.watch, now).compactMap { a, b in b.flatMap { paneCollapsed($0) ? nil : abs($0.minY - a.1.minY) } }.filter { $0 > 2 }.sorted()
        left -= steps.isEmpty ? pane.box.height : steps[steps.count / 2]
        guard let fresh = again() else { return .failed("the page changed while it was scrolling") }
        pane = fresh
    }
    if !went {
        // The middle first; then nearer the top, in case something floats over it (a message being written).
        let far = max(3, Int32((toEnd ? pane.box.height * 30 : paneDistance(amount, height: pane.box.height)) / 40))
        func wheel(_ p: CGPoint, up: Bool) {
            moveTo(p); Thread.sleep(forTimeInterval: 0.03)
            var left = far
            while left > 0 {
                let lines = min(left, toEnd ? 30 : 3); left -= lines
                if let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 1, wheel1: up ? lines : -lines, wheel2: 0, wheel3: 0) { e.flags = []; sendScroll(e) }
                Thread.sleep(forTimeInterval: 0.03)
            }
        }
        if pane.before.isEmpty, pane.after.isEmpty { return .done("all of the \(kind.name) is already in view, so there is nothing to scroll", atEdge: true) }
        if ahead(pane).isEmpty { return .done("the \(kind.name) is already at its \(edge), so it didn't move", atEdge: true) }
        withRealCursor {
            for (x, y) in [(0.5, 0.5), (0.3, 0.25), (0.7, 0.2)] where !went {
                checkCancellation()
                let p = CGPoint(x: pane.box.minX + pane.box.width * x, y: pane.box.minY + pane.box.height * y)
                wheel(p, up: up)
                went = moved(pane, wait: 0.8)
                if !went, let o = other, moved(o, wait: 0) { wheel(p, up: !up); Thread.sleep(forTimeInterval: 0.6) } // put the other part back
            }
        }
        guard went else { return .failed("the \(kind.name) didn't move, though there is more of it \(up ? "above" : "below")") }
        pane = again() ?? pane
    }
    if let o = other, moved(o, wait: 0) { return .failed("the \(kind.other.name) moved too, not only the \(kind.name)") }
    if ahead(pane).isEmpty { return .done("scrolled the \(kind.name) \(way); it is now at its \(edge)", atEdge: true) }
    // Said outright: with only "there is more below", a Live model told the user it had reached the end (2026-12-27).
    return .done("scrolled the \(kind.name) \(way); NOT at its \(edge) yet: there is more \(up ? "above" : "below"), so don't say it is", atEdge: false)
}

/// A screenful at a time, with a pause to read, until its end, the user speaks (`softStop`) or they use the mouse or keys.
func keepScrolling(_ app: AXUIElement, _ w: Win, _ kind: PaneKind, up: Bool, first: [PaneKind: PaneView]) -> PaneScroll {
    let way = up ? "up" : "down", began = Date()
    var panes = first, turns = 0
    softStop = "kept scrolling the \(kind.name) \(way), and stopped because the user spoke"
    defer { softStop = nil }
    func theirs() -> Bool {
        turns > 0 && [CGEventType.keyDown, .leftMouseDown, .scrollWheel].contains { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) < min(2, -began.timeIntervalSinceNow) }
    }
    while -began.timeIntervalSinceNow < 90 {
        let r = scrollPane(app, w, kind, up: up, amount: nil, toEnd: false, first: panes)
        guard case .done(let what, let atEdge) = r, !atEdge else { return r }
        turns += 1
        let next = Date().addingTimeInterval(2.5)
        while Date() < next {
            checkCancellation()
            if theirs() { return .done("kept scrolling the \(kind.name) \(way), and stopped because the user took the mouse or keys. \(what)", atEdge: false) }
            Thread.sleep(forTimeInterval: 0.1)
        }
        guard let now = readPanes(app, w)?.panes else { return .failed("the page changed while it was scrolling") }
        panes = now
    }
    return .done("kept scrolling the \(kind.name) \(way) for a minute and a half; NOT at its \(up ? "top" : "end") yet. The user hasn't said stop: call this again to carry on", atEdge: false)
}
