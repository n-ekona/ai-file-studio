import Foundation
import QuickLookThumbnailing
import UIKit
import UniformTypeIdentifiers

enum LocalError: LocalizedError {
    case notFound(String)
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .notFound(let path):
            return "見つかりません: \(path)"
        case .failed(let message):
            return message
        }
    }
}

struct LocalRoot: Codable, Identifiable {
    var name: String
    var path: String
    var bookmark: Data?
    var isDocuments: Bool

    var id: String { path }
}

/// Reads and organizes files that are on the iPhone itself (no PC needed).
final class LocalStore {
    enum Grouping {
        case kind
        case ext
        case month
    }

    private static let storageKey = "localFolderBookmarks"
    private let fm = FileManager.default
    private let docsPath: String
    private(set) var roots: [LocalRoot] = []
    private var accessedURLs: [URL] = []
    /// The URL each root was opened with. Network shares (SMB) and cloud folders
    /// only work through the URL the picker gave us, so files are opened relative
    /// to this URL instead of a plain file path.
    private var rootURLs: [String: URL] = [:]

    init() {
        docsPath = fm.urls(for: .documentDirectory, in: .userDomainMask)[0].path
        rootURLs[docsPath] = URL(fileURLWithPath: docsPath, isDirectory: true)
        load()
    }

    /// URL for a path inside one of the roots, or a plain file URL otherwise.
    func url(forPath path: String) -> URL {
        var best: (String, URL)?
        for (rootPath, rootURL) in rootURLs where path == rootPath || path.hasPrefix(rootPath + "/") {
            if best == nil || rootPath.count > best!.0.count {
                best = (rootPath, rootURL)
            }
        }
        if let best {
            let relative = String(path.dropFirst(best.0.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            return relative.isEmpty ? best.1 : best.1.appendingPathComponent(relative)
        }
        return URL(fileURLWithPath: path)
    }

    // MARK: - Roots

    private func load() {
        roots = [LocalRoot(name: "この iPhone 内", path: docsPath, bookmark: nil, isDocuments: true)]
        guard let data = UserDefaults.standard.data(forKey: Self.storageKey),
              let saved = try? JSONDecoder().decode([LocalRoot].self, from: data) else { return }
        for item in saved {
            guard !item.isDocuments, let bookmark = item.bookmark else { continue }
            var stale = false
            guard let url = try? URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) else { continue }
            if url.startAccessingSecurityScopedResource() {
                accessedURLs.append(url)
            }
            var root = LocalRoot(name: item.name, path: url.path, bookmark: bookmark, isDocuments: false)
            if stale, let fresh = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
                root.bookmark = fresh
            }
            if !roots.contains(where: { $0.path == root.path }) {
                roots.append(root)
                rootURLs[root.path] = url
            }
        }
    }

    private func persist() {
        let saved = roots.filter { !$0.isDocuments }
        if let data = try? JSONEncoder().encode(saved) {
            UserDefaults.standard.set(data, forKey: Self.storageKey)
        }
    }

