import Foundation

struct Health: Decodable {
    let ok: Bool
    let name: String
    let version: String
    let roots: [String]
}

struct RootsResponse: Decodable {
    let roots: [String]
    let workspaces: [Workspace]
}

struct Workspace: Decodable, Identifiable {
    let id: String
    let name: String
    let icon: String?
    let roots: [String]
}

struct Entry: Decodable, Identifiable {
    let path: String
    let name: String
    let ext: String?
    let isDir: Bool
    let kind: String
    let size: Double
    let mtime: Double

    var id: String { path }
}

struct Listing: Decodable {
    let path: String?
    let parent: String?
    let total: Int
    let entries: [Entry]
}

struct SearchResponse: Decodable {
    let interpretation: String
    let count: Int
    let results: [Entry]
}

struct ProposalGroup: Decodable, Identifiable {
    let name: String
    let description: String?
    let count: Int?

    var id: String { name }
}

/// A file operation prepared on the PC. It is only a proposal until the user approves it.
struct Operation: Codable, Identifiable {
    let type: String
    let source: String?
    let destination: String?
    let reason: String?
    let confidence: Double?

    var id: String { "\(type)|\(source ?? "")|\(destination ?? "")" }

    var label: String {
        switch type {
        case "create_folder": return "フォルダ作成"
        case "move": return "移動"
        case "copy": return "コピー"
        case "rename": return "名前変更"
        case "trash", "delete": return "ゴミ箱へ"
        default: return type
        }
    }

    var displayPath: String {
        if type == "create_folder" { return shortName(destination) }
        if type == "trash" || type == "delete" { return shortName(source) }
        return "\(shortName(source)) → \(shortName(destination))"
    }

    private func shortName(_ value: String?) -> String {
        guard let value, !value.isEmpty else { return "" }
        let parts = value.split(whereSeparator: { $0 == "\\" || $0 == "/" })
        return parts.last.map(String.init) ?? value
    }
}

struct ProposalResponse: Decodable {
    let root: String
    let summary: String
    let groups: [ProposalGroup]
    let operations: [Operation]
    let unclassified: [String]?
}

struct ExecuteResponse: Decodable {
    let okCount: Int
    let failCount: Int
    let results: [ExecutedOperation]
    let entryId: String?
}

struct ExecutedOperation: Decodable, Identifiable {
    let ok: Bool
    let type: String
    let from: String?
    let to: String?
    let path: String?
    let error: String?

    var id: String { "\(type)|\(from ?? path ?? "")|\(to ?? "")|\(ok)" }
}

struct ErrorBody: Decodable {
    let error: String
}
