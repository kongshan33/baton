import Foundation
import Testing

@testable import BatonCore
@testable import BatonMenu

private func menuResponse(_ code: Int, _ tag: String) -> HTTPURLResponse {
  HTTPURLResponse(
    url: URL(string: "http://127.0.0.1:4870/menubar/status")!, statusCode: code,
    httpVersion: nil, headerFields: ["ETag": tag])!
}

private func snapshot(_ key: String) -> Data {
  Data(#"""
    {"running":true,"activeRuns":2,"draining":false,"needsYou":1,"awaitingAcceptance":2,
     "today":{"scope":"account","decisions":1,"acceptance":2,"projects":[
       {"projectId":"p","snapshotId":"\#(key)","counts":{"decisions":1,"acceptance":2}}
     ]}}
    """#.utf8)
}

@Test func expiredEventCursorDropsSnapshotEvenWhenTheFirstReloadFails() throws {
  var feed = MenuFeed()
  var status = Status.stopped
  try feed.accept(snapshot("first"), http: menuResponse(200, "a"), requested: nil, status: &status)
  feed.consumed("8")
  try feed.accept(Data(), http: menuResponse(304, "a"), requested: "a", status: &status)
  #expect(status.acceptanceCount(available: true) == 2)
  let old = status
  try feed.accept(snapshot("next"), http: menuResponse(200, "b"), requested: "a", status: &status)
  #expect(status != old)
  #expect(feed.etag == "b")
  feed.invalidate(&status, resetCursor: true)
  #expect(feed.cursor == nil)
  #expect(feed.etag == nil)
  #expect(status.needsYouCount(available: true) == nil)
  #expect(status.projectCount(available: true) == nil)
  #expect(throws: Failure.self) {
    try feed.accept(Data(), http: menuResponse(304, "b"), requested: "b", status: &status)
  }
  #expect(status.acceptanceCount(available: true) == nil)
  try feed.accept(snapshot("fresh"), http: menuResponse(200, "c"), requested: nil, status: &status)
  #expect(feed.etag == "c")
  #expect(feed.cursor == nil)
}

@Test func disconnectAndRevocationDoNotResurrectTheLastViewer() throws {
  for code in [401, 403, 503, 304] {
    var feed = MenuFeed()
    var status = Status.stopped
    try feed.accept(snapshot("p"), http: menuResponse(200, "a"), requested: nil, status: &status)
    feed.consumed("9")
    #expect(throws: Failure.self) {
      try feed.accept(Data(), http: menuResponse(code, "changed"), requested: "a", status: &status)
    }
    #expect(feed.cursor == "9")
    #expect(feed.etag == nil)
    #expect(status.projectCount(available: true) == nil)
    #expect(status.activeRuns == 2)
    try feed.accept(snapshot("q"), http: menuResponse(200, "c"), requested: nil, status: &status)
    feed.invalidate(&status)
    #expect(feed.cursor == "9")
    #expect(feed.etag == nil)
    #expect(status.needsYou == nil)
    #expect(status.awaitingAcceptance == nil)
  }
}

@MainActor
@Test func replayAfterLostReceiptOnlyRetriesTheReceipt() async {
  let receipts = DesktopReceipts()
  var calls = 0
  for id in ["one", "one", "two", "two"] {
    let receipt = await receipts.receipt(for: id) {
      calls += 1
      return NoticeReceipt(channel: "desktop", status: id == "one" ? "sent" : "failed")
    }
    #expect(receipt.status == (id == "one" ? "sent" : "failed"))
  }
  #expect(calls == 2)
}

private final class GapFixture: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    let health = request.url?.path == "/health"
    if !health {
      #expect(request.url?.path == "/events")
      #expect(request.url?.query == "scope=service")
      #expect(request.value(forHTTPHeaderField: "Last-Event-ID") == "17")
    }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: health ? 200 : 410, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    if health {
      let body = ["pid": Int(getpid()), "protocolVersion": Service.version]
      client?.urlProtocol(self, didLoad: try! JSONEncoder().encode(body))
    }
    client?.urlProtocolDidFinishLoading(self)
  }
}

@MainActor
@Test func serviceGapRequiresAnUnconditionalReadBeforeResubscribing() async throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  let tokens = directory.appendingPathComponent("tokens")
  try FileManager.default.createDirectory(at: tokens, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: directory) }
  let account = #"[{"id":"fixture","role":"owner","identity":"user","channelClass":"local"}]"#
  try Data(account.utf8).write(to: directory.appendingPathComponent("auth.json"))
  try Data("fixture".utf8).write(to: tokens.appendingPathComponent("fixture.token"))
  let instance = Instance(
    url: URL(string: "http://127.0.0.1:4870")!, pid: getpid(),
    startedAt: 100, protocolVersion: Service.version)
  try JSONEncoder().encode(instance).write(to: directory.appendingPathComponent("service.json"))
  let config = URLSessionConfiguration.ephemeral
  config.protocolClasses = [GapFixture.self]
  let service = Service(state: directory, config: config)
  var feed = MenuFeed()
  var status = Status.stopped
  try feed.accept(snapshot("first"), http: menuResponse(200, "a"), requested: nil, status: &status)
  feed.consumed("17")
  try await service.events(instance, after: feed.cursor) { event in
    guard case .reset = event else {
      Issue.record("A 410 must not publish an old snapshot or notification")
      return
    }
    feed.invalidate(&status, resetCursor: true)
  }
  #expect(feed.cursor == nil && feed.etag == nil)
  #expect(status.acceptanceCount(available: true) == nil)
}
