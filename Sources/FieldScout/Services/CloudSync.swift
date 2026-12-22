import Foundation
import Security
import Combine

// Deliberately independent of TeamAnalytics' per-match details and the sheet archive.
struct PublishedTeam: Encodable {
    let teamNumber, matches: Int
    let projectedEPA, averageOffense, averageAuto, averageTeleop: Double
    let averageEndgame, averageDefense, breakdownRate: Double

    init(_ team: TeamAnalytics) {
        teamNumber = team.teamNumber
        matches = team.matches
        projectedEPA = team.projectedEPA
        averageOffense = team.averageOffense
        averageAuto = team.averageAuto
        averageTeleop = team.averageTeleop
        averageEndgame = team.averageEndgame
        averageDefense = team.averageDefense
        breakdownRate = team.breakdownRate
    }
}

struct CloudKey: Decodable, Identifiable {
    let id, name, createdAt: String
    let lastUsedAt: String?
}

struct CloudConnection: Codable {
    let origin, event: String
    let owner: Int
    let sheetID: UUID
    var revision: Int
    var auto = false
    var last, sent: Date?
}

private struct CloudError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @Sendable @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

enum CloudCredential {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "org.mecorobotics.fieldscout.publisher",
         kSecAttrAccount as String: "current"]
    }

    static func load() throws -> Data? {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query.merging([kSecReturnData as String: true]) { _, v in v } as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw CloudError("Unable to unlock Keychain.") }
        return result as? Data
    }

    static func save(_ data: Data?) throws {
        let status: OSStatus
        if let data {
            let attributes = [kSecValueData as String: data]
            let update = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
            status = update == errSecItemNotFound
                ? SecItemAdd(query.merging(attributes) { _, v in v } as CFDictionary, nil) : update
        } else {
            status = SecItemDelete(query as CFDictionary)
            if status == errSecItemNotFound { return }
        }
        guard status == errSecSuccess else { throw CloudError("Could not save integration settings in Keychain.") }
    }
}

@MainActor
final class CloudSync: ObservableObject {
    private struct Account: Codable {
        var connection: CloudConnection
        let secret: String
    }
    private struct Events: Decodable {
        struct Event: Decodable { let event: String; let revision: Int }
        let owner: Int
        let events: [Event]
    }
    private struct Snapshot: Encodable { let revision: Int; let teams: [PublishedTeam] }
    private struct Receipt: Decodable { let revision: Int }
    private struct KeyList: Decodable { let keys: [CloudKey] }
    private struct NewKey: Decodable { let key: String }

    @Published private var account: Account?
    @Published private(set) var keys: [CloudKey] = []
    @Published private(set) var busy = false
    @Published private(set) var message = ""
    @Published private(set) var pending = false
    @Published private(set) var bound = false
    var connection: CloudConnection? { account?.connection }
    private var sheet: SheetDocument?
    private var timer: Task<Void, Never>?
    @Published private(set) var blocked = false
    private let load: () throws -> Data?
    private let save: (Data?) throws -> Void
    private let transport: (URLRequest) async throws -> (Data, URLResponse)

    init(load: @escaping () throws -> Data? = CloudCredential.load,
         save: @escaping (Data?) throws -> Void = CloudCredential.save,
         transport: @escaping (URLRequest) async throws -> (Data, URLResponse) = {
             try await URLSession.shared.data(for: $0, delegate: NoRedirect())
         }) {
        self.load = load
        self.save = save
        self.transport = transport
    }

    func start(_ document: SheetDocument) {
        do {
            if let data = try load() { account = try JSONDecoder().decode(Account.self, from: data) }
            saved(document)
        } catch { message = error.localizedDescription }
    }

    func saved(_ document: SheetDocument) {
        sheet = document
        schedule(keepDeadline: true)
    }

