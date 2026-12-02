import BatonCore
import CryptoKit
import Foundation
import Security

struct Failure: LocalizedError {
  let errorDescription: String?
  init(_ message: String) { errorDescription = message }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}

struct Service {
  static let version = 2
  let state: URL
  private let session: URLSession

  init() throws {
    guard let path = Bundle.main.object(forInfoDictionaryKey: "BatonStateDirectory") as? String,
      path.hasPrefix("/")
    else { throw Failure("请从已配置的 Baton.app 启动") }
    self.init(state: URL(fileURLWithPath: path))
  }

  init(state: URL, config: URLSessionConfiguration = .ephemeral) {
    self.state = state.resolvingSymlinksInPath()
    config.httpShouldSetCookies = false
    config.connectionProxyDictionary = [:]
    session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
  }

  func recorded() throws -> Instance? {
    do {
      let record = try JSONDecoder().decode(
        Instance.self, from: Data(contentsOf: state.appendingPathComponent("service.json")))
      guard record.url.scheme == "http", record.url.host == "127.0.0.1",
        record.url.user == nil, record.url.password == nil, record.pid > 0
      else {
        throw Failure("服务发现文件无效")
      }
      return record
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
  }

  func health() async throws -> Instance? {
    guard let record = try recorded(), kill(record.pid, 0) == 0 || errno != ESRCH else {
      return nil
    }
    let request = URLRequest(url: record.url.appendingPathComponent("health"), timeoutInterval: 2)
    let (data, response) = try await session.data(for: request)
    struct Health: Decodable {
      let pid: Int32
      let protocolVersion: Int
    }
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failure("健康检查失败") }
    let health = try JSONDecoder().decode(Health.self, from: data)
    guard record.pid == health.pid else { throw Failure("发现文件与服务 PID 不一致") }
    if health.protocolVersion != record.protocolVersion {
      throw Failure("发现文件与服务协议版本不一致，请检查 Baton 安装")
    }
    return record
  }

  private func token() throws -> String {
    struct Account: Decodable {
      let id: String
      let role: String
      let identity: String?
      let channelClass: String?
    }
    let accounts = try JSONDecoder().decode(
      [Account].self, from: Data(contentsOf: state.appendingPathComponent("auth.json")))
    guard
      let account = accounts.first(where: {
        $0.role == "owner" && ($0.identity ?? "user") == "user"
          && ($0.channelClass ?? "local") == "local"
      }), !account.id.contains("/"), !account.id.isEmpty
    else { throw Failure("缺少本机用户凭据") }
    let digest = SHA256.hash(data: Data(state.path.utf8)).prefix(6).map {
      String(format: "%02x", $0)
    }.joined()
    let query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword, kSecAttrService: "baton.local." + digest,
      kSecAttrAccount: account.id, kSecReturnData: true,
    ]
    var item: CFTypeRef?
    let result = SecItemCopyMatching(query as CFDictionary, &item)
    if result == errSecSuccess, let data = item as? Data,
      let value = String(data: data, encoding: .utf8)
    {
      return value
    }
    guard result == errSecItemNotFound else { throw Failure("读取 Baton 钥匙串凭据失败") }
    return try String(
      contentsOf: state.appendingPathComponent("tokens").appendingPathComponent(
        account.id + ".token"), encoding: .utf8
    )
    .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  func request(_ instance: Instance, _ path: String, body: [String: Bool]? = nil) throws
    -> URLRequest
  {
    guard instance.protocolVersion == Self.version || path == "stop" else {
      throw Failure("协议版本不一致")
    }
    guard try recorded() == instance else { throw Failure("服务实例已变化，请刷新") }
    var request = URLRequest(url: instance.url.appendingPathComponent(path), timeoutInterval: 5)
    request.setValue("Bearer " + (try token()), forHTTPHeaderField: "Authorization")
    if let body {
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(body)
    }
    return request
  }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw Failure("服务响应无效") }
    return (data, http)
  }

  func events(
    _ instance: Instance, after cursor: String?,
    consume: @escaping @MainActor (String?) async throws -> Void
  ) async throws {
    guard try await health() == instance else { throw Failure("订阅前服务实例已变化") }
    var req = try request(instance, "events")
    req.url = req.url?.appending(queryItems: [URLQueryItem(name: "scope", value: "service")])
    req.timeoutInterval = 90
    req.setValue(cursor, forHTTPHeaderField: "Last-Event-ID")
    let (bytes, response) = try await session.bytes(for: req)
    let code = (response as? HTTPURLResponse)?.statusCode
    if code == 410 {
      try await consume(nil)
      return
    }
    guard code == 200 else { throw Failure("无法订阅服务状态") }
    try await consume(cursor)  // Close the snapshot-to-subscription gap after every reconnect.
    var id: String?
    struct Event: Decodable { let kind: String }
    // The Baton stream sends one JSON data line per event.
    for try await line in bytes.lines {
      try Task.checkCancellation()
      if line.hasPrefix("id:") {
        id = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
      }
      if line.hasPrefix("data:"),
        try JSONDecoder().decode(Event.self, from: Data(line.dropFirst(5).utf8)).kind
          == "service.status"
      {
        try await consume(id)
      }
    }
  }

  func stoppedCleanly(_ instance: Instance) -> Bool {
    do {
      let removed = try recorded() == nil
      return stopCompleted(
        processExited: kill(instance.pid, 0) == -1 && errno == ESRCH,
        discoveryRemoved: removed)
    } catch { return false }
  }
}
