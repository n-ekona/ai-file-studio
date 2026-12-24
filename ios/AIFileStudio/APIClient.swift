import Foundation

enum APIError: LocalizedError {
    case invalidURL
    case notConnected
    case unauthorized
    case server(String)
    case transport(String)

    var errorDescription: String? {
        switch self {
        case .invalidURL:
            return "サーバーURLが不正です"
        case .notConnected:
            return "PCに接続していません。設定から接続してください。"
        case .unauthorized:
            return "認証に失敗しました。トークンを確認してください。"
        case .server(let message):
            return message
        case .transport(let message):
            return "PCに接続できません: \(message)"
        }
    }
}

struct APIClient {
    let baseURL: URL
    let token: String

    private func makeURL(_ path: String, query: [URLQueryItem]) throws -> URL {
        let base = baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard var components = URLComponents(string: base + path) else { throw APIError.invalidURL }
        if !query.isEmpty { components.queryItems = query }
        guard let url = components.url else { throw APIError.invalidURL }
        return url
    }

    private func perform(_ request: URLRequest, timeout: TimeInterval) async throws -> Data {
        var request = request
        request.timeoutInterval = timeout
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw APIError.server("応答を解釈できませんでした")
            }
            if http.statusCode == 401 { throw APIError.unauthorized }
            if !(200..<300).contains(http.statusCode) {
                if let body = try? JSONDecoder().decode(ErrorBody.self, from: data) {
                    throw APIError.server(body.error)
                }
                throw APIError.server("HTTP \(http.statusCode)")
            }
            return data
        } catch let error as APIError {
            throw error
        } catch {
            throw APIError.transport(error.localizedDescription)
        }
    }

    func get<T: Decodable>(_ path: String, query: [URLQueryItem] = [], timeout: TimeInterval = 30) async throws -> T {
        var request = URLRequest(url: try makeURL(path, query: query))
        request.httpMethod = "GET"
        let data = try await perform(request, timeout: timeout)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func post<T: Decodable, B: Encodable>(_ path: String, body: B, timeout: TimeInterval = 60) async throws -> T {
        var request = URLRequest(url: try makeURL(path, query: []))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let data = try await perform(request, timeout: timeout)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func thumbURL(path: String, px: Int = 200) -> URL? {
        try? makeURL("/api/thumb", query: [
            URLQueryItem(name: "path", value: path),
            URLQueryItem(name: "px", value: String(px)),
        ])
    }

    /// Download the real file from the PC so Quick Look can open it.
    func downloadFile(path: String, to destination: URL) async throws {
        let url = try makeURL("/api/file", query: [URLQueryItem(name: "path", value: path)])
        var request = URLRequest(url: url)
        request.timeoutInterval = 300
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        do {
            let (tempURL, response) = try await URLSession.shared.download(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw APIError.server("応答を解釈できませんでした")
            }
            if http.statusCode == 401 { throw APIError.unauthorized }
            if !(200..<300).contains(http.statusCode) {
                if let data = try? Data(contentsOf: tempURL),
                   let body = try? JSONDecoder().decode(ErrorBody.self, from: data) {
                    throw APIError.server(body.error)
                }
                throw APIError.server("HTTP \(http.statusCode)")
            }
            let fm = FileManager.default
            try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            if fm.fileExists(atPath: destination.path) {
                try fm.removeItem(at: destination)
            }
            try fm.copyItem(at: tempURL, to: destination)
            try? fm.removeItem(at: tempURL)
        } catch let error as APIError {
            throw error
        } catch {
            throw APIError.transport(error.localizedDescription)
        }
    }

    func thumbData(path: String, px: Int = 200) async -> Data? {
        guard let url = thumbURL(path: path, px: px) else { return nil }
        var request = URLRequest(url: url)
        request.timeoutInterval = 30
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return data
    }
}
