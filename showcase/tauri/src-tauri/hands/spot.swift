// Finds words on screen to mark them: the box of the words themselves (not of the paragraph they're in), over one line
// or several, and every place they appear, so a title that's there twice is asked about instead of guessed.
// In web pages and the browser's PDFs the browser's own search answers in milliseconds however long the page is;
// walking a long YouTube page took 7 seconds and stopped before its comments.
import Cocoa
import Vision

struct Spot { let el: AXUIElement; let text: String; let rect: CGRect; let score: Int; let web: Bool
    /// The part of `rect` in view: less than all of it when it's half scrolled away, or a long title cut short with "…".
    let shown: CGRect?
    /// The words just before and after, when they're inside a longer text.
    var beside = ""
    var hidden: Bool { shown == nil }
    var whole: Bool { shown.map { $0.width * $0.height >= 0.7 * rect.width * rect.height } ?? false }
}

/// Letters as compared: case, spaces, invisible marks, quote styles, and the Arabic spellings people mix don't count.
/// nil: the character doesn't count at all.
func foldChar(_ c: Character) -> Character? {
    guard let u = c.unicodeScalars.first else { return nil }
    if c.isWhitespace || u.properties.generalCategory == .format || u.properties.generalCategory == .nonspacingMark || u == "\u{0640}" { return nil }
    switch u {
    case "\u{201C}", "\u{201D}", "\u{201E}", "\u{00AB}", "\u{00BB}": return "\""
    case "\u{2018}", "\u{2019}": return "'"
    case "\u{2013}", "\u{2014}", "\u{2011}": return "-"
    case "أ", "إ", "آ", "ٱ": return "ا"
    case "ى": return "ي"
    default: return String(u).lowercased().first
    }
}
func foldAll(_ s: String) -> [Character] { s.precomposedStringWithCompatibilityMapping.compactMap(foldChar) }

/// Where `q` stands in several pieces of text read one after another: for each place, the part of each piece it covers
/// (UTF-16 ranges). Whole words only.
func placesAcross(_ pieces: [String], _ q: String) -> [[(piece: Int, range: NSRange)]] {
    let want = foldAll(q)
    guard !want.isEmpty else { return [] }
    var chars: [Character] = [], at: [(Int, Int, Int)] = [], gap: [Bool] = [] // gap: something that ends a word comes before
    for (i, p) in pieces.enumerated() {
        var pos = 0, spaced = true
        for c in p {
            let n = String(c).utf16.count
            // Spelled out: "…" as three dots, the joined letter shapes some PDFs hold as the letters themselves.
            for f in String(c).precomposedStringWithCompatibilityMapping.map(foldChar) {
                if let f { chars.append(f); at.append((i, pos, n)); gap.append(spaced); spaced = false }
                else if c.isWhitespace { spaced = true }
            }
            pos += n
        }
    }
    func wordy(_ c: Character) -> Bool { c.isLetter || c.isNumber }
    var out: [[(piece: Int, range: NSRange)]] = [], i = 0
    while i + want.count <= chars.count {
        let end = i + want.count
        guard chars[i] == want[0], Array(chars[i ..< end]) == want,
              i == 0 || gap[i] || !wordy(chars[i - 1]) || !wordy(chars[i]),
              end == chars.count || gap[end] || !wordy(chars[end]) || !wordy(chars[end - 1]) else { i += 1; continue }
        var parts: [(piece: Int, range: NSRange)] = []
        for k in i ..< end {
            let (p, o, n) = at[k]
            if let l = parts.last, l.piece == p { parts[parts.count - 1].range = NSRange(location: l.range.location, length: o + n - l.range.location) }
            else { parts.append((p, NSRange(location: o, length: n))) }
        }
        out.append(parts); i = end
    }
    return out
}

func isArabic(_ s: String) -> Bool { s.unicodeScalars.contains { (0x0600...0x06FF).contains($0.value) || (0xFB50...0xFEFC).contains($0.value) } }
/// As placesAcross, word by word, for Arabic in a PDF: Chrome gives some of its words with their letters back to front
/// ("يناثلا" for "الثاني"), others right, in the same line. Either way round counts as the word.
func mixedPlaces(_ pieces: [String], _ q: String) -> [[(piece: Int, range: NSRange)]] {
    // The joined "لا" keeps its order inside a turned word, so lam-alef counts the same both ways.
    func key(_ w: [Character]) -> String {
        guard isArabic(String(w)) else { return String(w) }
        return [w, w.reversed()].map { String($0).replacingOccurrences(of: "لا", with: "ال") }.min()!
    }
    func words(_ s: String) -> [(String, NSRange)] {
        var out: [(String, NSRange)] = [], cur: [Character] = [], from = 0, end = 0, pos = 0
        for c in s + " " {
            let n = String(c).utf16.count, f = String(c).precomposedStringWithCompatibilityMapping.compactMap(foldChar).filter { $0.isLetter || $0.isNumber }
            if f.isEmpty, c.isWhitespace || c.isPunctuation { if !cur.isEmpty { out.append((key(cur), NSRange(location: from, length: end - from))); cur = [] } }
            else if !f.isEmpty { if cur.isEmpty { from = pos }; cur += f; end = pos + n }
            pos += n
        }
        return out
    }
    let want = words(q).map { $0.0 }, all = pieces.enumerated().flatMap { i, p in words(p).map { ($0.0, i, $0.1) } }
    guard !want.isEmpty, all.count >= want.count else { return [] }
    var out: [[(piece: Int, range: NSRange)]] = [], i = 0
    while i + want.count <= all.count {
        guard all[i].0 == want[0], zip(all[i ..< i + want.count], want).allSatisfy({ $0.0 == $1 }) else { i += 1; continue }
        var parts: [(piece: Int, range: NSRange)] = []
        for (_, p, r) in all[i ..< i + want.count] {
            if let l = parts.last, l.piece == p { parts[parts.count - 1].range = NSUnionRange(l.range, r) } else { parts.append((p, r)) }
        }
        out.append(parts); i += want.count
    }
    return out
}

func param(_ e: AXUIElement, _ name: String, _ arg: CFTypeRef) -> AnyObject? {
    var v: CFTypeRef?
    return AXUIElementCopyParameterizedAttributeValue(e, name as CFString, arg, &v) == .success ? v : nil
}
func rangeBox(_ e: AXUIElement, _ r: NSRange) -> CGRect? {
    var cr = CFRange(location: r.location, length: r.length)
    guard let a = AXValueCreate(.cfRange, &cr), let v = param(e, "AXBoundsForRange", a), CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var b = CGRect.zero
    return AXValueGetValue(v as! AXValue, .cgRect, &b) && b.width > 1 && b.height > 1 ? b : nil
}

/// The pages a window shows (two when split), not the frames inside them: a search of a page covers those too.
func pagesIn(_ root: AXUIElement) -> [AXUIElement] {
    var queue = [root], out: [AXUIElement] = [], seen = 0
    while !queue.isEmpty, seen < 1500 {
        let e = queue.removeFirst(); seen += 1
        let a = attrs(e, [kAXRoleAttribute, kAXChildrenAttribute, kAXPositionAttribute, kAXSizeAttribute])
        if strOf(a[0]) == "AXWebArea" { if let f = frameOf(a[2], a[3]), f.width > 1, f.height > 1 { out.append(e) }; continue }
        queue += a[1] as? [AXUIElement] ?? []
    }
    return out
}
/// The browser's own search of a page; nil when it has none (Firefox).
func pageSearch(_ page: AXUIElement, _ text: String, key: String = "AXAnyTypeSearchKey", limit: Int = 80, visible: Bool = false) -> [AXUIElement]? {
    var d: [String: Any] = ["AXSearchKey": key, "AXDirection": "AXDirectionNext", "AXResultsLimit": limit, "AXVisibleOnly": visible]
    if !text.isEmpty { d["AXSearchText"] = text }
    return param(page, "AXUIElementsForSearchPredicate", d as CFDictionary) as? [AXUIElement]
}

