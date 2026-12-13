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
    else { throw Failure(tr("请从已配置的 Baton.app 启动", "Launch from a configured Baton.app")) }
    self.init(state: URL(fileURLWithPath: path))
  }

  init(state: URL, config: URLSessionConfiguration = .ephemeral) {
    self.state = state.resolvingSymlinksInPath()
    config.httpShouldSetCookies = false
    config.connectionProxyDictionary = [:]
    config.urlCache = nil
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
  }

  func recorded() throws -> Instance? {
    do {
      let record = try JSONDecoder().decode(
        Instance.self, from: Data(contentsOf: state.appendingPathComponent("service.json")))
      guard record.url.scheme == "http", record.url.host == "127.0.0.1",
        record.url.user == nil, record.url.password == nil, record.pid > 0
      else {
        throw Failure(tr("服务发现文件无效", "Invalid service discovery file"))
      }
      return record
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return nil }
  }

  func health(requireQuickInput: Bool = false) async throws -> Instance? {
    guard let record = try recorded(), kill(record.pid, 0) == 0 || errno != ESRCH else {
      return nil
    }
    if requireQuickInput {
      guard let port = record.url.port, (1...65535).contains(port),
        record.url.absoluteString == "http://127.0.0.1:\(port)"
      else { throw QuickServiceError.unavailable }
    }
    let request = URLRequest(url: record.url.appendingPathComponent("health"), timeoutInterval: 2)
    let (data, response) = try await session.data(for: request)
    struct Health: Decodable {
      let pid: Int32
      let protocolVersion: Int
    }
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw Failure(tr("健康检查失败", "Health check failed"))
    }
    let health = try JSONDecoder().decode(Health.self, from: data)
    guard record.pid == health.pid else {
      throw Failure(tr("发现文件与服务 PID 不一致", "Discovery file PID does not match service"))
    }
    if health.protocolVersion != record.protocolVersion {
      throw Failure(
        tr(
          "发现文件与服务协议版本不一致，请检查 Baton 安装",
          "Discovery file protocol version mismatches service; check Baton installation"))
    }
    if requireQuickInput {
      struct Capabilities: Decodable {
        let ok: Bool
        let lifecycle: String
        let draftPrefillVersion: Int
        let draftIntents: [String]
      }
      guard health.protocolVersion == Self.version,
        let capabilities = try? JSONDecoder().decode(Capabilities.self, from: data),
        capabilities.ok, capabilities.lifecycle == "running",
        capabilities.draftPrefillVersion == Self.prefillVersion,
        capabilities.draftIntents.contains("complete")
      else { throw QuickServiceError.unavailable }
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
    else { throw Failure(tr("缺少本机用户凭据", "Missing local user credential")) }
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
    guard result == errSecItemNotFound else {
      throw Failure(tr("读取 Baton 钥匙串凭据失败", "Failed to read Baton Keychain credential"))
    }
    return try String(
      contentsOf: state.appendingPathComponent("tokens").appendingPathComponent(
        account.id + ".token"), encoding: .utf8
    )
    .trimmingCharacters(in: .whitespacesAndNewlines)
  }

  func request(_ instance: Instance, _ path: String) throws -> URLRequest {
    guard instance.protocolVersion == Self.version || path == "stop" else {
      throw Failure(tr("协议版本不一致", "Protocol version mismatch"))
    }
    guard try recorded() == instance else {
      throw Failure(tr("服务实例已变化，请刷新", "Service instance changed; please refresh"))
    }
    var request = URLRequest(url: instance.url.appendingPathComponent(path), timeoutInterval: 5)
    request.setValue("Bearer " + (try token()), forHTTPHeaderField: "Authorization")
    request.setValue(AppLocale.current().rawValue, forHTTPHeaderField: "X-Baton-Locale")
    return request
  }

  func request<T: Encodable>(_ instance: Instance, _ path: String, body: T) throws -> URLRequest {
    var req = try request(instance, path)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try JSONEncoder().encode(body)
    return req
  }

  func exchange(
    _ instance: Instance, target: NotificationClickTarget?, needsYou: Bool, reviewProject: String? = nil
  ) async throws -> URL {
    var payload = exchangeRequestBody(for: target, needsYou: needsYou)
    if payload.isEmpty, let reviewProject { payload["projectId"] = reviewProject }
    let (data, http) = try await send(request(instance, "exchange", body: payload))
    struct Exchange: Decodable { let url: URL }
    guard http.statusCode == 200,
      let url = try? JSONDecoder().decode(Exchange.self, from: data).url,
      url.scheme == "http", url.host == "127.0.0.1", url.port == instance.url.port,
      url.user == nil, url.password == nil, url.path == "/open"
    else { throw Failure(tr("无法打开 Baton", "Unable to open Baton")) }
    return url
  }

  func reportReceipt(_ instance: Instance, noticeId: String, receipt: NoticeReceipt) async throws {
    let encodedId =
      noticeId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? noticeId
    let req = try request(instance, "notices/\(encodedId)/receipt", body: receipt)
    let (_, http) = try await send(req)
    guard (200..<300).contains(http.statusCode) else {
      throw Failure(
        tr(
          "回报通知回执失败（HTTP \(http.statusCode)）",
          "Failed to report notification receipt (HTTP \(http.statusCode))"))
    }
  }

  func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else {
      throw Failure(tr("服务响应无效", "Invalid service response"))
    }
    return (data, http)
  }

  enum StreamEvent: Sendable {
    case reset
    case status(id: String?)
    case noticeDeliver(id: String?, notice: DesktopNotice)
  }

  func events(
    _ instance: Instance, after cursor: String?,
    consume: @escaping @MainActor (StreamEvent) async throws -> Void
  ) async throws {
    guard try await health() == instance else {
      throw Failure(tr("订阅前服务实例已变化", "Service instance changed before subscribing"))
    }
    var req = try request(instance, "events")
    req.url = req.url?.appending(queryItems: [URLQueryItem(name: "scope", value: "service")])
    req.timeoutInterval = 90
    req.setValue(cursor, forHTTPHeaderField: "Last-Event-ID")
    let (bytes, response) = try await session.bytes(for: req)
    let code = (response as? HTTPURLResponse)?.statusCode
    if code == 410 {
      try await consume(.reset)
      return
    }
    guard code == 200 else {
      throw Failure(tr("无法订阅服务状态", "Unable to subscribe to service status"))
    }
    try await consume(.status(id: cursor))  // Close the snapshot-to-subscription gap after every reconnect.
    var id: String?
    struct EventHeader: Decodable { let kind: String }
    // The Baton stream sends one JSON data line per event.
    for try await line in bytes.lines {
      try Task.checkCancellation()
      if line.hasPrefix("id:") {
        id = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
      }
      if line.hasPrefix("data:") {
        defer { id = nil }
        let payload = Data(line.dropFirst(5).utf8)
        let header = try JSONDecoder().decode(EventHeader.self, from: payload)
        if header.kind == "service.status" {
          try await consume(.status(id: id))
        } else if header.kind == "notice.deliver",
          let notice = try? JSONDecoder().decode(DesktopNotice.self, from: payload),
          notice.channel == "desktop"
        {
          try await consume(.noticeDeliver(id: id, notice: notice))
        }
      }
    }
    // The service closes the stream when a credential is revoked. Treat EOF like
    // any other disconnect and reacquire the authorized snapshot without an ETag.
    throw URLError(.networkConnectionLost)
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
