import Foundation

@MainActor
final class AppModel: ObservableObject {
    enum ConnectionState: Equatable {
        case idle
        case checking
        case connected
        case failed
    }

    enum Mode: String {
        case local
        case remote
    }

    @Published var mode: Mode
    @Published var serverURL: String
    @Published var token: String
    @Published var status: ConnectionState = .idle
    @Published var roots: [String] = []
    @Published var workspaces: [Workspace] = []
    @Published var localFolders: [LocalRoot] = []
    @Published var errorMessage: String?

    private let local = LocalStore()

    init() {
        let savedMode = UserDefaults.standard.string(forKey: "mode").flatMap(Mode.init(rawValue:)) ?? .local
        mode = savedMode
        serverURL = UserDefaults.standard.string(forKey: "serverURL") ?? "http://192.168.1.10:47831"
        token = UserDefaults.standard.string(forKey: "token") ?? ""
        if savedMode == .local {
            localFolders = local.roots
            roots = local.rootPaths()
            status = .connected
        }
    }

    var isLocal: Bool { mode == .local }

    private var client: APIClient? {
        let trimmedURL = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmedURL), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https", url.host != nil else { return nil }
        let trimmedToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedToken.isEmpty else { return nil }
        return APIClient(baseURL: url, token: trimmedToken)
    }

    // MARK: - Mode

    func useLocal() {
        mode = .local
        UserDefaults.standard.set(Mode.local.rawValue, forKey: "mode")
        localFolders = local.roots
        roots = local.rootPaths()
        workspaces = []
        status = .connected
        errorMessage = nil
    }

    func switchToRemote() {
        mode = .remote
        UserDefaults.standard.set(Mode.remote.rawValue, forKey: "mode")
        status = .idle
        roots = []
        workspaces = []
        errorMessage = nil
    }

    func connect() async {
        guard let client else {
            status = .failed
            errorMessage = "サーバーURL（http://…）とトークンを入力してください。"
            return
        }
        status = .checking
        errorMessage = nil
        do {
            let health: Health = try await client.get("/api/health")
            guard health.ok else { throw APIError.server("PC側のAPIが応答しませんでした") }
            let response: RootsResponse = try await client.get("/api/roots")
            roots = response.roots
            workspaces = response.workspaces
            UserDefaults.standard.set(serverURL, forKey: "serverURL")
            UserDefaults.standard.set(token, forKey: "token")
            status = .connected
        } catch let error as APIError {
            status = .failed
            errorMessage = error.localizedDescription
        } catch {
            status = .failed
            errorMessage = error.localizedDescription
        }
    }

    func disconnect() {
        if mode == .local { return }
        status = .idle
        errorMessage = nil
    }

    // MARK: - Local folders

    func addLocalFolder(_ url: URL) {
        if local.addFolder(url) {
            errorMessage = nil
        } else {
            errorMessage = "フォルダを追加できませんでした。"
        }
        localFolders = local.roots
        roots = local.rootPaths()
    }

    func removeLocalFolder(path: String) {
        local.removeFolder(path: path)
        localFolders = local.roots
        roots = local.rootPaths()
    }

    func rootLabel(_ path: String) -> String {
        if mode == .local { return local.rootName(path) }
        return path
    }

    /// Local URL for previewing a file (works for network and cloud folders too).
    func localURL(for path: String) -> URL {
        local.url(forPath: path)
    }

    // MARK: - Remote file preview

    private var remoteCacheDir: URL {
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        return base.appendingPathComponent("RemotePreview", isDirectory: true)
    }

    /// Stable short name for the cache folder (Swift's hashValue changes per launch).
    private func remoteKey(_ path: String) -> String {
        var hash: UInt64 = 1469598103934665603
        for byte in path.utf8 {
            hash ^= UInt64(byte)
            hash = hash &* 1099511628211
        }
        return String(hash, radix: 16)
    }

    private func remoteCacheURL(for path: String) -> URL {
        let parts = path.split(whereSeparator: { $0 == "\\" || $0 == "/" })
        let name = parts.last.map(String.init) ?? "file"
        return remoteCacheDir.appendingPathComponent(remoteKey(path), isDirectory: true).appendingPathComponent(name)
    }

    /// A local URL Quick Look can open. In PC mode the file is downloaded first.
    /// `force` always fetches the latest copy (used when the user taps a file).
    func prepareFile(path: String, force: Bool = false) async throws -> URL {
        if mode == .local {
            return local.url(forPath: path)
        }
        let destination = remoteCacheURL(for: path)
        if !force, FileManager.default.fileExists(atPath: destination.path) {
            return destination
        }
        try await requireClient().downloadFile(path: path, to: destination)
        return destination
    }

    // MARK: - Backend

    private func requireClient() throws -> APIClient {
        guard let client else { throw APIError.notConnected }
        return client
    }

    func list(_ path: String) async throws -> Listing {
        if mode == .local {
            return try local.list(path: path)
        }
        return try await requireClient().get("/api/list", query: [
            URLQueryItem(name: "path", value: path),
            URLQueryItem(name: "limit", value: "400"),
        ])
    }

    func thumbData(path: String, px: Int = 160) async -> Data? {
        if mode == .local {
            return await local.thumbData(path: path, px: px)
        }
        // Windows does not always have a PDF thumbnail provider, so draw the
        // first page on the iPhone from the downloaded file instead.
        if path.lowercased().hasSuffix(".pdf"),
           let url = try? await prepareFile(path: path),
           let data = await LocalStore.thumbnailData(for: url, px: px) {
            return data
        }
        return await client?.thumbData(path: path, px: px)
    }

    func search(_ query: String) async throws -> SearchResponse {
        if mode == .local {
            return try local.search(query: query)
        }
        struct Body: Encodable { let query: String }
        return try await requireClient().post("/api/ai/search", body: Body(query: query), timeout: 180)
    }

    func propose(root: String, instruction: String) async throws -> ProposalResponse {
        if mode == .local {
            return try local.propose(root: root, instruction: instruction)
        }
        struct Body: Encodable {
            let root: String
            let instruction: String
        }
        return try await requireClient().post("/api/ai/propose", body: Body(root: root, instruction: instruction), timeout: 900)
    }

    func execute(root: String, operations: [Operation]) async throws -> ExecuteResponse {
        if mode == .local {
            return try local.execute(root: root, operations: operations)
        }
        struct Body: Encodable {
            let root: String
            let operations: [Operation]
        }
        return try await requireClient().post("/api/ops/execute", body: Body(root: root, operations: operations), timeout: 300)
    }
}
