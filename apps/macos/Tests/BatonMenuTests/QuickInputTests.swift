import Foundation
import Testing

@testable import BatonMenu

@MainActor
private final class QuickAPI: QuickInputService {
  var projects = [QuickProject(id: "p", name: "Player")]
  var connectionError: QuickServiceError?
  var exchangeError: QuickServiceError?
  var checkError: QuickServiceError?
  var result = QuickLookup.pending
  var requests: [QuickPrefill] = []
  var checks: [(String, String)] = []
  var beforeReply: (() async -> Void)?

  func quickProjects() async throws -> [QuickProject] {
    if let connectionError { throw connectionError }
    return projects
  }

  func exchangeQuick(_ prefill: QuickPrefill) async throws -> URL {
    requests.append(prefill)
    await beforeReply?()
    if let exchangeError { throw exchangeError }
    return URL(string: "http://127.0.0.1:4870/open?code=fixture")!
  }

  func lookupQuick(projectId: String, inputId: String) async throws -> QuickLookup {
    checks.append((projectId, inputId))
    if let checkError { throw checkError }
    return result
  }
}

@MainActor
@Test func offlineEditsSurviveReconnectAndNeverGuessAProject() async throws {
  let api = QuickAPI()
  api.connectionError = .unavailable
  let model = QuickInput(api: api) { _ in Issue.record("unexpected open"); return false }
  await model.connect()
  model.goal = "keep this"
  await model.send()
  #expect(!model.connected)
  api.connectionError = nil
  api.projects.append(.init(id: "q", name: "Player"))
  await model.connect()
  #expect(model.projectId == "")
  #expect(!model.canSend)
  model.projectId = "p"
  api.projects.removeFirst()
  await model.connect()
  #expect(model.projectId == "")
  model.projectId = "q"
  #expect(model.canSend)
  #expect(api.requests.isEmpty)
  api.exchangeError = .denied
  await model.send()
  #expect(!model.canSend)
  #expect(model.editable)
  #expect(model.goal == "keep this")
  await model.connect()
  #expect(api.requests.count == 1)
  #expect(model.canSend)
  #expect(api.checks.isEmpty)
}

@MainActor
@Test func timeoutChecksOnlyOriginalInputAndManualRetryKeepsItsBinding() async throws {
  let api = QuickAPI()
  var opens = 0
  let model = QuickInput(api: api) { _ in opens += 1; return true }
  model.goal = "keep this"
  await model.connect()
  #expect(model.projectId == "p")
  api.exchangeError = .uncertain
  api.checkError = .unavailable
  await model.send()
  let original = try #require(api.requests.first)
  #expect(original.intent == "complete")
  #expect(original.inputId.hasPrefix("quick:"))
  #expect(model.phase == .uncertain)
  #expect(!model.canSend)
  #expect(api.checks.count == 1)
  api.checkError = nil
  await model.check()
  #expect(model.phase == .result(.pending))
  model.projectId = "q"
  model.goal = "late edit"
  #expect(model.projectId == "p")
  #expect(model.goal == original.goal)
  await model.connect()
  await model.send()
  #expect(api.requests == [original])
  #expect(opens == 0)
  api.result = .missing
  await model.check()
  #expect(model.goal == "keep this")
  #expect(model.canSend)
  #expect(!model.editable)
  #expect(api.requests == [original])
  api.exchangeError = nil
  await model.send()
  #expect(api.requests == [original, original])
  #expect(opens == 1)
  #expect(model.phase == .opened)
  #expect(model.hasInput)
  api.result = .found(taskId: "task-1", shortId: "7512", state: "DRAFT")
  await model.check()
  #expect(api.checks.count == 4)
  #expect(api.checks.allSatisfy { $0.0 == "p" && $0.1 == original.inputId })
  #expect(model.phase == .result(api.result))
  #expect(!model.hasInput)
  #expect(!model.canSend)
}

@MainActor
@Test func failedBrowserOpenChecksOnceAndDoubleReturnDoesNotSendTwice() async {
  let api = QuickAPI()
  var opens = 0
  let model = QuickInput(api: api) { _ in opens += 1; return false }
  await model.connect()
  model.goal = "keep this"
  api.beforeReply = { [weak model] in
    #expect(model?.editingText == false)
    model?.goal = "late edit"
    model?.projectId = "q"
    await model?.send()
  }
  await model.send()
  #expect(opens == 1)
  #expect(api.requests.count == 1)
  #expect(api.checks.count == 1)
  #expect(model.phase == .result(.pending))
  #expect(model.goal == "keep this")
}

@MainActor
@Test func discardClearsInputAndIgnoresLateResponses() async throws {
  let api = QuickAPI()
  let model = QuickInput(api: api) { _ in Issue.record("late open"); return false }
  await model.connect()
  model.goal = "draft"
  api.beforeReply = { [weak model] in model?.discard() }
  await model.send()
  #expect(!model.hasInput)
  #expect(api.checks.isEmpty)
  #expect(!model.canSend)
  let reopened = QuickInput(api: api) { _ in true }
  api.beforeReply = nil
  await reopened.connect()
  #expect(!reopened.hasInput)
  reopened.goal = "new"
  await reopened.send()
  try #require(api.requests.count == 2)
  #expect(api.requests[1].inputId != api.requests[0].inputId)
}

@MainActor
@Test func explicitAttachmentsAreBoundedPreviewCopiesAndDiscardedTogether() throws {
  let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: directory) }
  let note = directory.appendingPathComponent("note.md")
  try Data("note".utf8).write(to: note)
  let link = directory.appendingPathComponent("alias.txt")
  try FileManager.default.createSymbolicLink(at: link, withDestinationURL: note)
  let invalid = directory.appendingPathComponent("invalid.txt")
  let model = QuickInput(api: nil) { _ in false }
  model.attach([note, link])
  model.attach([directory])
  for data in [Data([0xff]), Data("x\0x".utf8), Data(repeating: 97, count: 36_001)] {
    try data.write(to: invalid)
    model.attach([invalid])
  }
  #expect(model.attachments.isEmpty)
  model.attach(Array(repeating: note, count: 4))
  model.attach([note])
  try Data("changed".utf8).write(to: note)
  #expect(model.attachments == Array(repeating: .init(name: "note.md", text: "note"), count: 4))
  model.remove(2)
  #expect(model.attachments.count == 3)
  #expect(model.hasInput)
  model.discard()
  #expect(!model.hasInput)
}
