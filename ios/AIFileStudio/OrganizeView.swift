import SwiftUI

struct OrganizeView: View {
    @EnvironmentObject private var app: AppModel
    @State private var root: String?
    @State private var instruction = ""
    @State private var proposal: ProposalResponse?
    @State private var selected: Set<String> = []
    @State private var busy = false
    @State private var executing = false
    @State private var error: String?
    @State private var lastResult: ExecuteResponse?
    @State private var showPicker = false
    @State private var confirmExecute = false

    var body: some View {
        NavigationStack {
            List {
                Section("対象フォルダ") {
                    Button { showPicker = true } label: {
                        HStack {
                            Text(root.map(shortName) ?? "フォルダを選択")
                                .foregroundStyle(root == nil ? .secondary : .primary)
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.caption)
                                .foregroundStyle(.tertiary)
                        }
                    }
                }

                Section("指示") {
                    TextField("例: 科目ごとに整理して", text: $instruction, axis: .vertical)
                        .lineLimit(1...4)
                    Button {
                        Task { await propose() }
                    } label: {
                        HStack {
                            Image(systemName: "wand.and.stars")
                            Text(busy ? "整理案を作成中…（時間がかかります）" : "整理案を作成")
                        }
                    }
                    .disabled(busy || root == nil)
                }

                if let error {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }

                if let proposal {
                    Section("提案") {
                        Text(proposal.summary).font(.callout)
                        ForEach(proposal.groups) { group in
                            HStack {
                                Text(group.name)
                                Spacer()
                                Text("\(group.count ?? 0)").foregroundStyle(.secondary)
                            }
                        }
                    }

                    Section("操作 \(selected.count)/\(proposal.operations.count)") {
                        ForEach(proposal.operations) { op in
                            Button { toggle(op) } label: {
                                HStack(alignment: .top, spacing: 10) {
                                    Image(systemName: selected.contains(op.id) ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(selected.contains(op.id) ? .accentColor : .secondary)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("\(op.label): \(op.displayPath)").font(.subheadline)
                                        if let reason = op.reason, !reason.isEmpty {
                                            Text(reason).font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    Section {
                        Button {
                            confirmExecute = true
                        } label: {
                            HStack {
                                Spacer()
                                if executing { ProgressView().padding(.trailing, 6) }
                                Text(executing ? "実行中…" : "承認して実行 (\(selected.count))").bold()
                                Spacer()
                            }
                        }
                        .disabled(executing || selected.isEmpty)
                    } footer: {
                        Text("押すまでファイルは変更されません。実行後もPC側の操作履歴から元に戻せます（ゴミ箱移動を除く）。")
                    }
                }

                if let lastResult {
                    Section("実行結果") {
                        Text("成功 \(lastResult.okCount)件 / 失敗 \(lastResult.failCount)件")
                        ForEach(lastResult.results.filter { !$0.ok }) { item in
                            Text(item.error ?? "失敗").font(.caption).foregroundStyle(.red)
                        }
                    }
                }
            }
            .navigationTitle("AI整理")
            .sheet(isPresented: $showPicker) {
                FolderPickerView { picked in
                    root = picked
                    proposal = nil
                    selected = []
                    lastResult = nil
                }
                .environmentObject(app)
            }
            .alert("操作を実行しますか？", isPresented: $confirmExecute) {
                Button("キャンセル", role: .cancel) {}
                Button("実行", role: .destructive) { Task { await execute() } }
            } message: {
                Text("\(selected.count)件の操作を実行します。")
            }
        }
    }

    private func shortName(_ path: String) -> String {
        let parts = path.split(whereSeparator: { $0 == "\\" || $0 == "/" })
        return parts.last.map(String.init) ?? path
    }

    private func toggle(_ op: Operation) {
        if selected.contains(op.id) { selected.remove(op.id) } else { selected.insert(op.id) }
    }

    private func propose() async {
        guard let client = app.client, let root else { return }
        busy = true
        error = nil
        proposal = nil
        lastResult = nil
        defer { busy = false }
        struct Body: Encodable {
            let root: String
            let instruction: String
        }
        do {
            let response: ProposalResponse = try await client.post(
                "/api/ai/propose",
                body: Body(root: root, instruction: instruction),
                timeout: 900
            )
            proposal = response
            selected = Set(response.operations.map(\.id))
        } catch let err {
            self.error = err.localizedDescription
        }
    }

    private func execute() async {
        guard let client = app.client, let proposal else { return }
        let operations = proposal.operations.filter { selected.contains($0.id) }
        guard !operations.isEmpty else { return }
        executing = true
        error = nil
        defer { executing = false }
        struct Body: Encodable {
            let root: String
            let operations: [Operation]
        }
        do {
            let response: ExecuteResponse = try await client.post(
                "/api/ops/execute",
                body: Body(root: proposal.root, operations: operations),
                timeout: 300
            )
            lastResult = response
            if response.failCount > 0 {
                self.error = "\(response.failCount)件の操作に失敗しました。"
            }
        } catch let err {
            self.error = err.localizedDescription
        }
    }
}

struct FolderPickerView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.dismiss) private var dismiss
    let onPick: (String) -> Void

    @State private var trail: [String] = []
    @State private var listing: Listing?
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if !trail.isEmpty {
                    Button { trail.removeLast() } label: {
                        Label("上へ", systemImage: "chevron.left")
                    }
                }
                if let error {
                    Text(error).foregroundStyle(.red).font(.footnote)
                }
                if let current = trail.last {
                    if let listing {
                        ForEach(listing.entries.filter(\.isDir)) { entry in
                            Button { trail.append(entry.path) } label: {
                                Label(entry.name, systemImage: "folder")
                            }
                            .buttonStyle(.plain)
                        }
                        if listing.entries.filter(\.isDir).isEmpty && !loading {
                            Text("このフォルダにサブフォルダはありません").font(.footnote).foregroundStyle(.secondary)
                        }
                    } else if loading {
                        HStack { Spacer(); ProgressView(); Spacer() }
                    }
                } else {
                    ForEach(app.roots, id: \.self) { root in
                        Button { trail.append(root) } label: {
                            Label(root, systemImage: "folder")
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .navigationTitle(trail.last.map(shortName) ?? "フォルダを選択")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("閉じる") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("選択") {
                        if let current = trail.last {
                            onPick(current)
                            dismiss()
                        }
                    }
                    .disabled(trail.isEmpty)
                }
            }
            .task(id: trail.last) { await load() }
        }
    }

    private func shortName(_ path: String) -> String {
        let parts = path.split(whereSeparator: { $0 == "\\" || $0 == "/" })
        return parts.last.map(String.init) ?? path
    }

    private func load() async {
        guard let client = app.client, let current = trail.last else {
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