    @discardableResult
    func addFolder(_ url: URL) -> Bool {
        let started = url.startAccessingSecurityScopedResource()
        guard let bookmark = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) else {
            if started { url.stopAccessingSecurityScopedResource() }
            return false
        }
        let path = url.path
        if roots.contains(where: { $0.path == path }) {
            if started { url.stopAccessingSecurityScopedResource() }
            return false
        }
        if started {
            accessedURLs.append(url)
        }
        roots.append(LocalRoot(name: url.lastPathComponent, path: path, bookmark: bookmark, isDocuments: false))
        rootURLs[path] = url
        persist()
        return true
    }

    func removeFolder(path: String) {
        guard let index = roots.firstIndex(where: { $0.path == path && !$0.isDocuments }) else { return }
        let root = roots.remove(at: index)
        rootURLs.removeValue(forKey: root.path)
        if let match = accessedURLs.firstIndex(where: { $0.path == root.path }) {
            accessedURLs[match].stopAccessingSecurityScopedResource()
            accessedURLs.remove(at: match)
        }
        persist()
    }

    func rootPaths() -> [String] {
        roots.map(\.path)
    }

    func rootName(_ path: String) -> String {
        roots.first(where: { $0.path == path })?.name ?? path
    }

    // MARK: - Listing

    private func kind(for url: URL, isDir: Bool) -> String {
        if isDir { return "フォルダ" }
        let ext = url.pathExtension.lowercased()
        guard !ext.isEmpty, let type = UTType(filenameExtension: ext) else { return "その他" }
        if type.conforms(to: .image) { return "画像" }
        if type.conforms(to: .movie) || type.conforms(to: .video) { return "動画" }
        if type.conforms(to: .audio) { return "音声" }
        if type.conforms(to: .pdf) { return "書類" }
        if type.conforms(to: .text) || type.conforms(to: .spreadsheet) || type.conforms(to: .presentation) || type.conforms(to: .content) { return "書類" }
        if type.conforms(to: .sourceCode) { return "書類" }
        if type.conforms(to: .archive) { return "圧縮" }
        return "その他"
    }

    private func makeEntry(url: URL) -> Entry? {
        let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey])
        var isDir = values?.isDirectory ?? false
        if values == nil {
            // Network files may not return resource values until they are fetched.
            var checked: ObjCBool = false
            if fm.fileExists(atPath: url.path, isDirectory: &checked) { isDir = checked.boolValue }
        }
        let name = url.lastPathComponent
        guard !name.isEmpty else { return nil }
        let ext = url.pathExtension.lowercased()
        let size = Double(values?.fileSize ?? 0)
        let mtime = (values?.contentModificationDate ?? Date()).timeIntervalSince1970
        return Entry(
            path: url.path,
            name: name,
            ext: ext.isEmpty ? nil : ext,
            isDir: isDir,
            kind: kind(for: url, isDir: isDir),
            size: size,
            mtime: mtime
        )
    }

    func list(path: String) throws -> Listing {
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue else {
            throw LocalError.notFound(path)
        }
        // List by URL, not by path: network (SMB) folders only list correctly
        // through the URL the picker returned.
        let dirURL = url(forPath: path)
        let keys: [URLResourceKey] = [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]
        let urls = (try? fm.contentsOfDirectory(at: dirURL, includingPropertiesForKeys: keys, options: [])) ?? []
        var entries = urls.compactMap { makeEntry(url: $0) }
        entries.sort { a, b in
            if a.isDir != b.isDir { return a.isDir }
            return a.name.localizedStandardCompare(b.name) == .orderedAscending
        }
        let parent = parentPath(of: path)
        return Listing(path: path, parent: parent, total: entries.count, entries: Array(entries.prefix(400)))
    }

    private func parentPath(of path: String) -> String? {
        let itemURL = url(forPath: path)
        let parent = itemURL.deletingLastPathComponent().path
        guard parent != path else { return nil }
        for root in roots {
            if parent == root.path || parent.hasPrefix(root.path + "/") { return parent }
        }
        return nil
    }

    private func allFiles(limit: Int = 5000) -> [URL] {
        var files: [URL] = []
        let keys: [URLResourceKey] = [.isDirectoryKey]
        for root in roots {
            let rootURL = url(forPath: root.path)
            guard let enumerator = fm.enumerator(at: rootURL, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
            for case let url as URL in enumerator {
                let isDir = (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory ?? false
                if isDir { continue }
                files.append(url)
                if files.count >= limit { return files }
            }
        }
        return files
    }

    // MARK: - Thumbnails

    func thumbData(path: String, px: Int) async -> Data? {
        await Self.thumbnailData(for: url(forPath: path), px: px)
    }

    /// Thumbnail for any file URL (local file, or a file downloaded from the PC).
    /// `.all` lets Quick Look use its PDF/video generators instead of only photos.
    static func thumbnailData(for itemURL: URL, px: Int) async -> Data? {
        let size = CGSize(width: CGFloat(px), height: CGFloat(px))
        let request = QLThumbnailGenerator.Request(fileAt: itemURL, size: size, scale: 1, representationTypes: .all)
        guard let representation = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request) else { return nil }
        return representation.uiImage.jpegData(compressionQuality: 0.7)
    }

    // MARK: - Search

    func search(query: String) throws -> SearchResponse {
        var text = query.lowercased().replacingOccurrences(of: "　", with: " ")
        var kinds: Set<String> = []
        var exts: Set<String> = []
        var dateLabel: String?
        var range: (Date, Date)?

        let dateWords = ["先週", "今週", "今月", "先月", "今年", "去年", "今日", "昨日", "きょう"]
        for word in dateWords where text.contains(word) {
            if let found = dateRange(for: word) {
                range = found
                dateLabel = word
            }
            text = text.replacingOccurrences(of: word, with: " ")
            break
        }

        let kindWords: [(String, [String])] = [
            ("画像", ["画像", "写真", "フォト", "picture", "photo", "image"]),
            ("動画", ["動画", "ビデオ", "ムービー", "video", "movie"]),
            ("音声", ["音声", "音楽", "オーディオ", "audio", "music"]),
            ("書類", ["書類", "文書", "ドキュメント", "document"]),
            ("圧縮", ["圧縮", "アーカイブ"]),
        ]
        for (kindName, words) in kindWords {
            for word in words where text.contains(word) {
                kinds.insert(kindName)
                text = text.replacingOccurrences(of: word, with: " ")
            }
        }

        let separators = ["の", "を", "に", "が", "は", "と", "や", "で", "へ", "も", "、", "。", ",", "."]
        for separator in separators {
            text = text.replacingOccurrences(of: separator, with: " ")
        }

        let knownExts: Set<String> = [
            "pdf", "png", "jpg", "jpeg", "heic", "heif", "gif", "webp",
            "mp4", "mov", "m4v", "mp3", "wav", "m4a", "aac", "flac",
            "txt", "md", "csv", "json", "xml", "html", "doc", "docx",
            "xls", "xlsx", "ppt", "pptx", "rtf", "zip", "rar", "7z",
            "swift", "js", "py", "ts",
        ]
        let stopWords: Set<String> = [
            "ください", "探して", "見せて", "検索", "ファイル", "一覧", "出して", "について", "教えて", "して",
        ]
        var terms: [String] = []
        for token in text.split(separator: " ").map(String.init) {
            var cleaned = token.trimmingCharacters(in: CharacterSet(charactersIn: "。、,.!?！？"))
            if cleaned.hasSuffix("ファイル") {
                cleaned = String(cleaned.dropLast("ファイル".count))
            }
            if cleaned.isEmpty { continue }
            if !cleaned.hasPrefix(".") && knownExts.contains(cleaned) {
                exts.insert(cleaned)
            } else if stopWords.contains(cleaned) {
                continue
            } else {
                terms.append(cleaned)
            }
        }

        var parts: [String] = []
        if let dateLabel { parts.append("日付: \(dateLabel)") }
        if !kinds.isEmpty { parts.append("種類: \(kinds.sorted().joined(separator: "・"))") }
        if !exts.isEmpty { parts.append("拡張子: \(exts.sorted().joined(separator: "・"))") }
        if !terms.isEmpty { parts.append("名前: \(terms.joined(separator: "・"))") }
        guard !parts.isEmpty else {
            return SearchResponse(interpretation: "検索条件がありません。名前の言葉や「画像」「先週」などを入れてください。", count: 0, results: [])
        }
        let interpretation = parts.joined(separator: " / ")

        var matched: [Entry] = []
        for url in allFiles() {
            guard let entry = makeEntry(url: url) else { continue }
            if !kinds.isEmpty && !kinds.contains(entry.kind) { continue }
            if !exts.isEmpty {
                let ext = entry.ext ?? ""
                if !exts.contains(ext) { continue }
            }
            if let range {
                let date = Date(timeIntervalSince1970: entry.mtime)
                if date < range.0 || date >= range.1 { continue }
            }
            if !terms.isEmpty && !nameMatches(entry.name, terms: terms) { continue }
            matched.append(entry)
        }
        matched.sort { $0.mtime > $1.mtime }
        return SearchResponse(interpretation: interpretation, count: matched.count, results: Array(matched.prefix(200)))
    }

    private func compact(_ value: String) -> String {
        value.lowercased().filter { !$0.isWhitespace && $0 != "_" && $0 != "-" }
    }

    private func nameMatches(_ name: String, terms: [String]) -> Bool {
        let lower = name.lowercased()
        let compactName = compact(name)
        for term in terms {
            if lower.contains(term) { continue }
            let compactTerm = compact(term)
            if !compactTerm.isEmpty && compactName.contains(compactTerm) { continue }
            return false
        }
        return true
    }

    private func dateRange(for word: String) -> (Date, Date)? {
        let cal = Calendar.current
        let now = Date()
        let today = cal.startOfDay(for: now)
        switch word {
        case "今日", "きょう":
            guard let end = cal.date(byAdding: .day, value: 1, to: today) else { return nil }
            return (today, end)
        case "昨日":
            guard let start = cal.date(byAdding: .day, value: -1, to: today) else { return nil }
            return (start, today)
        case "今週":
            guard let week = cal.dateInterval(of: .weekOfYear, for: now) else { return nil }
            return (week.start, week.end)
        case "先週":
            guard let thisWeek = cal.dateInterval(of: .weekOfYear, for: now),
                  let start = cal.date(byAdding: .weekOfYear, value: -1, to: thisWeek.start),
                  let end = cal.date(byAdding: .weekOfYear, value: 1, to: start) else { return nil }
            return (start, end)
        case "今月":
            guard let month = cal.dateInterval(of: .month, for: now) else { return nil }
            return (month.start, month.end)
        case "先月":
            guard let thisMonth = cal.dateInterval(of: .month, for: now),
                  let start = cal.date(byAdding: .month, value: -1, to: thisMonth.start),
                  let end = cal.date(byAdding: .month, value: 1, to: start) else { return nil }
            return (start, end)
        case "今年":
            guard let year = cal.dateInterval(of: .year, for: now) else { return nil }
            return (year.start, year.end)
        case "去年":
            guard let thisYear = cal.dateInterval(of: .year, for: now),
                  let start = cal.date(byAdding: .year, value: -1, to: thisYear.start),
                  let end = cal.date(byAdding: .year, value: 1, to: start) else { return nil }
            return (start, end)
        default:
            return nil
        }
    }

    // MARK: - Organize proposal

    private func groupName(for entry: Entry, grouping: Grouping) -> String {
        switch grouping {
        case .ext:
            guard let ext = entry.ext, !ext.isEmpty else { return "拡張子なし" }
            return ext.uppercased()
        case .month:
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyy-MM"
            return formatter.string(from: Date(timeIntervalSince1970: entry.mtime))
        case .kind:
            return entry.kind
        }
    }

    func propose(root: String, instruction: String) throws -> ProposalResponse {
        let rootURL = url(forPath: root)
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: root, isDirectory: &isDir), isDir.boolValue else {
            throw LocalError.notFound(root)
        }
        let keys: [URLResourceKey] = [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]
        let urls = (try? fm.contentsOfDirectory(at: rootURL, includingPropertiesForKeys: keys, options: [])) ?? []
        let entries = urls.compactMap { makeEntry(url: $0) }.filter { !$0.isDir && !$0.name.hasPrefix(".") }

        let q = instruction.lowercased()
        let grouping: Grouping
        if q.contains("拡張子") {
            grouping = .ext
        } else if q.contains("日付") || q.contains("年月") || q.contains("月ごと") || q.contains("年ごと") || q.contains("作成日") || q.contains("日ごと") || q.contains("月別") {
            grouping = .month
        } else {
            grouping = .kind
        }

        var buckets: [String: [Entry]] = [:]
        for entry in entries {
            let name = groupName(for: entry, grouping: grouping)
            buckets[name, default: []].append(entry)
        }

        let order: [String]
        switch grouping {
        case .kind:
            let preferred = ["画像", "動画", "音声", "書類", "圧縮", "その他"]
            order = preferred.filter { buckets[$0] != nil } + buckets.keys.filter { !preferred.contains($0) }.sorted()
        case .month:
            order = buckets.keys.sorted(by: >)
        case .ext:
            order = buckets.keys.sorted()
        }

        let ruleName: String
        switch grouping {
        case .kind: ruleName = "種類ごと"
        case .ext: ruleName = "拡張子ごと"
        case .month: ruleName = "年月ごと"
        }

        var operations: [Operation] = []
        var groups: [ProposalGroup] = []
        for name in order {
            guard let files = buckets[name], !files.isEmpty else { continue }
            let folderPath = rootURL.appendingPathComponent(name).path
            operations.append(Operation(type: "create_folder", source: nil, destination: folderPath, reason: "格納先フォルダ", confidence: nil))
            for file in files {
                let destination = rootURL.appendingPathComponent(name).appendingPathComponent(file.name).path
                operations.append(Operation(type: "move", source: file.path, destination: destination, reason: "\(ruleName)に分類", confidence: nil))
            }
            groups.append(ProposalGroup(name: name, description: nil, count: files.count))
        }

        let summary: String
        if entries.isEmpty {
            summary = "このフォルダに整理できるファイルはありません。"
        } else {
            let label = instruction.isEmpty ? "おまかせ" : instruction
            summary = "「\(label)」から「\(ruleName)」のルールを選び、\(entries.count)件のファイルを\(groups.count)個のフォルダに分ける案を作りました。判定はこの iPhone 内のルールで行います。"
        }
        return ProposalResponse(root: root, summary: summary, groups: groups, operations: operations, unclassified: nil)
    }

    // MARK: - Execute

    private func uniquePath(_ path: String) -> String {
        guard fm.fileExists(atPath: path) else { return path }
        let itemURL = url(forPath: path)
        let dir = itemURL.deletingLastPathComponent()
        let ext = itemURL.pathExtension
        let base = itemURL.deletingPathExtension().lastPathComponent
        var index = 2
        while true {
            let name = ext.isEmpty ? "\(base) \(index)" : "\(base) \(index).\(ext)"
            let candidate = dir.appendingPathComponent(name).path
            if !fm.fileExists(atPath: candidate) { return candidate }
            index += 1
        }
    }

    func execute(root: String, operations: [Operation]) throws -> ExecuteResponse {
        var results: [ExecutedOperation] = []
        for op in operations {
            do {
                switch op.type {
                case "create_folder":
                    guard let destination = op.destination, !destination.isEmpty else {
                        throw LocalError.failed("作成先がありません")
                    }
                    try fm.createDirectory(at: url(forPath: destination), withIntermediateDirectories: true)
                    results.append(ExecutedOperation(ok: true, type: op.type, from: nil, to: destination, path: nil, error: nil))
                case "move", "copy", "rename":
                    guard let source = op.source, let destination = op.destination else {
                        throw LocalError.failed("元または移動先がありません")
                    }
                    guard fm.fileExists(atPath: source) else {
                        throw LocalError.failed("元のファイルが見つかりません")
                    }
                    let finalDestination = uniquePath(destination)
                    let sourceURL = url(forPath: source)
                    let destinationURL = url(forPath: finalDestination)
                    if op.type == "copy" {
                        try fm.copyItem(at: sourceURL, to: destinationURL)
                    } else {
                        try fm.moveItem(at: sourceURL, to: destinationURL)
                    }
                    results.append(ExecutedOperation(ok: true, type: op.type, from: source, to: finalDestination, path: nil, error: nil))
                case "trash", "delete":
                    guard let source = op.source else {
                        throw LocalError.failed("対象がありません")
                    }
                    guard fm.fileExists(atPath: source) else {
                        throw LocalError.failed("ファイルが見つかりません")
                    }
                    try fm.removeItem(at: url(forPath: source))
                    results.append(ExecutedOperation(ok: true, type: op.type, from: source, to: nil, path: nil, error: nil))
                default:
                    throw LocalError.failed("この操作には対応していません: \(op.type)")
                }
            } catch {
                results.append(ExecutedOperation(ok: false, type: op.type, from: op.source, to: op.destination, path: nil, error: error.localizedDescription))
            }
        }
        let okCount = results.filter { $0.ok }.count
        return ExecuteResponse(okCount: okCount, failCount: results.count - okCount, results: results, entryId: nil)
    }
}
