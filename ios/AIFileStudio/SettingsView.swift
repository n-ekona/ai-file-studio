import SwiftUI
import UIKit
import UniformTypeIdentifiers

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

                Section {
                    Button("この iPhone だけで使う") {
                        app.useLocal()
                    }
                } header: {
                    Text("PCを使わない")
                } footer: {
                    Text("iPhone の中のファイルや、NAS・ネットワーク上のファイルを閲覧・検索・整理します。")
                }
            }
            .navigationTitle("AI File Studio")
        }
    }
}

struct SettingsView: View {
    @EnvironmentObject private var app: AppModel
    @State private var showFolderPicker = false

    var body: some View {
        NavigationStack {
            Form {
                if app.isLocal {
                    localSection
                } else {
                    remoteSection
                }
            }
            .navigationTitle("設定")
            .sheet(isPresented: $showFolderPicker) {
                LocalFolderPicker { url in
                    app.addLocalFolder(url)
                }
            }
        }
    }

    @ViewBuilder
    private var localSection: some View {
        Section {
            ForEach(app.localFolders) { folder in
                HStack {
                    Label(folder.name, systemImage: folder.isDocuments ? "iphone" : "folder")
                    Spacer()
                    if !folder.isDocuments {
                        Button("削除", role: .destructive) {
                            app.removeLocalFolder(path: folder.path)
                        }
                        .buttonStyle(.borderless)
                    }
                }
            }
            Button {
                showFolderPicker = true
            } label: {
                Label("フォルダを追加", systemImage: "folder.badge.plus")
            }
        } header: {
            Text("この iPhone だけで使う")
        } footer: {
            Text("「この iPhone 内」は「ファイル」アプリの「このiPhone内 → AI File Studio」に表示されます。「フォルダを追加」では、iCloud Drive や、事前に「ファイル」アプリの「共有」→「サーバに接続」で追加した NAS（SMB）などのネットワーク上のフォルダも選べます。")
        }

        if let error = app.errorMessage {
            Section { Text(error).foregroundStyle(.red).font(.footnote) }
        }

        Section {
            Button("PCに接続する") {
                app.switchToRemote()
            }
        } footer: {
            Text("PC版 AI File Studio のLAN APIに接続して使うこともできます。")
        }
    }

    @ViewBuilder
    private var remoteSection: some View {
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

        Section {
            Button("この iPhone だけで使う") {
                app.useLocal()
            }
        } footer: {
            Text("iPhone の中やネットワーク上のファイルを使うモードに切り替えます。")
        }
    }
}

struct LocalFolderPicker: UIViewControllerRepresentable {
    let onPick: (URL) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [UTType.folder], asCopy: false)
        picker.allowsMultipleSelection = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: UIDocumentPickerViewController, context: Context) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        private let parent: LocalFolderPicker

        init(_ parent: LocalFolderPicker) {
            self.parent = parent
        }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            if let url = urls.first {
                parent.onPick(url)
            }
            parent.dismiss()
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            parent.dismiss()
        }
    }
}
