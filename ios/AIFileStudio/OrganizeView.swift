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
                folderSection
                instructionSection
                if let error {
                    errorSection(error)
                }
                if let proposal {
                    proposalSections(proposal)
                }
                if let lastResult {
                    resultSection(lastResult)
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
                Text(alertMessage)
            }
        }
    }

    private var alertMessage: String {
        return "\(selected.count)件の操作を実行します。"
    }

    private var rootTitle: String {
        if let root { return shortName(root) }
        return "フォルダを選択"
    }

    private var folderSection: some View {
        Section("対象フォルダ") {
            Button { showPicker = true } label: {
                HStack {
                    Text(rootTitle)
                        .foregroundStyle(root == nil ? .secondary : .primary)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                }
            }
        }
    }

    private var proposeTitle: String {
        if busy { return "整理案を作成中…（時間がかかります）" }
        return "整理案を作成"
    }

    private var instructionSection: some View {
        Section("指示") {
            TextField("例: 科目ごとに整理して", text: $instruction, axis: .vertical)
                .lineLimit(1...4)
            Button {
                Task { await propose() }
            } label: {
                HStack {
                    Image(systemName: "wand.and.stars")
                    Text(proposeTitle)
                }
            }
            .disabled(busy || root == nil)
        }
    }

    private func errorSection(_ message: String) -> some View {
        Section { Text(message).foregroundStyle(.red).font(.footnote) }
    }

    @ViewBuilder
    private func proposalSections(_ proposal: ProposalResponse) -> some View {
        Section("提案") {
            Text(proposal.summary).font(.callout)
            ForEach(proposal.groups) { group in
                HStack {
                    Text(group.name)
                    Spacer()
                    Text(groupCountText(group)).foregroundStyle(.secondary)
                }
            }
        }

        Section(operationsTitle(proposal)) {
            ForEach(proposal.operations) { op in
                operationRow(op)
            }
        }

        Section {
            executeButton
        } footer: {
            if app.isLocal {
                Text("押すまでファイルは変更されません。実行後の取り消しはできません。")
            } else {
                Text("押すまでファイルは変更されません。実行後もPC側の操作履歴から元に戻せます（ゴミ箱移動を除く）。")
            }
        }
    }

    private func groupCountText(_ group: ProposalGroup) -> String {
        let count = group.count ?? 0
        return "\(count)"
    }

    private func operationsTitle(_ proposal: ProposalResponse) -> String {
        return "操作 \(selected.count)/\(proposal.operations.count)"
    }

    private func isSelected(_ op: Operation) -> Bool {
        return selected.contains(op.id)
    }

    private func checkIcon(_ op: Operation) -> String {
        if isSelected(op) { return "checkmark.circle.fill" }
        return "circle"
    }

    private func operationRow(_ op: Operation) -> some View {
        Button { toggle(op) } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: checkIcon(op))
                    .foregroundStyle(isSelected(op) ? Color.accentColor : Color.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(operationText(op)).font(.subheadline)
                    if let reason = op.reason, !reason.isEmpty {
                        Text(reason).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .buttonStyle(.plain)
    }

    private func operationText(_ op: Operation) -> String {
        return "\(op.label): \(op.displayPath)"
    }

    private var executeButtonTitle: String {
        if executing { return "実行中…" }
        return "承認して実行 (\(selected.count))"
    }

    private var executeButton: some View {
        Button {
            confirmExecute = true
        } label: {
            HStack {
                Spacer()
                if executing { ProgressView().padding(.trailing, 6) }
                Text(executeButtonTitle).bold()
                Spacer()
            }
        }
        .disabled(executing || selected.isEmpty)
    }

    private func resultSummary(_ result: ExecuteResponse) -> String {
        return "成功 \(result.okCount)件 / 失敗 \(result.failCount)件"
    }

    private func resultSection(_ result: ExecuteResponse) -> some View {
        Section("実行結果") {
            Text(resultSummary(result))
            ForEach(result.results.filter { !$0.ok }) { item in
                Text(item.error ?? "失敗").font(.caption).foregroundStyle(.red)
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
        guard let root else { return }
        busy = true
        error = nil
        proposal = nil
        lastResult = nil
        defer { busy = false }
        do {
            let response = try await app.propose(root: root, instruction: instruction)
            proposal = response
            selected = Set(response.operations.map(\.id))
        } catch let err {
            self.error = err.localizedDescription
        }
    }

    private func execute() async {
        guard let proposal else { return }
        let operations = proposal.operations.filter { selected.contains($0.id) }
        guard !operations.isEmpty else { return }
        executing = true
        error = nil
        defer { executing = false }
        do {
            let response = try await app.execute(root: proposal.root, operations: operations)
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
                if trail.last != nil {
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
                            if app.isLocal {
                                Label(app.rootLabel(root), systemImage: "folder")
                            } else {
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
        guard let current = trail.last else {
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
