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
