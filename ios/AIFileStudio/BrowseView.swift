import QuickLook
import SwiftUI
import UIKit

struct BrowseView: View {
    @EnvironmentObject private var app: AppModel
    @State private var trail: [String] = []
    @State private var listing: Listing?
    @State private var loading = false
    @State private var error: String?
    @State private var preview: PreviewItem?
    @State private var openingPath: String?

    private var current: String? { trail.last }
    private var workspaceRoots: Set<String> { Set(app.workspaces.flatMap { $0.roots }) }
    private var looseRoots: [String] { app.roots.filter { !workspaceRoots.contains($0) } }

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
                                    if entry.isDir {
                                        trail.append(entry.path)
                                    } else {
                                        // Tapping a file opens it in Quick Look. Local files
                                        // use the folder's security-scoped URL; PC files are
                                        // downloaded first, then opened.
                                        openFile(entry)
                                    }
                                } label: {
                                    HStack(spacing: 8) {
                                        EntryRow(entry: entry)
                                        if openingPath == entry.path {
                                            Spacer()
                                            ProgressView()
                                        }
                                    }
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
                    if app.isLocal {
                        Section("フォルダ") {
                            ForEach(app.roots, id: \.self) { root in
                                Button { trail.append(root) } label: {
                                    Label(app.rootLabel(root), systemImage: "folder")
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    } else {
                        if !looseRoots.isEmpty {
                            Section("操作を許可するフォルダ") {
                                ForEach(looseRoots, id: \.self) { root in
                                    remoteRootButton(root)
                                }
                            }
                        }
                        ForEach(app.workspaces) { workspace in
                            Section {
                                ForEach(workspace.roots, id: \.self) { root in
                                    remoteRootButton(root)
                                }
                            } header: {
                                Label("\(workspace.icon ?? "📁") \(workspace.name)", systemImage: "square.stack")
                            }
                        }
                        if app.roots.isEmpty && app.workspaces.isEmpty {
                            Text("PC側の 設定 →「操作を許可するフォルダ」にフォルダを登録してください。")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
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
            .sheet(item: $preview) { item in
                FilePreview(url: item.url)
                    .ignoresSafeArea()
            }
        }
    }

    private func shortName(_ path: String) -> String {
        let parts = path.split(whereSeparator: { $0 == "\\" || $0 == "/" })
        return parts.last.map(String.init) ?? path
    }

    private func remoteRootButton(_ root: String) -> some View {
        Button { trail.append(root) } label: {
            HStack(spacing: 10) {
                Image(systemName: "folder")
                    .foregroundStyle(.blue)
                VStack(alignment: .leading, spacing: 2) {
                    Text(shortName(root))
                    Text(root)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
        }
        .buttonStyle(.plain)
    }

    private func openFile(_ entry: Entry) {
        Task { @MainActor in
            openingPath = entry.path
            defer { openingPath = nil }
            do {
                let url = try await app.prepareFile(path: entry.path, force: true)
                preview = PreviewItem(url: url)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func load() async {
        guard let current else {
            listing = nil
            return
        }
        loading = true
        error = nil
        defer { loading = false }
        do {
            listing = try await app.list(current)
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
                EntryThumb(path: entry.path)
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

struct EntryThumb: View {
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
            guard image == nil, let data = await app.thumbData(path: path, px: 160) else { return }
            image = UIImage(data: data)
        }
    }
}

struct PreviewItem: Identifiable {
    let id = UUID()
    let url: URL
}

/// Full-screen Quick Look preview for one file.
struct FilePreview: UIViewControllerRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator {
        Coordinator(url: url)
    }

    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }

    func updateUIViewController(_ controller: QLPreviewController, context: Context) {
        context.coordinator.url = url
        controller.reloadData()
    }

    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        var url: URL

        init(url: URL) {
            self.url = url
        }

        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
            url as NSURL
        }
    }
}
