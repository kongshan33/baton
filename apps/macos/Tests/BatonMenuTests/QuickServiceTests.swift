import Foundation
import Testing

@testable import BatonCore
@testable import BatonMenu

private let origin = "http://127.0.0.1:4870"
private let openLink = origin + "/open?code=" + String(repeating: "A", count: 43)
private let sample = QuickPrefill(
  projectId: "p", inputId: "quick:00000000-0000-4000-9000-000000000001", intent: "complete",
  goal: "修复连续播放", attachments: [.init(name: "playback-notes.md", text: "只在播放器中复现")])

private struct Reply {
  let status: Int
  let body: String
  init(_ body: String, status: Int = 200) {
    self.status = status
    self.body = body
  }

  static let health = Reply(
    #"""
    {"ok":true,"pid":\#(getpid()),"protocolVersion":2,"lifecycle":"running",
     "draftPrefillVersion":1,"draftIntents":["complete"]}
    """#)
}

// Script an exact sequence. Any retry, redirect or unannounced credential use is observable.
private final class QuickFixture: URLProtocol {
  static var script: [Reply] = []
  static var requests: [URLRequest] = []
  static var onRequest: ((String?) -> Void)?
  static let lock = NSLock()

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func stopLoading() {}
  override func startLoading() {
    var sent = request
    if let stream = request.httpBodyStream {
      stream.open()
      defer { stream.close() }
      var data = Data()
      var buffer = [UInt8](repeating: 0, count: 1024)
      while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count <= 0 { break }
        data.append(buffer, count: count)
      }
      sent.httpBody = data
    }
    let reply = Self.lock.withLock {
      Self.requests.append(sent)
      Self.onRequest?(sent.url?.path)
      return Self.script.isEmpty ? Reply("", status: 0) : Self.script.removeFirst()
    }
    if reply.status == 0 {
      client?.urlProtocol(self, didFailWithError: URLError(.timedOut))
      return
    }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: reply.status, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(reply.body.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
}

@Suite(.serialized)
struct QuickServiceTests {
  private func exercise(
    _ replies: [Reply], restartDuring: String? = nil, run: (Service) async throws -> Void
  ) async throws -> [URLRequest] {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let tokens = directory.appendingPathComponent("tokens")
    try FileManager.default.createDirectory(at: tokens, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let account = #"[{"id":"test","role":"owner","identity":"user","channelClass":"local"}]"#
    try Data(account.utf8).write(to: directory.appendingPathComponent("auth.json"))
    try Data("fixture".utf8).write(to: tokens.appendingPathComponent("test.token"))
    let instance = Instance(
      url: URL(string: origin)!, pid: getpid(), startedAt: 100, protocolVersion: 2)
    try JSONEncoder().encode(instance).write(to: directory.appendingPathComponent("service.json"))
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [QuickFixture.self]
    QuickFixture.lock.withLock {
      QuickFixture.requests = []
      QuickFixture.script = replies
      QuickFixture.onRequest = { path in
        guard let restartDuring, path == restartDuring else { return }
        let next = Instance(url: instance.url, pid: getpid(), startedAt: 200, protocolVersion: 2)
        try? JSONEncoder().encode(next).write(to: directory.appendingPathComponent("service.json"))
      }
    }
    try await run(Service(state: directory, config: config))
    let requests = QuickFixture.lock.withLock { QuickFixture.requests }
    #expect(requests.count == replies.count)
    for request in requests {
      let probe = request.url?.path == "/health"
      #expect(request.httpMethod == (probe ? "GET" : "POST"))
      #expect(
        request.value(forHTTPHeaderField: "Authorization") == (probe ? nil : "Bearer fixture"))
      #expect(request.url?.query == nil)
      #expect(request.value(forHTTPHeaderField: "Cookie") == nil)
    }
    return requests
  }

  @Test func scopedProjectsAndExactExchangeEnvelope() async throws {
    let list = Reply(
      #"""
      [{"id":"p","name":"Player","lifecycle":"active","repoPath":"/local/path"},
       {"id":"old","name":"Old","lifecycle":"removing"}]
      """#)
    let link = Reply(#"{"url":"\#(openLink)","expiresAt":4102444800000}"#)
    let requests = try await exercise([.health, list, .health, link]) { service in
      let projects = try await service.quickProjects()
      #expect(projects == [QuickProject(id: "p", name: "Player")])
      let result = try await service.exchangeQuick(sample)
      #expect(result.absoluteString == openLink)
    }
    try #require(requests.map { $0.url?.path } == ["/health", "/api", "/health", "/exchange"])
    let read =
      try JSONSerialization.jsonObject(with: #require(requests[1].httpBody)) as? NSDictionary
    #expect(read == ["method": "projects_list", "params": [:]])
    let send =
      try JSONSerialization.jsonObject(with: #require(requests[3].httpBody)) as? NSDictionary
    let expected: NSDictionary = [
      "protocolVersion": 2, "draftPrefillVersion": 1,
      "prefill": [
        "projectId": "p", "inputId": sample.inputId, "intent": "complete", "goal": "修复连续播放",
        "attachments": [["name": "playback-notes.md", "text": "只在播放器中复现"]],
      ],
    ]
    #expect(send == expected)
  }

  @Test func incompatibleHealthNeverReceivesCredentials() async throws {
    let health = Reply.health.body
    for body in [
      #"{"pid":\#(getpid()),"protocolVersion":2}"#,
      health.replacingOccurrences(of: #""protocolVersion":2"#, with: #""protocolVersion":3"#),
      health.replacingOccurrences(
        of: #""draftPrefillVersion":1"#, with: #""draftPrefillVersion":2"#),
      health.replacingOccurrences(of: "complete", with: "inspect"),
      health.replacingOccurrences(of: "running", with: "draining"),
    ] {
      let requests = try await exercise([Reply(body)]) { service in
        await #expect(throws: QuickServiceError.unavailable) {
          try await service.exchangeQuick(sample)
        }
      }
      #expect(requests.map { $0.url?.path } == ["/health"])
    }
  }

  @Test func discoveryChangePreventsSendingOrOpeningAStaleLink() async throws {
    let noProbe = try await exercise([]) { service in
      let malformed = Instance(
        url: URL(string: origin + "/unexpected?value=x")!, pid: getpid(), startedAt: 100,
        protocolVersion: 2)
      try JSONEncoder().encode(malformed).write(
        to: service.state.appendingPathComponent("service.json"))
      await #expect(throws: QuickServiceError.unavailable) { try await service.quickProjects() }
    }
    #expect(noProbe.isEmpty)
    let noWrite = try await exercise([.health], restartDuring: "/health") { service in
      await #expect(throws: QuickServiceError.unavailable) {
        try await service.exchangeQuick(sample)
      }
    }
    #expect(noWrite.map { $0.url?.path } == ["/health"])
    let link = Reply(#"{"url":"\#(openLink)","expiresAt":4102444800000}"#)
    let noOpen = try await exercise([.health, link], restartDuring: "/exchange") { service in
      await #expect(throws: QuickServiceError.uncertain) { try await service.exchangeQuick(sample) }
    }
    #expect(noOpen.map { $0.url?.path } == ["/health", "/exchange"])
  }

  @Test func timeoutIsReconciledByOriginalInputOnly() async throws {
    let replies: [Reply] = [
      .health, Reply("", status: 0),
      .health, Reply(#"{"found":false,"pending":true}"#),
      .health, Reply(#"{"found":false,"pending":false}"#),
      .health,
      Reply(#"{"found":true,"handoff":{"projectId":"p","taskId":"task-1","shortId":"7512","state":"DRAFT"}}"#),
      .health,
      Reply(#"{"found":true,"handoff":{"projectId":"other","taskId":"task-1","shortId":"7512","state":"DRAFT"}}"#),
    ]
    let requests = try await exercise(replies) { service in
      await #expect(throws: QuickServiceError.uncertain) { try await service.exchangeQuick(sample) }
      for expected: QuickLookup in [
        .pending, .missing, .found(taskId: "task-1", shortId: "7512", state: "DRAFT"),
      ] {
        let result = try await service.lookupQuick(projectId: "p", inputId: sample.inputId)
        #expect(result == expected)
      }
      await #expect(throws: QuickServiceError.unavailable) {
        try await service.lookupQuick(projectId: "p", inputId: sample.inputId)
      }
    }
    #expect(requests.filter { $0.url?.path == "/exchange" }.count == 1)
    let lookups = requests.filter { $0.url?.path == "/api" }
    #expect(lookups.count == 4)
    for request in lookups {
      let payload =
        try JSONSerialization.jsonObject(with: #require(request.httpBody)) as? NSDictionary
      let expected: NSDictionary = [
        "method": "baton_task_status",
        "params": ["projectId": "p", "inputId": sample.inputId, "source": "quick"],
      ]
      #expect(payload == expected)
    }
  }

  @Test func rejectsUntrustedLinksAndDistinguishesRefusals() async throws {
    var cases: [(Reply, QuickServiceError)] = [
      (Reply("{}", status: 400), .invalid), (Reply("{}", status: 403), .denied),
      (Reply(#"{"code":"draft_prefill_pending"}"#, status: 409), .uncertain),
      (Reply(#"{"code":"draft_already_submitted"}"#, status: 409), .uncertain),
      (Reply(#"{"code":"draft_protocol_mismatch"}"#, status: 409), .unavailable),
      (Reply("", status: 500), .uncertain),
      (Reply(#"{"url":"\#(openLink)","expiresAt":1}"#), .uncertain),
    ]
    for link in [
      openLink.replacingOccurrences(of: "4870", with: "4871"),
      openLink.replacingOccurrences(of: "127.0.0.1", with: "example.invalid"),
      openLink.replacingOccurrences(of: "/open", with: "/other"),
      openLink.replacingOccurrences(of: "127.", with: "user@127."),
      openLink + "&code=a", openLink + "#fragment", origin + "/open?code=",
    ] {
      cases.append((Reply(#"{"url":"\#(link)","expiresAt":4102444800000}"#), .uncertain))
    }
    for (reply, expected) in cases {
      let requests = try await exercise([.health, reply]) { service in
        await #expect(throws: expected) { try await service.exchangeQuick(sample) }
      }
      #expect(requests.map { $0.url?.path } == ["/health", "/exchange"])
    }
  }

  @Test func rejectInvalidOrOversizeInputBeforeSending() async throws {
    let attachment = QuickAttachment(name: "log", text: "x")
    func draft(_ goal: String, _ attachments: [QuickAttachment] = [], intent: String = "complete")
      -> QuickPrefill
    {
      QuickPrefill(
        projectId: "p", inputId: sample.inputId, intent: intent, goal: goal,
        attachments: attachments)
    }
    let limit = String(repeating: "🎧", count: 16_000)
    #expect(draft(limit, Array(repeating: attachment, count: 4)).isValid)
    let requests = try await exercise([.health]) { service in
      for invalid in [
        draft(" "), draft(limit + "x"), draft("ok", intent: "repair"),
        draft("ok", Array(repeating: attachment, count: 5)),
        draft("ok", [.init(name: "../log", text: "value")]),
        draft("ok", [.init(name: "log", text: "binary\0data")]),
        draft("ok", [.init(name: "log", text: String(repeating: "x", count: 12_001))]),
      ] {
        await #expect(throws: QuickServiceError.invalid) {
          try await service.exchangeQuick(invalid)
        }
      }
      // JSON escapes U+0001 to six bytes per code unit.
      let large = draft(
        String(repeating: "\u{1}", count: 32_000),
        [
          .init(name: "log", text: String(repeating: "\u{1}", count: 12_000))
        ])
      await #expect(throws: QuickServiceError.tooLarge) { try await service.exchangeQuick(large) }
    }
    #expect(requests.map { $0.url?.path } == ["/health"])
  }
}
