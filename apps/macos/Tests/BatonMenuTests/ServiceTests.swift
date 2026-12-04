import AppKit
import Foundation
import Testing

@testable import BatonCore
@testable import BatonMenu

private final class HealthFixture: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    #expect(request.url?.path == "/health")
    #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
    let response = HTTPURLResponse(
      url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    let body = ["pid": Int(getpid()), "protocolVersion": Service.version + 1]
    client?.urlProtocol(self, didLoad: try! JSONEncoder().encode(body))
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

@Test func incompatibleServiceReceivesOnlyUnauthenticatedHealthProbe() async throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
  defer { try? FileManager.default.removeItem(at: directory) }
  let config = URLSessionConfiguration.ephemeral
  config.protocolClasses = [HealthFixture.self]
  let client = Service(state: directory, config: config)
  let discovery = directory.appendingPathComponent("service.json")
  let instance = Instance(
    url: URL(string: "http://127.0.0.1:4870")!, pid: getpid(),
    startedAt: 100, protocolVersion: Service.version + 1)
  try JSONEncoder().encode(instance).write(to: discovery)
  let probed = try await client.health()
  #expect(probed == instance)
  for path in ["menubar/status", "events", "exchange"] {
    #expect(throws: Failure.self) { try client.request(instance, path) }
  }
  // Neither a disappearing discovery record nor an HTTP disconnect proves process exit.
  try FileManager.default.removeItem(at: discovery)
  #expect(!client.stoppedCleanly(instance))
  #expect(try await client.health() == nil)
}

private final class ReceiptFixture: URLProtocol {
  static var lastPath: String?
  static var lastMethod: String?
  static var lastAuth: String?
  static var lastBody: Data?

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    Self.lastPath = request.url?.path
    Self.lastMethod = request.httpMethod
    Self.lastAuth = request.value(forHTTPHeaderField: "Authorization")
    if let body = request.httpBody {
      Self.lastBody = body
    } else if let stream = request.httpBodyStream {
      stream.open()
      var data = Data()
      var buffer = [UInt8](repeating: 0, count: 1024)
      while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count > 0 { data.append(buffer, count: count) } else { break }
      }
      stream.close()
      Self.lastBody = data
    }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data("{\"state\":\"sent\"}".utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

@Test func serviceReportsDesktopNotificationReceipt() async throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
  defer { try? FileManager.default.removeItem(at: directory) }
  let tokensDir = directory.appendingPathComponent("tokens")
  try FileManager.default.createDirectory(at: tokensDir, withIntermediateDirectories: false)
  try Data(
    "[{\"id\":\"user.local\",\"role\":\"owner\",\"identity\":\"user\",\"channelClass\":\"local\"}]"
      .utf8
  ).write(to: directory.appendingPathComponent("auth.json"))
  try Data("test-local-token\n".utf8).write(
    to: tokensDir.appendingPathComponent("user.local.token"))

  let instance = Instance(
    url: URL(string: "http://127.0.0.1:4870")!, pid: getpid(),
    startedAt: 100, protocolVersion: Service.version)
  try JSONEncoder().encode(instance).write(to: directory.appendingPathComponent("service.json"))

  let config = URLSessionConfiguration.ephemeral
  config.protocolClasses = [ReceiptFixture.self]
  let client = Service(state: directory, config: config)
  try await client.reportReceipt(
    instance, noticeId: "notice-42", receipt: NoticeReceipt(channel: "desktop", status: "sent"))

  #expect(ReceiptFixture.lastPath == "/notices/notice-42/receipt")
  #expect(ReceiptFixture.lastMethod == "POST")
  #expect(ReceiptFixture.lastAuth == "Bearer test-local-token")
  let decoded = try JSONDecoder().decode(NoticeReceipt.self, from: ReceiptFixture.lastBody ?? Data())
  #expect(decoded == NoticeReceipt(channel: "desktop", status: "sent"))
}

@Test func menuBarIconRendersTemplateImagesForAllStates() {
  let cases: [(Bool, Status)] = [
    (false, .stopped),
    (true, .stopped),
    (true, Status(running: true, needsYou: 0, activeRuns: 1, draining: false)),
    (true, Status(running: true, needsYou: 2, activeRuns: 1, draining: false)),
  ]
  for (available, status) in cases {
    let img = menuBarIcon(available: available, status: status)
    #expect(img.isTemplate)
    #expect(img.size == NSSize(width: 18, height: 18))
    #expect(img.tiffRepresentation != nil)
  }
}
