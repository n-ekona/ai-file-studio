import SwiftUI

struct AISearchView: View {
    @EnvironmentObject private var app: AppModel
    @State private var query = ""
    @State private var result: SearchResponse?
    @State private var busy = false
    @State private var error: String?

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
                    Text("検索はPC側のAI（Lemonade / Ollama など）が実行します。")
                }

                if let error {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }

                if let result {
                    Section(result.interpretation) {
                        if result.results.isEmpty {
                            Text("該当するファイルはありませんでした").foregroundStyle(.secondary)
                        } else {
                            ForEach(result.results) { EntryRow(entry: $0) }
                        }
                    }
                    Section {
                        Text("\(result.count)件").font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("AI検索")
        }
    }

    private func run() async {
        guard let client = app.client else { return }
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        busy = true
        error = nil
        defer { busy = false }
        struct Body: Encodable { let query: String }
        do {
            let response: SearchResponse = try await client.post(
                "/api/ai/search",
                body: Body(query: text),
                timeout: 180
            )
            result = response
        } catch let err {
            self.error = err.localizedDescription
        }
    }
}
