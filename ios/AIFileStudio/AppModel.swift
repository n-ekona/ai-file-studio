import Foundation

@MainActor
final class AppModel: ObservableObject {
    enum ConnectionState: Equatable {
        case idle
        case checking
        case connected
        case failed
    }

    @Published var serverURL: String
    @Published var token: String
    @Published var status: ConnectionState = .idle
    @Published var roots: [String] = []
    @Published var workspaces: [Workspace] = []
    @Published var errorMessage: String?

    init() {
        serverURL = UserDefaults.standard.string(forKey: "serverURL") ?? "http://192.168.1.10:47831"
        token = UserDefaults.standard.string(forKey: "token") ?? ""
    }

    var client: APIClient? {
        let trimmedURL = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmedURL), let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https", url.host != nil else { return nil }
        let trimmedToken = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedToken.isEmpty else { return nil }
        return APIClient(baseURL: url, token: trimmedToken)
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
        status = .idle
        errorMessage = nil
    }
}
