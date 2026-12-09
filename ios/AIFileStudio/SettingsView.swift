import SwiftUI

struct SetupView: View {
    @EnvironmentObject private var app: AppModel

    var body: some View {
        NavigationStack {
            Form {
                Section("PCのAI File Studio") {
                    TextField("http://192.168.1.10:47831", text: $app.serverURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("トークン", text: $app.token)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }

                Section {
                    Button {
                        Task { await app.connect() }
                    } label: {
                        HStack {
                            if app.status == .checking { ProgressView().padding(.trailing, 4) }
                            Text(app.status == .checking ? "接続しています…" : "接続する")
                        }
                    }
                    .disabled(app.status == .checking || app.token.isEmpty)
                } footer: {
                    Text("PC側の 設定 →「iOSアプリ」でLAN APIを有効にし、表示されたURLとトークンを入力してください。iPhoneとPCは同じWi-Fiに接続します。")
                }

                if let message = app.errorMessage {
                    Section { Text(message).foregroundStyle(.red).font(.footnote) }
                }
            }
            .navigationTitle("AI File Studio")
        }
    }
}

struct SettingsView: View {
    @EnvironmentObject private var app: AppModel

    var body: some View {
        NavigationStack {
            Form {
                Section("接続先") {
                    TextField("サーバーURL", text: $app.serverURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("トークン", text: $app.token)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("再接続") {
                        Task { await app.connect() }
                    }
                    if let error = app.errorMessage {
                        Text(error).foregroundStyle(.red).font(.footnote)
                    }
                }

                Section {
                    Button("切断", role: .destructive) {
                        app.disconnect()
                    }
                } footer: {
                    Text("切断してもPC側の設定は変わりません。ファイルへの操作は、PC側で許可されたフォルダの中だけです。")
                }
            }
            .navigationTitle("設定")
        }
    }
}
