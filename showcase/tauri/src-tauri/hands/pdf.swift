import Cocoa

// Scrolling a PDF in the browser's own viewer. What moved is read from the viewer's page number and where its pages are;
// zoomed in so far that no page edge shows, or on a scan still loading, from the pixels.

struct PdfView {
    let box: CGRect, page: Int?, total: Int?
    var field: AXUIElement? = nil, thumbs: [AXUIElement] = [] // the page number box, and the pages down the side when shown
    let pages: [(AXUIElement, CGRect)] // each page and the part of it in view; none until the viewer has built them
    let page1: CGRect?, last: CGRect?
    /// Flat boxes are pages out of view. A page's own edge showing inside the viewer is where the PDF starts or stops.
    var atTop: Bool? { page1.map { !paneCollapsed($0) && $0.minY > box.minY + 0.5 } }
    var atEnd: Bool? { last.map { !paneCollapsed($0) && $0.maxY < box.maxY - 0.5 } }
    var place: String { page.map { "page \($0)" + (total.map { " of \($0)" } ?? "") } ?? "page unknown" }
    /// Where it is, to compare: the page number and what shows of each page.
    var mark: [CGFloat] { [CGFloat(page ?? 0)] + pages.enumerated().filter { !paneCollapsed($0.1.1) }.flatMap { [CGFloat($0.0), $0.1.1.minY.rounded(), $0.1.1.maxY.rounded()] } }
}

/// The viewer in a browser window, told by its own parts (the same in every language), or nil: any other page.
func pdfView(_ app: AXUIElement, _ w: Win) -> PdfView? {
    guard BROWSERS.contains(w.app), let root = axWindow(app, w), let (page, _) = webArea(root) else { return nil }
    var stack = [page], seen = 0, scroller = false, number: Int?, total: Int?, field: AXUIElement?, thumbs: [AXUIElement] = [], regions: [(AXUIElement, CGRect)] = [], box = CGRect.zero
    while let el = stack.popLast(), seen < 6000 {
        seen += 1
        let a = attrs(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXChildrenAttribute, "AXDOMIdentifier", kAXValueAttribute, kAXPositionAttribute, kAXSizeAttribute])
        let id = strOf(a[3]) ?? ""
        // An ordinary page: its first few dozen elements say so.
        if !scroller, number == nil, seen > 60 { return nil }
        if id == "thumbnails" { thumbs = (a[2] as? [AXUIElement] ?? []).filter { axRole($0) == "AXRadioButton" }; continue }
        if id == "pageSelector" { field = el; number = strOf(a[4]).flatMap { Int($0) } ?? 0; continue }
        if number != nil, total == nil, strOf(a[0]) == "AXStaticText", let n = strOf(a[4]).flatMap({ Int($0.trimmingCharacters(in: .whitespaces)) }) { total = n }
        if id == "scroller", let f = frameOf(a[5], a[6]) { scroller = true; box = f }
        if scroller, strOf(a[1]) == "AXLandmarkRegion" { regions.append((el, frameOf(a[5], a[6]) ?? .zero)); continue }
        if let kids = a[2] as? [AXUIElement] { stack.append(contentsOf: kids.reversed()) }
    }
    guard scroller, number != nil else { return nil }
    let whole = !regions.isEmpty && (total == nil || regions.count >= total!)
    var view = PdfView(box: box.intersection(CGRect(x: w.x, y: w.y, width: w.w, height: w.h)), page: number == 0 ? nil : number, total: total,
                   pages: regions, page1: regions.first?.1, last: whole ? regions.last?.1 : nil)
    view.field = field; view.thumbs = thumbs
    return view
}