/// The pieces of text inside an element, in reading order.
func piecesIn(_ e: AXUIElement, max: Int = 400) -> [(AXUIElement, String)] {
    var out: [(AXUIElement, String)] = [], stack = [e], seen = 0
    while let c = stack.popLast(), seen < max {
        seen += 1
        let a = attrs(c, [kAXRoleAttribute, kAXValueAttribute, kAXChildrenAttribute, kAXTitleAttribute, kAXDescriptionAttribute])
        let kids = a[2] as? [AXUIElement] ?? []
        if strOf(a[0]) == "AXStaticText" { if let t = strOf(a[1]) ?? strOf(a[3]) ?? strOf(a[4]) { out.append((c, t)) }; continue }
        if kids.isEmpty, let t = strOf(a[3]) ?? strOf(a[4]) ?? strOf(a[1]) { out.append((c, t)) }
        stack += kids.reversed()
    }
    return out
}
func parentOf(_ e: AXUIElement) -> AXUIElement? { attr(e, kAXParentAttribute).map { $0 as! AXUIElement } }

/// What of `r` can be seen (an element's frame is cut to the part in view, its words' box isn't); nil when under a line of it is.
func inView(_ r: CGRect, shown: CGRect?, view: CGRect) -> CGRect? {
    guard let s = shown, s.width >= 1, s.height > 1 else { return nil }
    let i = r.intersection(s.insetBy(dx: -3, dy: -3)).intersection(view)
    return i.isNull || i.width < min(8, r.width * 0.7) || i.height < min(10, r.height * 0.7) ? nil : i
}

/// One element's places for the words: each time they stand in its text, or the element itself when they're its name.
func spotsOf(_ e: AXUIElement, _ q: String, view: CGRect, web: Bool) -> [Spot] {
    let a = attrs(e, [kAXRoleAttribute, kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXPositionAttribute, kAXSizeAttribute, "AXPlaceholderValue"])
    let role = strOf(a[0]) ?? "", f = frameOf(a[4], a[5]), want = foldAll(q)
    if role == "AXWebArea" || role == "AXWindow" { return [] }
    if let t = strOf(a[1]) {
        let whole = foldAll(t) == want, ns = t as NSString
        let found: [Spot] = placesAcross([t], q).prefix(60).compactMap { p in
            let at = p[0].range
            guard var r = rangeBox(e, at) else { return nil }
            // All of its text: its own frame too, as a PDF's letter positions run short in bold type.
            if whole, let f, f.height > 1, abs(f.height - r.height) < 4 { r = r.union(f) }
            let a = max(0, at.location - 30), b = min(ns.length, at.location + at.length + 30)
            let beside = whole ? "" : ns.substring(with: NSRange(location: a, length: b - a)).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
            return Spot(el: e, text: t, rect: r, score: whole ? 0 : 1, web: web, shown: inView(r, shown: f, view: view), beside: beside)
        }
        if !found.isEmpty { return found }
    }
    guard let f else { return [] }
    for t in [a[1], a[2], a[3], a[6]].compactMap({ strOf($0) }) where !placesAcross([t], q).isEmpty {
        // Only its name holds them: right for a button or a link, not for a long text around them.
        let exact = foldAll(t) == want
        guard exact || t.count <= max(60, q.count * 3) else { continue }
        return [Spot(el: e, text: t, rect: f, score: exact ? 0 : 1, web: web, shown: inView(f, shown: f, view: view))]
    }
    return []
}

/// Arabic in a PDF: read word by word over all of its text (see mixedPlaces), a title over two lines too.
func arabicPdfSpots(_ page: AXUIElement, _ q: String, view: CGRect) -> [Spot] {
    let els = pageSearch(page, "", key: "AXStaticTextSearchKey", limit: 4000) ?? []
    let ps = els.compactMap { e in str(e, kAXValueAttribute).map { (e, $0) } }
    return mixedPlaces(ps.map { $0.1 }, q).prefix(100).compactMap { h in
        let whole = h.allSatisfy { $0.range.length >= ps[$0.piece].1.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count - 1 }
        let boxes = h.compactMap { p -> CGRect? in
            let r = rangeBox(ps[p.piece].0, p.range)
            guard whole, let f = frame(ps[p.piece].0), f.height > 1 else { return r }
            return f
        }
        guard let first = boxes.first else { return nil }
        let r = boxes.dropFirst().reduce(first) { $0.union($1) }
        return Spot(el: ps[h[0].piece].0, text: q, rect: r, score: whole ? 0 : 1, web: true,
                    shown: inView(r, shown: h.compactMap { frame(ps[$0.piece].0) }.reduce(CGRect.null) { $0.union($1) }, view: view),
                    beside: whole ? "" : String(ps[h[0].piece].1.prefix(60)))
    }
}

/// The words cut up by links, bold text or line breaks: found by their longest word, then read across the pieces.
func splitSpots(_ page: AXUIElement, _ q: String, view: CGRect) -> [Spot] {
    let words = q.split(whereSeparator: { $0.isWhitespace }).map { $0.trimmingCharacters(in: .punctuationCharacters) }.filter { $0.count > 1 }.sorted { $0.count > $1.count }
    for w in words.prefix(3) {
        var out: [Spot] = []
        for e in pageSearch(page, w, limit: 60) ?? [] where axRole(e) == "AXStaticText" {
            var up = parentOf(e)
            for _ in 0..<6 {
                guard let u = up, axRole(u) != "AXWebArea" else { break }
                let ps = piecesIn(u, max: 250), hits = placesAcross(ps.map { $0.1 }, q)
                if hits.isEmpty { up = parentOf(u); continue }
                let whole = foldAll(ps.map { $0.1 }.joined()) == foldAll(q)
                for h in hits {
                    let boxes = h.compactMap { p in rangeBox(ps[p.piece].0, p.range) ?? frame(ps[p.piece].0) }.filter { $0.width > 1 && $0.height > 1 }
                    guard let first = boxes.first else { continue }
                    let r = boxes.dropFirst().reduce(first) { $0.union($1) }
                    if out.contains(where: { near($0.rect, r) }) { continue }
                    out.append(Spot(el: ps[h[0].piece].0, text: ps.map { $0.1 }.joined(separator: " "), rect: r, score: whole ? 0 : 1, web: true,
                                    shown: inView(r, shown: h.compactMap { frame(ps[$0.piece].0) }.reduce(CGRect.null) { $0.union($1) }, view: view)))
                }
                break
            }
        }
        if !out.isEmpty { return out }
    }
    return []
}
func near(_ a: CGRect, _ b: CGRect, _ by: CGFloat = 3) -> Bool { abs(a.minX - b.minX) <= by && abs(a.minY - b.minY) <= by && abs(a.maxX - b.maxX) <= by && abs(a.maxY - b.maxY) <= by }