    private func schedule(keepDeadline: Bool = false) {
        bound = connection != nil && sheet?.sheetID == connection?.sheetID
        pending = bound && sheet?.updatedAt != connection?.sent
        if keepDeadline, pending, timer != nil { return }
        timer?.cancel()
        timer = nil
        guard pending, connection?.auto == true, !busy, !blocked else { return }
        let delay = message.isEmpty ? 2 : 30
        timer = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            await self?.sync()
        }
    }

    private func store(_ next: Account?) throws {
        try save(try next.map { try JSONEncoder().encode($0) })
        account = next
    }

    private func perform(_ operation: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        message = ""
        do { try await operation() } catch { message = error.localizedDescription }
        busy = false
        schedule()
    }

    private func request<T: Decodable>(_ account: Account, _ route: String,
                                       _ method: String = "GET", _ body: Data? = nil) async throws -> T {
        let base = account.connection.origin + "/v1/events"
        guard let url = URL(string: base + route) else { throw CloudError("Check server address.") }
        var request = URLRequest(url: url, timeoutInterval: 12)
        request.httpMethod = method
        request.httpBody = body
        request.setValue("Bearer " + account.secret, forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await transport(request)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        switch code {
        case 200: return try JSONDecoder().decode(T.self, from: data)
        case 401: throw CloudError("Check the publisher credential.")
        case 409:
            blocked = true
            throw CloudError("Event changed elsewhere. Reconnect before replacing it.")
        default: throw CloudError("Server returned HTTP \(code). Check settings and data.")
        }
    }

    func connect(origin: String, event: String, secret: String) async {
        // Reuse the stored credential only for the exact server that issued it.
        let secret = secret.isEmpty && origin == connection?.origin ? account?.secret ?? "" : secret
        await perform {
            guard origin.wholeMatch(of: /https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?/) != nil,
                  event.wholeMatch(of: /[a-z0-9_-]{1,48}/) != nil,
                  secret.wholeMatch(of: /fs_publish_[a-f0-9]{64}/) != nil,
                  let id = sheet?.sheetID else {
                throw CloudError("Use an HTTPS origin, event code and publisher credential for a saved sheet.")
            }
            let provisional = CloudConnection(origin: origin, event: event, owner: 0, sheetID: id, revision: 0)
            let catalog: Events = try await request(Account(connection: provisional, secret: secret), "")
            let revision = catalog.events.first { $0.event == event }?.revision ?? 0
            let config = CloudConnection(origin: origin, event: event, owner: catalog.owner, sheetID: id, revision: revision)
            try store(Account(connection: config, secret: secret))
            keys = []
            blocked = false
        }
        if message.isEmpty { await refresh() }
    }

    func disconnect() async {
        await perform {
            try store(nil)
            blocked = false
            keys = []
        }
    }

    func automatic(_ enabled: Bool) async {
        await perform {
            guard var next = account, bound else { return }
            next.connection.auto = enabled
            try store(next)
        }
    }

    func sync() async {
        await perform {
            guard var next = account, let sheet, bound else { return }
            let snapshot = Snapshot(revision: next.connection.revision,
                                    teams: AnalyticsEngine.analyze(document: sheet).map(PublishedTeam.init))
            let receipt: Receipt = try await request(next, "/\(next.connection.event)/snapshot", "PUT",
                                                     JSONEncoder().encode(snapshot))
            next.connection.revision = receipt.revision
            next.connection.sent = sheet.updatedAt
            next.connection.last = .now
            try store(next)
        }
    }

    func refresh() async {
        await perform {
            guard let account else { return }
            let result: KeyList = try await request(account, "/\(account.connection.event)/keys")
            keys = result.keys
        }
    }

    func changeKey(name: String = "", id: String? = nil, revoke: Bool = false) async -> String {
        var key = ""
        await perform {
            guard let account else { return }
            let path = "/\(account.connection.event)/keys" + (id.map { "/" + $0 } ?? "")
            if revoke {
                let _: [String:String] = try await request(account, path, "DELETE")
            } else {
                let result: NewKey = try await request(account, path, "POST", JSONEncoder().encode(["name":name]))
                key = result.key
            }
        }
        if message.isEmpty { await refresh() }
        return key
    }
}
