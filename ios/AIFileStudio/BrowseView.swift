import SwiftUI
import UIKit

struct BrowseView: View {
    @EnvironmentObject private var app: AppModel
    @State private var trail: [String] = []
    @State private var listing: Listing?
    @State private var loading = false
    @State private var error: String?

    private var current: String? { trail.last }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Text(error).foregroundStyle(.red).font(.footnote)
                }
                if current != nil {
                    if let listing {
                        Section {
                            ForEach(listing.entries) { entry in
                                Button {
                                    if entry.isDir { trail.append(entry.path) }
                                } label: {
                                    EntryRow(entry: entry)
                                }
                                .buttonStyle(.plain)
                            }
                        } footer: {
                            Text("\(listing.total)件")
                        }
                    } else if loading {
                        HStack { Spacer(); ProgressView(); Spacer() }
                    }
                } else {
                    Section("操作を許可するフォルダ") {
                        ForEach(app.roots, id: \.self) { root in
                            Button { trail.append(root) } label: {
                                Label(root, systemImage: "folder")
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    if !app.workspaces.isEmpty {
                        Section("ワークスペース") {
                            ForEach(app.workspaces) { workspace in
                                ForEach(workspace.roots, id: \.self) { root in
                                    Button { trail.append(root) } label: {
                                        Label("\(workspace.icon ?? "📁") \(workspace.name)", systemImage: "square.stack")
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                    if app.roots.isEmpty {
                        Text("PC側の 設定 →「操作を許可するフォルダ」にフォルダを登録してください。")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle(current.map(shortName) ?? "ブラウズ")
            .toolbar {
                if !trail.isEmpty {
                    ToolbarItem(placement: .topBarLeading) {
                        Button { trail.removeLast() } label: {
                            Label("上へ", systemImage: "chevron.left")
                        }
                    }
                }
            }
            .refreshable { await load() }
            .task(id: current) { await load() }
        }
    }

    private func shortName(_ path: String) -> String {
        let parts = path.split(whereSeparator: { $0 == "\\" || $0 == "/" })
        return parts.last.map(String.init) ?? path
    }

    private func load() async {
        guard let client = app.client, let current else {
            listing = nil
            return
        }
        loading = true
        error = nil
        defer { loading = false }
        do {
            let next: Listing = try await client.get("/api/list", query: [
                URLQueryItem(name: "path", value: current),
                URLQueryItem(name: "limit", value: "400"),
            ])
            listing = next
        } catch let err {
            self.error = err.localizedDescription
            listing = nil
        }
    }
}

struct EntryRow: View {
    let entry: Entry

    var body: some View {
        HStack(spacing: 10) {
            if entry.isDir {
                Image(systemName: "folder")
                    .font(.title2)
                    .foregroundStyle(.blue)
                    .frame(width: 44, height: 44)
            } else {
                RemoteThumb(path: entry.path)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.name).lineLimit(2)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var detail: String {
        if entry.isDir { return "フォルダ" }
        let size = ByteCountFormatter.string(fromByteCount: Int64(entry.size), countStyle: .file)
        return "\(entry.kind) · \(size)"
    }
}

struct RemoteThumb: View {
    @EnvironmentObject private var app: AppModel
    let path: String
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
            } else {
                RoundedRectangle(cornerRadius: 6)
                    .fill(Color.secondary.opacity(0.15))
                    .overlay(Image(systemName: "doc").foregroundStyle(.secondary))
            }
        }
        .frame(width: 44, height: 44)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .task(id: path) {
            guard image == nil, let data = await app.client?.thumbData(path: path, px: 160) else { return }
            image = UIImage(data: data)
        }
    }
}