/// The link an element is in, by address: a picture and the title under it that open the same thing.
func linkOf(_ e: AXUIElement) -> String? {
    var cur: AXUIElement? = e
    for _ in 0..<5 { guard let c = cur else { return nil }; if axRole(c) == "AXLink" { return attr(c, "AXURL").map { "\($0)" } }; cur = parentOf(c) }
    return nil
}
/// One spot per place seen: not a button and its own label, nor a picture linking where its title does.
func dedupe(_ all: [Spot]) -> [Spot] {
    var out: [Spot] = []
    for s in all.sorted(by: { a, b in
        let x = axRole(a.el) == "AXStaticText", y = axRole(b.el) == "AXStaticText"
        return x != y ? x : a.rect.width * a.rect.height < b.rect.width * b.rect.height
    })
    where !out.contains(where: { near($0.rect, s.rect) || (axRole(s.el) != "AXStaticText" && !CFEqual($0.el, s.el) && isInside($0.el, s.el)) }) { out.append(s) }
    if out.count > 1 {
        let texts = Set(out.filter { axRole($0.el) == "AXStaticText" }.compactMap { linkOf($0.el) })
        out = out.filter { s in axRole(s.el) == "AXStaticText" || !(linkOf(s.el).map(texts.contains) ?? false) }
        // A person's picture beside their name (YouTube comments), an icon beside its own words.
        let words = out.filter { axRole($0.el) == "AXStaticText" }
        out = out.filter { s in !["AXLink", "AXImage", "AXButton"].contains(axRole(s.el)) || !words.contains { apart($0.rect, s.rect) <= 48 && foldAll($0.text) == foldAll(s.text) } }
    }
    return out
}
/// Top to bottom, then left to right.
func readingOrder(_ a: CGRect, _ b: CGRect) -> Bool { abs(a.minY - b.minY) > 8 ? a.minY < b.minY : a.minX < b.minX }

/// Every place the words appear in a window, best kind of match only: the page before the browser's own tabs and bars.
func findSpots(_ app: AXUIElement, _ w: Win, _ query: String) -> [Spot] {
    let q = query.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "(\\.\\.\\.|\u{2026})$", with: "", options: .regularExpression)
    guard !foldAll(q).isEmpty, let root = axWindow(app, w) else { return [] }
    let win = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    var searched = false
    let pdf = pdfView(app, w) != nil
    var found: [Spot] = []
    for page in pagesIn(root) {
        guard let hits = pageSearch(page, q) else { continue }
        searched = true
        let view = (frame(page) ?? win).intersection(win)
        var here: [Spot] = []
        if isArabic(q), pdf { here = arabicPdfSpots(page, q, view: view) }
        // What's in view first, and not every one of hundreds: each place is a question to the browser.
        else {
            let on = hits.map { ($0, (frame($0)?.height ?? 0) > 1) }
            for (e, _) in on.filter({ $0.1 }) + on.filter({ !$0.1 }) where here.count < 60 { here += spotsOf(e, q, view: view, web: true) }
        }
        if here.isEmpty { here = splitSpots(page, q, view: view) }
        if here.isEmpty { here = (pageSearch(page, "", key: "AXTextFieldSearchKey", limit: 60) ?? []).flatMap { spotsOf($0, q, view: view, web: true) } }
        found += here
    }
    if found.isEmpty {
        found = findTextEls(app, w, q, limit: 60, pages: !searched).flatMap { spotsOf($0.0, q, view: win, web: false) }.filter { !$0.hidden }
    }
    let best = found.map { $0.score }.min() ?? 0
    return dedupe(found.filter { $0.score == best }).sorted { readingOrder($0.rect, $1.rect) }
}

/// The empty space between two boxes; sideways counts double, as what belongs together is mostly stacked.
func apart(_ a: CGRect, _ b: CGRect) -> CGFloat {
    let dx = max(0, max(a.minX, b.minX) - min(a.maxX, b.maxX)), dy = max(0, max(a.minY, b.minY) - min(a.maxY, b.maxY))
    return dx * 2 + dy
}
/// The words nearest a spot, which tell it from another with the same words (the product over an "Add to cart").
/// By distance: a page's cards and columns often aren't in its accessibility tree.
func aroundSpot(_ s: Spot) -> String {
    if !s.beside.isEmpty { return s.beside }
    let own = foldAll(s.text)
    var up = parentOf(s.el)
    for _ in 0..<8 {
        guard let u = up, axRole(u) != "AXWindow" else { break }
        let ps = piecesIn(u, max: 160).filter { let t = foldAll($0.1); return t.count > 1 && t != own }
        if !ps.isEmpty, ps.count >= 3 || axRole(u) == "AXWebArea" {
            return ps.compactMap { p in frame(p.0).flatMap { $0.height > 1 ? (apart($0, s.rect), $0, p.1.trimmingCharacters(in: .whitespacesAndNewlines)) : nil } }
                .sorted { $0.0 < $1.0 }.prefix(3).sorted { readingOrder($0.1, $1.1) }.map { String($0.2.prefix(45)) }.joined(separator: " · ")
        }
        if axRole(u) == "AXWebArea" { break }
        up = parentOf(u)
    }
    return ""
}
/// How far up from a spot the words `n` are first found (its own card or row before the whole page); nil when nowhere.
func stepsTo(_ n: String, from s: Spot) -> Int? {
    var up: AXUIElement? = s.el
    for k in 0..<14 {
        guard let u = up, axRole(u) != "AXWebArea" else { return nil }
        if !placesAcross(piecesIn(u).map { $0.1 }, n).isEmpty { return k }
        up = parentOf(u)
    }
    return nil
}
func placeName(_ r: CGRect, in v: CGRect) -> String {
    let x = (r.midX - v.minX) / max(1, v.width), y = (r.midY - v.minY) / max(1, v.height)
    return "\(y < 0.33 ? "top" : y > 0.67 ? "bottom" : "middle") \(x < 0.33 ? "left" : x > 0.67 ? "right" : "centre")"
}

/// Turns the wheel over a page until a box lies about its middle. False when it can't be.
func wheelTo(_ r: CGRect, _ v: CGRect) -> Bool {
    let far = r.midY - v.midY
    guard abs(far) > 20, v.height > 60 else { return false }
    moveTo(CGPoint(x: min(max(r.midX, v.minX + 20), v.maxX - 20), y: v.midY)); Thread.sleep(forTimeInterval: 0.03)
    var left = min(60, max(1, Int32(abs(far) / 40)))
    while left > 0 {
        let lines = min(left, 3); left -= lines
        if let e = CGEvent(scrollWheelEvent2Source: src, units: .line, wheelCount: 1, wheel1: far < 0 ? lines : -lines, wheel2: 0, wheel3: 0) { e.flags = []; sendScroll(e) }
        Thread.sleep(forTimeInterval: 0.015)
    }
    return true
}
/// The spot once the page has stopped moving, scrolled into view first when it's out of it (scroll: may it scroll?).
func settled(_ s: Spot, _ again: () -> Spot?, view: CGRect, scroll: Bool) -> Spot? {
    if !s.whole, scroll || s.hidden {
        guard scroll else { return nil }
        var cur: AXUIElement? = s.el, moved = false
        for _ in 0..<4 { guard let c = cur, !moved else { break }; moved = AXUIElementPerformAction(c, "AXScrollToVisible" as CFString) == .success; cur = parentOf(c) }
        if !moved, s.hidden { return nil }
        Thread.sleep(forTimeInterval: 0.15)
    }
    var last: Spot? = s.hidden ? nil : s, wheels = 0
    for _ in 0..<30 {
        checkCancellation()
        Thread.sleep(forTimeInterval: 0.07)
        let now = again()
        // Still, but out of view: the text is longer than the screen, so its element was in view already. The wheel then.
        if scroll, let n = now, n.hidden, let l = last, near(n.rect, l.rect, 1) {
            guard wheels < 8, wheelTo(n.rect, view) else { return nil }
            wheels += 1; last = nil
            Thread.sleep(forTimeInterval: 0.15)
            continue
        }
        if let n = now, let l = last, near(n.rect, l.rect, 1), !n.hidden { return n }
        last = now
    }
    return last.flatMap { $0.hidden ? nil : $0 }
}