struct PdfHeading { let el: AXUIElement; let text: String; let level: Int; let page: Int }
/// The PDF's headings, in order. None on a scan, or a file that marks none.
func pdfHeadings(_ v: PdfView, limit: Int = 200) -> [PdfHeading] {
    var out: [PdfHeading] = [], seen = 0
    for (i, p) in v.pages.enumerated() {
        var stack = [p.0]
        while let el = stack.popLast(), seen < 8000, out.count < limit {
            seen += 1
            let a = attrs(el, [kAXRoleAttribute, kAXChildrenAttribute, kAXValueAttribute]), kids = a[1] as? [AXUIElement] ?? []
            if strOf(a[0]) == "AXHeading" {
                let words = (kids.compactMap { str($0, kAXValueAttribute) }.joined(separator: " ")).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
                if !words.isEmpty { out.append(PdfHeading(el: el, text: words, level: strOf(a[2]).flatMap { Int($0) } ?? 0, page: i + 1)) }
            } else { stack.append(contentsOf: kids.reversed()) }
        }
    }
    return out
}
/// The viewer's side bar gives each page two parts: the outer one answers a press with "done" and does nothing.
func thumbButton(_ e: AXUIElement) -> AXUIElement? {
    guard axRole(e) == "AXRadioButton", let up = attr(e, kAXParentAttribute), str(up as! AXUIElement, "AXDOMIdentifier") == "thumbnails" else { return nil }
    return (attr(e, kAXChildrenAttribute) as? [AXUIElement])?.first { axRole($0) == "AXButton" }
}
func pdfWheel(_ v: PdfView, _ far: CGFloat, up: Bool) {
    moveTo(CGPoint(x: v.box.midX, y: v.box.midY)); Thread.sleep(forTimeInterval: 0.03)
    var left = max(1, Int32(far / 40))
    while left > 0 {
        let lines = min(left, 3); left -= lines
        if let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 1, wheel1: up ? lines : -lines, wheel2: 0, wheel3: 0) { e.flags = []; sendScroll(e) }
        Thread.sleep(forTimeInterval: 0.02)
    }
}
/// Waits until the viewer shows what's wanted and holds still, or gives up.
func pdfUntil(_ app: AXUIElement, _ w: Win, _ secs: Double, _ ok: (PdfView) -> Bool) -> PdfView? {
    let end = Date().addingTimeInterval(secs)
    var last: PdfView?
    while Date() < end {
        checkCancellation()
        Thread.sleep(forTimeInterval: 0.12)
        guard let now = pdfView(app, w) else { continue }
        if ok(now), now.mark == last?.mark { return now }
        last = now
    }
    return last.flatMap { ok($0) ? $0 : nil }
}
/// To the top of a page.
func pdfToPage(_ app: AXUIElement, _ w: Win, _ n: Int, _ v: PdfView) -> PaneScroll {
    let total = v.total ?? v.pages.count
    guard n >= 1, total == 0 || n <= total else { return .failed("this PDF has \(total) page\(total == 1 ? "" : "s"), so there is no page \(n)") }
    // Its top at the view's top; the last pages stop lower, at the PDF's end.
    func there(_ x: PdfView) -> Bool {
        guard x.pages.indices.contains(n - 1) else { return x.page == n }
        let f = x.pages[n - 1].1
        return !paneCollapsed(f) && f.minY > x.box.minY - 0.5 && (f.minY < x.box.minY + 40 || x.atEnd == true) && (x.page == n || x.atEnd == true)
    }
    var now = there(v) ? v : nil
    if now == nil, v.thumbs.indices.contains(n - 1), let b = thumbButton(v.thumbs[n - 1]) {
        AXUIElementPerformAction(b, kAXPressAction as CFString)
        now = pdfUntil(app, w, 1.5, there)
    }
    if now == nil, let field = v.field {
        AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, String(n) as CFString)
        AXUIElementPerformAction(field, "AXConfirm" as CFString)
        now = pdfUntil(app, w, 2, there)
    }
    guard let now else { return .failed("found the PDF viewer, but it didn't go to page \(n): it shows \(pdfView(app, w)?.place ?? "another page")") }
    let whole = now.pages.indices.contains(n - 1) && now.pages[n - 1].1.maxY < now.box.maxY - 0.5
    return .done("went to page \(n) of \(total): its top is at the top of the view\(whole ? ", and all of it is in view" : ". The page is taller than the view, so the rest of it is just below (the viewer's Fit to page button shows a whole page)")", atEdge: now.atEnd == true)
}
/// To a heading, by its number in pdfHeadings.
func pdfToHeading(_ app: AXUIElement, _ w: Win, _ n: Int, _ v: PdfView) -> PaneScroll {
    let all = pdfHeadings(v)
    guard !all.isEmpty else { return .failed("this PDF marks no headings (a scan has none), so go by page, or look at a screenshot") }
    guard all.indices.contains(n - 1) else { return .failed("this PDF has \(all.count) headings, so there is no heading \(n)") }
    let h = all[n - 1]
    func shows(_ x: PdfView) -> CGRect? { frame(h.el).flatMap { !paneCollapsed($0) && x.box.intersects($0) ? $0 : nil } }
    // Out of view it is brought to the middle; then up to the top, for what's under it to show.
    if shows(v) == nil { paneShow(h.el) }
    guard var now = pdfUntil(app, w, 2, { shows($0) != nil }) else { return .failed("found the heading on page \(h.page), but the viewer didn't go to it") }
    if let f = shows(now), f.minY - now.box.minY > 60 {
        pdfWheel(now, f.minY - now.box.minY - 12, up: false)
        now = pdfUntil(app, w, 1.5) { x in shows(x).map { $0.minY < f.minY - 20 } ?? false } ?? now
    }
    guard shows(now) != nil else { return .failed("went to page \(h.page), but the heading isn't in view") }
    return .done("went to heading \(n), \"\(h.text.prefix(80))\", on page \(h.page): it is in view", atEdge: now.atEnd == true)
}

/// The viewer's pixels, small, to tell whether what it shows changed. nil without Screen Recording permission.
func pdfPixels(_ w: Win, _ box: CGRect) -> [UInt8]? {
    // Never the way to a permission prompt in the middle of a scroll.
    guard CGPreflightScreenCaptureAccess(), let (img, area) = pixelsOf(w), area.width > 0 else { return nil }
    let k = CGFloat(img.width) / area.width, inner = box.insetBy(dx: 24, dy: 8) // not its scroll bars
    guard let cut = img.cropping(to: CGRect(x: (inner.minX - area.minX) * k, y: (inner.minY - area.minY) * k, width: inner.width * k, height: inner.height * k)) else { return nil }
    let side = 160
    var buf = [UInt8](repeating: 0, count: side * side)
    let ok = buf.withUnsafeMutableBytes { raw -> Bool in
        guard let c = CGContext(data: raw.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
        c.draw(cut, in: CGRect(x: 0, y: 0, width: side, height: side)); return true
    }
    return ok ? buf : nil
}
/// A blinking cursor or a tooltip is a few spots; a page that moved changes in many.
func pixelsMoved(_ a: [UInt8], _ b: [UInt8]) -> Bool {
    a.count == b.count && zip(a, b).filter { abs(Int($0) - Int($1)) > 12 }.count > a.count / 100
}

/// Scrolls the PDF and checks that it moved. The end, a viewer that didn't move and no viewer at all are told apart.
func scrollPdf(_ app: AXUIElement, _ w: Win, up: Bool, amount: Int?, toEnd: Bool, first: PdfView) -> PaneScroll {
    let way = up ? "up" : "down", edge = up ? "top" : "end"
    func edgeOf(_ v: PdfView) -> Bool? { up ? v.atTop : v.atEnd }
    if edgeOf(first) == true { return .done("the PDF is already at its \(edge) (\(first.place)), so it didn't move", atEdge: true) }
    var view = first
    let shot = pdfPixels(w, first.box)
    func wheel(_ far: CGFloat) { pdfWheel(view, far, up: up) }
    /// Reads it until it has moved and holds still.
    func settled(_ wait: Double) -> Bool {
        let was = view.mark, began = Date()
        var last = was, still = 0
        while -began.timeIntervalSinceNow < wait + 1.5 {
            checkCancellation()
            Thread.sleep(forTimeInterval: 0.1)
            guard let now = pdfView(app, w) else { continue }
            still = now.mark == last ? still + 1 : 0; last = now.mark; view = now
            if last != was ? still >= 2 : -began.timeIntervalSinceNow > wait { break }
        }
        return last != first.mark
    }
    func go() -> Bool {
        if toEnd {
            if let p = up ? view.pages.first : view.pages.last { paneShow(p.0); _ = settled(0.6) }
            // The edge of a page taller than the view is still a way off; without pages yet, all the way by wheel.
            if view.pages.isEmpty { wheel(CGFloat(view.total ?? 50) * 1600) }
            for _ in 0..<15 where !view.pages.isEmpty && edgeOf(view) != true { wheel(view.box.height * 4); _ = settled(0.4) }
        } else { wheel(paneDistance(amount, height: view.box.height)) }
        if settled(0.7) { return true }
        guard let a = shot, let b = pdfPixels(w, first.box) else { return false }
        return pixelsMoved(a, b)
    }
    var went = go()
    // At its last page and nothing moves: the end, when the pages themselves can't say.
    let done = edgeOf(view) ?? (!went && (up ? view.page == 1 : view.page != nil && view.page == view.total))
    if !went, done { return .done("the PDF is already at its \(edge) (\(view.place)), so it didn't move", atEdge: true) }
    if !went, inBackground { went = withRealCursor { go() } ?? false }
    guard went else { return .failed("found the PDF viewer (\(view.place)), but it didn't move when scrolled \(way), and this isn't its \(edge)") }
    let from = first.page != nil && first.page != view.page ? "from page \(first.page!) to \(view.place)" : "still on \(view.place)"
    if edgeOf(view) == true { return .done("scrolled the PDF \(way), \(from); it is now at its \(edge)", atEdge: true) }
    return .done("scrolled the PDF \(way), \(from); NOT at its \(edge) yet: there is more \(up ? "above" : "below"), so don't say it is", atEdge: false)
}
