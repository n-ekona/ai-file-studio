import SwiftUI

struct AISearchView: View {
    @EnvironmentObject private var app: AppModel
    @State private var query = ""
    @State private var result: SearchResponse?
    @State private var busy = false
    @State private var error: String?
    @State private var preview: PreviewItem?
    @State private var openingPath: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        TextField("例: 先週の化学のプリント", text: $query)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .onSubmit { Task { await run() } }
                        Button {
                            Task { await run() }
                        } label: {
                            if busy { ProgressView() } else { Image(systemName: "sparkle.magnifyingglass") }
                        }
                        .disabled(busy || query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                } footer: {
                    if app.isLocal {
                        Text("この iPhone 内のファイル名・種類・日付から検索します（AIモデルは使いません）。")
                    } else {
                        Text("検索はPC側のAI（Lemonade / Ollama など）が実行します。")
                    }
                }

                if let error {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }

                if let result {
                    Section(result.interpretation) {
                        if result.results.isEmpty {
                            Text("該当するファイルはありませんでした").foregroundStyle(.secondary)
                        } else {
                            ForEach(result.results) { entry in
                                Button {
                                    openFile(entry)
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
                        }
                    }
                    Section {
                        Text("\(result.count)件").font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("AI検索")
            .sheet(item: $preview) { item in
                FilePreview(url: item.url)
                    .ignoresSafeArea()
            }
        }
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

    private func run() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            result = try await app.search(text)
        } catch let err {
            self.error = err.localizedDescription
        }
    }
}