/// spot {target, text, near?, nth?, any?, every?, peek?}: one place as `match`, or several as `places` to choose from.
/// The words in these texts spelled nearly like `q` (a letter in four off at most, in six for a single word, and the same digits); nil when none
/// is, or two different ones are as near.
func closest(_ q: String, in texts: [String]) -> String? {
    let want = foldAll(q), size = max(1, q.split(whereSeparator: { $0.isWhitespace }).count)
    guard want.count >= 7, want.count <= 80 else { return nil }
    let digits = want.filter { $0.isNumber }
    let most = want.count / (size > 1 ? 4 : 6)
    var best = most + 1, found: [String: String] = [:]
    func off(_ a: [Character]) -> Int {
        var row = Array(0 ... want.count)
        for (i, x) in a.enumerated() {
            var last = row[0]; row[0] = i + 1
            for (j, y) in want.enumerated() { let up = row[j + 1]; row[j + 1] = min(up + 1, row[j] + 1, last + (x == y ? 0 : 1)); last = up }
            if row.min()! > best { return best + 1 }
        }
        return row[want.count]
    }
    let edge = CharacterSet.punctuationCharacters.union(.symbols)
    for t in texts {
        let words = t.split(whereSeparator: { $0.isWhitespace })
        for a in words.indices {
            for n in max(1, size - 1) ... size + 1 where a + n <= words.count {
                let said = words[a ..< a + n].joined(separator: " ").trimmingCharacters(in: edge), f = foldAll(said)
                guard abs(f.count - want.count) <= best, f.filter({ $0.isNumber }) == digits else { continue }
                let d = off(f)
                if d < best { best = d; found = [:] }
                if d == best, d <= most { found[String(f)] = found[String(f)] ?? said }
            }
        }
    }
    return found.count == 1 ? found.first!.value : nil
}
func runSpot(_ o: [String: Any]) -> [String: Any] {
    if o["pointer"] as? Bool == true { return spotAt((o["at"] as? [Double]).map { CGPoint(x: $0[0], y: $0[1]) } ?? CGEvent(source: nil)?.location ?? .zero) }
    let asked = o["text"] as? String ?? "", text = numberAsked(asked).flatMap { $0.hasSuffix("%") && $0.count <= 3 ? $0 : nil } ?? asked, t = o["target"] as? String ?? "front"
    var wins: [Win]
    if t == "screen" { wins = windows().filter { !isJarvis($0.pid) } }
    else if t == "front" { let f = resolve("front"); wins = windows().filter { $0.pid == f?.pid } }
    else if t.hasPrefix("app:") { let n = String(t.dropFirst(4)); wins = windows().filter { appMatches($0.app, n) } }
    else { wins = resolve(t).map { [$0] } ?? [] }
    if wins.isEmpty { fail("No matching window is open.") }
    var pick: (Win, [Spot])? = nil
    for w in wins.prefix(12) {
        checkCancellation()
        let s = findSpots(axApp(w), w, text)
        guard let f = s.first else { continue }
        if f.score == 0 { pick = (w, s); break }
        if pick == nil { pick = (w, s) }
    }
    guard let (w, all) = pick else {
        // Heard a little wrong ("Cloud Code" for "Claude Code"): the words on screen spelled almost like it.
        for w in wins.prefix(3) {
            let app = axApp(w)
            guard let root = axWindow(app, w) else { continue }
            let pages = pagesIn(root)
            let shown = pages.isEmpty ? piecesIn(root).map { $0.1 } : pages.flatMap { p in (pageSearch(p, "", key: "AXStaticTextSearchKey", limit: 600, visible: true) ?? []).compactMap { str($0, kAXValueAttribute) } }
            if let c = closest(text, in: shown) { return ["ok": true, "close": c] }
        }
        return ["ok": true]
    }
    // A number in a page: where it shows, not where a copy for screen readers lies.
    let phrase = numberAsked(text) == nil ? priceIn(text) : nil
    let number = all.contains { $0.web } ? numberAsked(text) ?? phrase?.digits : nil
    var main: CGRect? = nil // of a price shown again in a box at the side: the one under the page's title
    var picture: (CGImage, CGRect, [Bool: [[Read]]])? = nil
    func lines(_ exact: Bool) -> [[Read]] {
        guard let p = picture else { return [] }
        if let r = p.2[exact] { return r }
        let r = readRuns(p.0, p.1, exact: exact); picture!.2[exact] = r
        return r
    }
    func shownNumbers() -> [Spot] {
        guard let number, CGPreflightScreenCaptureAccess(), var (img, area) = pixelsOf(w) else { return [] }
        let page = pagesIn(axWindow(axApp(w), w) ?? axApp(w)).compactMap { frame($0) }.reduce(CGRect.null) { $0.union($1) }
        let part = page.intersection(area).integral, k = CGFloat(img.width) / area.width
        if !page.isNull, let c = img.cropping(to: CGRect(x: (part.minX - area.minX) * k, y: (part.minY - area.minY) * k, width: part.width * k, height: part.height * k)) { img = c; area = part }
        let titles = pagesIn(axWindow(axApp(w), w) ?? axApp(w)).flatMap { pageSearch($0, "", key: "AXHeadingLevel1SearchKey", limit: 3) ?? [] }.compactMap { frame($0) }.filter { $0.width > 40 && $0.height > 8 }
        func under(_ r: CGRect) -> Bool { titles.contains { $0.minX - 4 <= r.midX && r.midX <= $0.maxX + 4 && $0.maxY <= r.midY && r.midY - $0.maxY < 450 } }
        picture = (img, area, [:])
        for exact in [true, false] { // the quick reading garbles raised cents
            let runs = lines(exact)
            let hits = numberBoxes(runs, number, img, area).filter { page.isNull || page.intersects($0.0) }
            if hits.isEmpty { continue }
            // A price with words round it ("108.98 ريال with 27% off"): when the words show there it's found as words. When
            // only the number does, it's the copy written for screen readers, and the number is what they see.
            if let ask = phrase, runs.contains(where: { r in
                let t = String(foldAll(r.map { $0.text.string }.joined(separator: " ")))
                return ask.words.contains { t.contains($0) } && all.contains { s in r.contains { s.rect.insetBy(dx: -4, dy: -4).intersects($0.rect) } }
            }) { return [] }
            let tall = hits.map { $0.0.height }.max()!, lines = runs.map { r in (r.dropFirst().reduce(r[0].rect) { $0.union($1.rect) }, r.map { $0.text.string }.joined(separator: " ")) }
            return hits.map { h in
                let by = lines.filter { !$0.0.intersects(h.0) }.sorted { apart($0.0, h.0) < apart($1.0, h.0) }.prefix(3).map { String($0.1.prefix(40)) }.joined(separator: " · ")
                // The same price again in a box at the side: the main one stands in the column of the page's title.
                let first = hits.count > 1 && under(h.0) && hits.filter { under($0.0) }.count == 1
                if first { main = h.0 }
                return Spot(el: all[0].el, text: text, rect: h.0, score: 0, web: true, shown: h.0, beside: (first ? "under the page's title, " : "") + (hits.count > 1 && h.0.height > tall * 0.9 && hits.contains { $0.0.height < tall * 0.8 } ? "in the largest type, " : "") + by)
            }
        }
        return []
    }
    let drawn = shownNumbers()
    let app = axApp(w), view = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    func box(_ s: Spot) -> [String: Any] {
        let role = axRole(s.el)
        return ["text": String(s.text.prefix(120)), "role": ROLE_NAME[role] ?? role.replacingOccurrences(of: "AX", with: "").lowercased(), "web": s.web,
                "bounds": (s.shown ?? s.rect).numbers.map { Int($0.rounded()) }]
    }
    let seen = drawn.isEmpty ? all.filter { !$0.hidden } : drawn
    if o["every"] as? Bool == true { return ["ok": true, "window": winInfo(w), "matches": seen.map(box)] }
    var pool = seen.isEmpty ? all : seen
    // "Near ريال" tells nothing about a price: every one has it.
    let beside = (o["near"] as? String).flatMap { foldAll($0).isEmpty || number != nil && numberAsked("11 " + $0) == "11" ? nil : $0 }
    if let n = beside {
        let all = drawn.isEmpty ? all : drawn
        let far = drawn.isEmpty ? all.map { stepsTo(n, from: $0) } : all.map { _ in 0 }
        guard let least = far.compactMap({ $0 }).min() else { return ["ok": true, "window": winInfo(w), "error_near": true, "count": all.count] }
        var close = zip(all, far).filter { $0.1 == least }.map { $0.0 }
        // The same part of the page holds several: the one those words are nearest to, when one clearly is.
        if close.count > 1 {
            // Beside another number ("the price by the 27%"): that one's place in the picture too.
            let drawnBy = drawn.isEmpty ? [] : (numberAsked(n) ?? n.split(separator: " ").lazy.compactMap { numberAsked(String($0)) }.first).map { d in [true, false].lazy.map { numberBoxes(lines($0), d, picture!.0, picture!.1).map { $0.0 } }.first { !$0.isEmpty } ?? [] } ?? []
            let by = drawnBy.isEmpty ? findSpots(app, w, n).map { $0.rect } : drawnBy
            let gaps = close.map { s in by.map { apart($0, s.rect) }.min() ?? .infinity }, first = gaps.min()!
            let nearest = zip(close, gaps).filter { $0.1 <= first + 4 }.map { $0.0 }
            if first.isFinite { close = nearest }
        }
        pool = close.contains { !$0.hidden } ? close.filter { !$0.hidden } : close
    }
    let nth = o["nth"] as? Int
    if let k = nth, k < 1 || k > pool.count { return ["ok": true, "window": winInfo(w), "error_nth": true, "count": pool.count] }
    if let m = main, nth == nil, beside == nil, o["any"] as? Bool != true, let k = pool.firstIndex(where: { near($0.rect, m, 0.5) }) {
        let also = pool.enumerated().filter { $0.offset != k }.prefix(4).map { ["nth": $0.offset + 1, "where": placeName($0.element.rect, in: view), "around": $0.element.beside] as [String: Any] }
        return watched(["ok": true, "window": winInfo(w), "match": box(pool[k]), "also": also], app, w, pool[k].rect)
    }
    if pool.count > 1, nth == nil, o["any"] as? Bool != true {
        return ["ok": true, "window": winInfo(w), "count": pool.count, "places": pool.prefix(8).enumerated().map { i, s -> [String: Any] in
            var p: [String: Any] = ["where": s.hidden ? "scrolled out of view" : placeName(s.rect, in: view), "around": aroundSpot(s), "text": String(s.text.prefix(80))]
            // Read off pixels, which is slow: where each is, so the one picked needn't be read again.
            if !drawn.isEmpty, i < 3 { p["match"] = box(s); if let t = watchNear(app, w, s.rect) { p["watch"] = t } }
            return p
        }]
    }
    let chosen = pool[(nth ?? 1) - 1]
    if !drawn.isEmpty { return watched(["ok": true, "window": winInfo(w), "match": box(chosen)], app, w, chosen.rect) }
    // Read again from the same element, the same one of its places, so another with the same words can't take over.
    let mine = { (l: [Spot]) in l.filter { CFEqual($0.el, chosen.el) } }
    let k = mine(all).firstIndex { near($0.rect, chosen.rect, 0.5) } ?? 0
    let again: () -> Spot? = { let l = mine(findSpots(app, w, text)); return k < l.count ? l[k] : l.last }
    bgWin = w; bgApp = app; bgPid = w.pid
    let page = pagesIn(axWindow(app, w) ?? app).compactMap { frame($0) }.first { $0.intersects(CGRect(x: chosen.rect.minX, y: $0.midY, width: 1, height: 1)) } ?? view
    guard var s = settled(chosen, again, view: page, scroll: o["peek"] as? Bool != true) else { return ["ok": true, "window": winInfo(w), "count": pool.count, "gone": true] }
    if number != nil, let r = shownNumbers().min(by: { apart($0.rect, s.rect) < apart($1.rect, s.rect) }), apart(r.rect, s.rect) < 160 { s = r }
    // A PDF's letter positions are only near: the words as drawn, when they can be read there.
    if s.web, o["peek"] as? Bool != true, CGPreflightScreenCaptureAccess(), pdfView(app, w) != nil {
        let b = ocrFind(w, text, all: true, exact: isArabic(text) && s.score > 0, only: s.rect.insetBy(dx: -80, dy: -40)).compactMap { $0["bounds"] as? [CGFloat] }.map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) }
        let hit = b.filter { apart($0, s.rect) == 0 && abs($0.midY - s.rect.midY) < s.rect.height / 2 && $0.width < s.rect.width * 1.5 + 12 }
        if let r = hit.min(by: { abs($0.midX - s.rect.midX) < abs($1.midX - s.rect.midX) }) { s = Spot(el: s.el, text: s.text, rect: r, score: s.score, web: true, shown: r) }
    }
    let done: [String: Any] = ["ok": true, "window": winInfo(w), "match": box(s)]
    return number == nil ? done : watched(done, app, w, s.rect)
}

// ---------- the same, read off the pixels ----------
/// Lines of text in a picture. exact: slower (about a second for a window), but reads Arabic and other scripts the
/// fast way can't; the picture is halved for it on Retina, or it takes five.
func readLines(_ img: CGImage, exact: Bool, scale: CGFloat) -> [VNRecognizedTextObservation] {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = exact ? .accurate : .fast
    req.usesLanguageCorrection = false
    var use = img
    if exact {
        if #available(macOS 12.0, *) {
            let can = (try? req.supportedRecognitionLanguages()) ?? []
            req.recognitionLanguages = ["ar-SA", "en-US"].filter(can.contains)
        }
        if scale > 1.5, let c = CGContext(data: nil, width: img.width / 2, height: img.height / 2, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
            c.interpolationQuality = .high
            c.draw(img, in: CGRect(x: 0, y: 0, width: img.width / 2, height: img.height / 2))
            use = c.makeImage() ?? img
        }
    }
    try? VNImageRequestHandler(cgImage: use).perform([req])
    return req.results ?? []
}
/// Words in lines read off a picture, also when they run on to the next line or two. Boxes in screen points.
func linesFind(_ obs: [VNRecognizedTextObservation], _ q: String, area: CGRect) -> [(CGRect, String)] {
    func onScreen(_ b: CGRect) -> CGRect { CGRect(x: area.minX + b.minX * area.width, y: area.minY + (1 - b.maxY) * area.height, width: b.width * area.width, height: b.height * area.height) }
    let lines = obs.compactMap { o in o.topCandidates(1).first.map { (text: $0, rect: onScreen(o.boundingBox)) } }.sorted { readingOrder($0.rect, $1.rect) }
    func boxes(_ run: [Int]) -> [(CGRect, String)] {
        placesAcross(run.map { lines[$0].text.string }, q).filter { $0.count == run.count }.compactMap { parts in
            let rs: [CGRect] = parts.map { p in
                let t = lines[run[p.piece]].text
                guard let r = Range(p.range, in: t.string), let b = (try? t.boundingBox(for: r))?.boundingBox else { return lines[run[p.piece]].rect }
                return onScreen(b)
            }
            return (rs.dropFirst().reduce(rs[0]) { $0.union($1) }, run.map { lines[$0].text.string }.joined(separator: " "))
        }
    }
    let one = lines.indices.flatMap { boxes([$0]) }
    if !one.isEmpty { return one }
    // The line under another: starts within a line's height of it, and shares its column.
    func under(_ i: Int) -> Int? {
        let a = lines[i].rect
        return lines.indices.filter { j in let b = lines[j].rect; return b.midY > a.maxY - 2 && b.minY - a.maxY < a.height * 1.2 && min(a.maxX, b.maxX) - max(a.minX, b.minX) > 0.3 * min(a.width, b.width) }
            .min { lines[$0].rect.minY < lines[$1].rect.minY }
    }
    return lines.indices.flatMap { i -> [(CGRect, String)] in
        guard let j = under(i) else { return [] }
        let two = boxes([i, j])
        return two.isEmpty ? under(j).map { boxes([i, j, $0]) } ?? [] : two
    }
}
extension CGRect { var numbers: [CGFloat] { [minX, minY, width, height] } }

// ---------- numbers and prices, and what the pointer is on ----------
/// The numbers in a text, digits only, with where each stands: "SAR 1,074.75" is 107475. A space, dot or comma may cut
/// one up ("74 75", its cents raised); any other character ends it.
func numbersIn(_ s: String) -> [(digits: String, range: Range<String.Index>)] {
    var out: [(String, Range<String.Index>)] = [], cur = "", from = s.startIndex, end = s.startIndex, i = s.startIndex
    while i < s.endIndex {
        let next = s.index(after: i), c = s[i]
        if let d = c.wholeNumberValue, c.isNumber, d < 10 { if cur.isEmpty { from = i }; cur += String(d); end = next }
        else if !cur.isEmpty, !(c.isWhitespace || ".,٫٬".contains(c)) || s.distance(from: end, to: i) > 1 { out.append((cur, from ..< end)); cur = "" }
        i = next
    }
    if !cur.isEmpty { out.append((cur, from ..< end)) }
    return out
}
/// Numbers read stuck to the one asked for: "10898 27" or "1089827", a price with the discount beside it.
func stuckTo(_ digits: String, _ s: String) -> Bool {
    let part = digits.hasSuffix("%"), d = part ? String(digits.dropLast()) : digits
    return (part ? hasPercent(s) : d.count >= 3) && numbersIn(s).contains { $0.digits.count > d.count && $0.digits.contains(d) }
}
func hasPercent(_ s: String) -> Bool { s.contains { "%٪".contains($0) } }
let MONEY = "(?:SAR|USD|AED|EGP|KWD|QAR|EUR|GBP|\\p{Sc}|ريال|ر\\.? ?س|درهم|د\\.? ?إ|دينار|جنيه|دولار|يورو)"
/// The price inside longer words, and the words that aren't it: "108.98 ريال مع توفير بنسبة 27".
func priceIn(_ q: String) -> (digits: String, words: [String])? {
    let money = MONEY, num = "\\d[\\d.,٫٬]*\\d"
    guard let r = q.range(of: "\(num)\\s?\(money)|\(money)\\s?\(num)", options: .regularExpression), let d = numbersIn(String(q[r])).first?.digits else { return nil }
    let words = q.replacingCharacters(in: r, with: " ").split { !$0.isLetter }.map { String(foldAll(String($0))) }.filter { $0.count >= 4 }
    return words.isEmpty ? nil : (d, words)
}
/// The one number asked for, when that's all the words are, with or without a currency ("SAR 74.75", "108.98 ريال"; not
/// "1.8B views"): two digits at least. A discount, however its signs are turned round ("-27%", "%27-"), is "27%".
func numberAsked(_ q: String) -> String? {
    let n = numbersIn(q)
    if n.count == 1, hasPercent(q), n[0].digits.count <= 4, q.unicodeScalars.allSatisfy({ $0.properties.generalCategory == .format || CharacterSet.whitespaces.contains($0) || "-–−+%٪.,٫".unicodeScalars.contains($0) || CharacterSet.decimalDigits.contains($0) }) { return n[0].digits + "%" }
    guard n.count == 1, n[0].digits.count >= 2 else { return nil }
    let rest = q.replacingCharacters(in: n[0].range, with: " ").unicodeScalars.filter { $0.properties.generalCategory != .format }.map(String.init).joined().trimmingCharacters(in: .whitespacesAndNewlines)
    guard rest.range(of: "^([A-Z]{2,3}|[A-Z]{0,2}\\p{Sc}|ريال( سعودي)?|ر\\.? ?س\\.?|درهم|د\\.? ?إ\\.?|دينار|د\\.? ?ك\\.?|جنيه|ج\\.? ?م\\.?|ر\\.? ?ق\\.?|دولار|يورو)?$", options: .regularExpression) != nil else { return nil }
    return n[0].digits
}
struct Read { let text: VNRecognizedText; let rect: CGRect }
/// Text read off pixels, joined where it stands side by side: a price's currency, whole part and raised cents.
func readRuns(_ img: CGImage, _ area: CGRect, exact: Bool) -> [[Read]] {
    let all = readLines(img, exact: exact, scale: CGFloat(img.width) / area.width).compactMap { o in o.topCandidates(1).first.map { t -> Read in
        let b = o.boundingBox
        return Read(text: t, rect: CGRect(x: area.minX + b.minX * area.width, y: area.minY + (1 - b.maxY) * area.height, width: b.width * area.width, height: b.height * area.height))
    } }.sorted { $0.rect.minX < $1.rect.minX }
    var runs: [[Read]] = []
    for r in all {
        if let k = runs.firstIndex(where: { let l = $0.last!.rect; return r.rect.minX - l.maxX < 0.45 * max(l.height, r.rect.height) && min(l.maxY, r.rect.maxY) - max(l.minY, r.rect.minY) > 0.5 * min(l.height, r.rect.height) }) { runs[k].append(r) }
        else { runs.append([r]) }
    }
    return runs
}
/// A number's own box in a line that mixes Arabic or other numbers with it, where the reader's letter positions can't be
/// trusted: the line cut at its gaps, and each part read alone.
func numberPart(_ img: CGImage, _ area: CGRect, _ line: CGRect, _ digits: String) -> CGRect? {
    let k = CGFloat(img.width) / area.width, l = line.insetBy(dx: -4, dy: -1).intersection(area)
    let cut = CGRect(x: (l.minX - area.minX) * k, y: (l.minY - area.minY) * k, width: l.width * k, height: l.height * k).integral
    guard let c = img.cropping(to: cut), c.width > 8, c.height > 8, c.width * c.height < 4_000_000 else { return nil }
    let W = c.width, H = c.height
    var px = [UInt8](repeating: 0, count: W * H)
    guard px.withUnsafeMutableBytes({ b -> Bool in
        guard let g = CGContext(data: b.baseAddress, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
        g.draw(c, in: CGRect(x: 0, y: 0, width: W, height: H)); return true
    }) else { return nil }
    var tally = [Int](repeating: 0, count: 256)
    for p in px { tally[Int(p)] += 1 }
    let paper = tally.indices.max { tally[$0] < tally[$1] }!
    let ink = (0 ..< W).map { x in (0 ..< H).contains { abs(Int(px[$0 * W + x]) - paper) > 45 } }
    let fits = CGFloat(digits.count) * 0.25 * CGFloat(H) ... (CGFloat(digits.count) * 0.7 + 3) * CGFloat(H), usual = CGFloat(digits.count) * 0.36 * CGFloat(H)
    // Cut at the gaps between words, then at any: "98" may stand closer to a "27%" than the "1" to its own "0". Parts side by
    // side are tried together, the likeliest widths first.
    var tries: [Range<Int>] = []
    for (gap, most, together) in [(0.17, 16, 3), (0.06, 24, 24)] {
        let parts = inkParts(ink, gap: max(3, Int(Double(H) * gap)))
        if parts.count > most { continue }
        let these = parts.indices.flatMap { a in (a ..< min(parts.count, a + together)).map { parts[a].lowerBound ..< parts[$0].upperBound } }
        tries += these.filter { fits.contains(CGFloat($0.count)) && !tries.contains($0) }.sorted { abs(CGFloat($0.count) - usual) < abs(CGFloat($1.count) - usual) }.prefix(14)
    }
    for p in tries {
        let m = H / 2
        guard let one = c.cropping(to: CGRect(x: p.lowerBound, y: 0, width: p.count, height: H)),
              let g = CGContext(data: nil, width: p.count + 2 * m, height: H + 2 * m, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { continue }
        g.setFillColor(CGColor(gray: CGFloat(paper) / 255, alpha: 1)); g.fill(CGRect(x: 0, y: 0, width: g.width, height: g.height))
        g.draw(one, in: CGRect(x: m, y: m, width: p.count, height: H))
        guard let still = g.makeImage() else { continue }
        let said = readLines(still, exact: true, scale: 1).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
        let read = numbersIn(said)
        if digits.hasSuffix("%") ? read.count == 1 && read[0].digits + "%" == digits && hasPercent(said) : read.contains(where: { $0.digits == digits }) { return CGRect(x: area.minX + (cut.minX + CGFloat(p.lowerBound)) / k, y: line.minY, width: CGFloat(p.count) / k, height: line.height) }
    }
    return nil
}
/// Runs of columns with ink in them; a gap narrower than `gap` doesn't end one.
func inkParts(_ ink: [Bool], gap: Int) -> [Range<Int>] {
    var out: [Range<Int>] = []
    for (x, on) in ink.enumerated() where on {
        if let l = out.last, x - l.upperBound < gap { out[out.count - 1] = l.lowerBound ..< x + 1 } else { out.append(x ..< x + 1) }
    }
    return out
}
/// Where a number shows in the picture, with a currency written against it. Stores draw a price in pieces hidden from
/// accessibility and leave a copy of it for screen readers somewhere else, so only the pixels say where it is.
func numberBoxes(_ runs: [[Read]], _ digits: String, _ img: CGImage, _ area: CGRect) -> [(CGRect, String)] {
    runs.flatMap { run -> [(CGRect, String)] in
        let s = run.map { $0.text.string }.joined(separator: " ")
        if digits.hasSuffix("%") {
            guard stuckTo(digits, s) || hasPercent(s) && numbersIn(s).contains(where: { $0.digits + "%" == digits }) else { return [] }
            let line = run.dropFirst().reduce(run[0].rect) { $0.union($1.rect) }
            if numberAsked(s) == digits { return [(line, digits)] }
            return numberPart(img, area, line, digits).map { [($0, digits)] } ?? []
        }
        let own = numbersIn(s).filter { $0.digits == digits }
        // Only where a part of the line, read alone, says just that number.
        if own.isEmpty, stuckTo(digits, s) {
            let line = run.dropFirst().reduce(run[0].rect) { $0.union($1.rect) }
            return numberPart(img, area, line, digits).map { [($0, digits)] } ?? []
        }
        return own.map { n in
            // Out over what touches it: "SAR74", "$74".
            var lo = n.range.lowerBound, hi = n.range.upperBound, left = 4
            while lo > s.startIndex, left > 0, !s[s.index(before: lo)].isWhitespace, !"-–(%".contains(s[s.index(before: lo)]) { lo = s.index(before: lo); left -= 1 }
            left = 4
            while hi < s.endIndex, left > 0, !s[hi].isWhitespace, !")%".contains(s[hi]) { hi = s.index(after: hi); left -= 1 }
            var at = s.startIndex, box = CGRect.null
            for r in run {
                let t = r.text.string, stop = s.index(at, offsetBy: t.count)
                let a = max(lo, at), b = min(hi, stop)
                if a < b {
                    let ta = t.index(t.startIndex, offsetBy: s.distance(from: at, to: a)), tb = t.index(ta, offsetBy: s.distance(from: a, to: b))
                    let whole = ta == t.startIndex && tb == t.endIndex
                    let mixed = !whole && (numbersIn(t).count > 1 || t.unicodeScalars.contains { (0x0600 ... 0x06FF).contains($0.value) })
                    if mixed, let own = numberPart(img, area, r.rect, digits) { box = box.union(own) }
                    else if !whole, let v = (try? r.text.boundingBox(for: ta ..< tb))?.boundingBox, let o = (try? r.text.boundingBox(for: t.startIndex ..< t.endIndex))?.boundingBox, o.width > 0 {
                        box = box.union(CGRect(x: r.rect.minX + (v.minX - o.minX) / o.width * r.rect.width, y: r.rect.minY, width: v.width / o.width * r.rect.width, height: r.rect.height))
                    } else { box = box.union(r.rect) }
                }
                at = stop < s.endIndex ? s.index(after: stop) : stop
            }
            return (box, String(s[lo ..< hi]))
        }
    }.sorted { readingOrder($0.0, $1.0) }
}

/// Some words of the page near a box read off its pixels, and where they are: watched to tell when the page scrolls,
/// without reading the picture again and again.
func watchNear(_ app: AXUIElement, _ w: Win, _ r: CGRect) -> [String: Any]? {
    let win = CGRect(x: w.x, y: w.y, width: w.w, height: w.h)
    for page in pagesIn(axWindow(app, w) ?? app) {
        guard let view = frame(page)?.intersection(win), view.intersects(r) else { continue }
        let near = (pageSearch(page, "", key: "AXStaticTextSearchKey", limit: 400, visible: true) ?? []).compactMap { e -> (AXUIElement, CGRect)? in
            frame(e).flatMap { $0.height > 8 && $0.width > 8 && view.contains($0) ? (e, $0) : nil }
        }.sorted { apart($0.1, r) < apart($1.1, r) }
        for (e, f) in near.prefix(25) {
            guard let t = str(e, kAXValueAttribute), (8...80).contains(t.count), numbersIn(t).isEmpty, spotsOf(e, t, view: view, web: true).first?.shown != nil else { continue }
            return ["text": t, "bounds": f.numbers.map { Int($0.rounded()) }]
        }
    }
    return nil
}
func watched(_ o: [String: Any], _ app: AXUIElement, _ w: Win, _ r: CGRect) -> [String: Any] {
    var o = o
    if let t = watchNear(app, w, r) { o["watch"] = t }
    return o
}

/// What a box on a page belongs to, for saying what it is: the page's own title, and the nearest words beside it.
func about(_ app: AXUIElement, _ w: Win, _ r: CGRect, not own: String) -> [String: Any] {
    let win = CGRect(x: w.x, y: w.y, width: w.w, height: w.h), mine = String(foldAll(own))
    for page in pagesIn(axWindow(app, w) ?? app) {
        guard let view = frame(page)?.intersection(win), view.intersects(r) else { continue }
        var out: [String: Any] = [:]
        let head = (pageSearch(page, "", key: "AXHeadingLevel1SearchKey", limit: 1) ?? []).first
        if let t = head.map({ h in str(h, kAXTitleAttribute).flatMap { $0.isEmpty ? nil : $0 } ?? piecesIn(h, max: 20).map { $0.1 }.joined(separator: " ") })?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty { out["title"] = String(t.prefix(140)) }
        var seen: Set<String> = [mine]
        let by = (pageSearch(page, "", key: "AXStaticTextSearchKey", limit: 400, visible: true) ?? []).compactMap { e -> (CGFloat, String)? in
            guard let f = frame(e), f.height > 6, f.width > 6, view.intersects(f), let t = str(e, kAXValueAttribute)?.trimmingCharacters(in: .whitespacesAndNewlines), t.filter({ $0.isLetter }).count >= 3 else { return nil }
            return (apart(f, r), String(t.prefix(60)))
        }.filter { $0.0 < 160 }.sorted { $0.0 < $1.0 }.filter { let k = String(foldAll($0.1)); return !mine.contains(k) && seen.insert(k).inserted }.prefix(3).map { $0.1 }
        if !by.isEmpty { out["by"] = Array(by) }
        return out
    }
    return [:]
}

/// What's at a point on screen: its words' box, a control, or the drawn thing there.
func spotAt(_ p: CGPoint) -> [String: Any] {
    guard let w = windows().first(where: { CGRect(x: $0.x, y: $0.y, width: $0.w, height: $0.h).contains(p) }) else { fail("The pointer isn't over a window.") }
    let app = axApp(w)
    var el: AXUIElement?
    // Browsers answer the first question from what they remember, and look for real meanwhile.
    for _ in 0..<2 { AXUIElementCopyElementAtPosition(app, Float(p.x), Float(p.y), &el); Thread.sleep(forTimeInterval: 0.08) }
    var priced = false // the picture has a currency written against the number
    var words: (CGRect, String, String)? = nil
    if let e = el {
        let role = axRole(e), f = frame(e), text = str(e, kAXValueAttribute) ?? str(e, kAXTitleAttribute) ?? str(e, kAXDescriptionAttribute) ?? piecesIn(e, max: 40).map { $0.1 }.joined(separator: " ")
        let small = f.map { $0.insetBy(dx: -3, dy: -3).contains(p) && $0.width > 4 && $0.height > 4 && $0.height <= 170 && $0.width <= 900 } ?? false
        if small, !["AXGroup", "AXWebArea", "AXScrollArea", "AXWindow"].contains(role) { words = (f!, text, ROLE_NAME[role] ?? role.replacingOccurrences(of: "AX", with: "").lowercased()) }
    }
    func answer(_ r: CGRect, _ t: String, _ role: String) -> [String: Any] {
        var o: [String: Any] = ["ok": true, "window": winInfo(w), "match": ["text": String(t.prefix(120)), "role": role, "web": false, "bounds": r.numbers.map { Int($0.rounded()) }]]
        if let n = numberAsked(t) { if n.hasSuffix("%") { o["kind"] = "percentage" } else if priced || numbersIn(t).count == 1 && t.contains(where: { $0.isLetter || $0.isCurrencySymbol }) { o["kind"] = "price" } }
        let near = about(app, w, r, not: t)
        if !near.isEmpty { o["about"] = near }
        return watched(o, app, w, r)
    }
    // The page's own numbers as it writes them: read off pixels, raised cents lose their dot ("7475").
    func written() -> [String: String] {
        var out: [String: String] = [:]
        for page in pagesIn(axWindow(app, w) ?? app) {
            for e in pageSearch(page, "", key: "AXStaticTextSearchKey", limit: 1500) ?? [] {
                if let t = str(e, kAXValueAttribute), t.count <= 24, let n = numberAsked(t), out[n] == nil { out[n] = t.trimmingCharacters(in: .whitespacesAndNewlines) }
            }
        }
        return out
    }
    let numeric = words.map { !numbersIn($0.1).isEmpty } ?? true
    if let f = words, !numeric { return answer(f.0, f.1, f.2) }
    if CGPreflightScreenCaptureAccess(), let (img, area) = pixelsOf(w) {
        let part = CGRect(x: p.x - 320, y: p.y - 90, width: 640, height: 180).intersection(area).integral, k = CGFloat(img.width) / area.width
        if let c = img.cropping(to: CGRect(x: (part.minX - area.minX) * k, y: (part.minY - area.minY) * k, width: part.width * k, height: part.height * k)) {
            for exact in [true, false] { // the quick reading garbles raised cents
                let runs = readRuns(c, part, exact: exact)
                // A price: all of it, though the pointer is on one of its pieces.
                for run in runs where run.contains(where: { $0.rect.insetBy(dx: -8, dy: -6).contains(p) }) {
                    let line = run.map { $0.text.string }.joined(separator: " "), said = numbersIn(line).map { $0.digits }.filter { $0.count >= 2 }
                    if said.isEmpty { continue }
                    let page = written(), stuck = page.keys.filter { stuckTo($0, line) }.sorted { ($0.count, $0) > ($1.count, $1) }
                    // A discount beside the price, which the page may write only in words: "1089827" and a % is "27%" or "10%".
                    let cuts = hasPercent(line) ? said.flatMap { $0.count > 2 ? [$0.suffix(2) + "%", $0.prefix(2) + "%"] : [$0 + "%"] } : []
                    for n in stuck + cuts.filter({ !stuck.contains($0) }) + said {
                        if let b = numberBoxes([run], n, c, part).first(where: { $0.0.insetBy(dx: -8, dy: -6).contains(p) }) {
                            priced = !n.hasSuffix("%") && line.range(of: MONEY, options: .regularExpression) != nil
                            return answer(b.0, page[n] ?? b.1, "text")
                        }
                    }
                }
                if let f = words { return answer(f.0, f.1, f.2) }
                if let r = runs.first(where: { $0.contains { $0.rect.insetBy(dx: -6, dy: -4).contains(p) } }) { return answer(r.dropFirst().reduce(r[0].rect) { $0.union($1.rect) }, r.map { $0.text.string }.joined(separator: " "), "text") }
            }
        }
        if let r = fitRect(in: img, area: area, guess: CGRect(x: p.x - 14, y: p.y - 14, width: 28, height: 28)) { return answer(r, "", "image") }
    }
    if let f = words { return answer(f.0, f.1, f.2) }
    return ["ok": true, "window": winInfo(w)]
}
