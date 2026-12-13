import Foundation
import Testing

@testable import BatonCore

@Test func menuCountsAndActions() {
  for running in [false, true] {
    for login in [false, true] {
      for count in 0...20 {
        for draining in [false, true] {
          let status = Status(
            running: running, needsYou: count, activeRuns: count, draining: draining)
          #expect(
            menuModel(status, loginItem: login) == [
              .status, .quick, .open, .needsYou, .acceptance, .login(login), .shortcut,
              running ? .stop : .start, .quit,
            ])
          #expect(status.needsYouCount(available: false) == nil)
          #expect(status.needsYouCount(available: true) == (running ? count : nil))
          #expect(status.acceptanceCount(available: true) == nil)
          #expect(iconState(status) == (!running ? .stopped : count > 0 ? .needsYou : .running))
        }
      }
    }
  }
}

private func decodeStatus(_ fields: String) throws -> Status {
  let json = #"{"running":true,"activeRuns":1,"draining":false,\#(fields)}"#
  return try JSONDecoder().decode(Status.self, from: Data(json.utf8))
}

@Test func accountCountsSeparateRequestsFromResultsAndHideOfflineSnapshots() throws {
  let fields = #"""
    "needsYou":3,"awaitingAcceptance":2,
    "today":{"scope":"account","decisions":3,"acceptance":2,"projects":[
      {"projectId":"p","snapshotId":"first","counts":{"decisions":2,"decisionCards":1,"acceptance":1,"inspections":0}},
      {"projectId":"q","snapshotId":"second","counts":{"decisions":1,"decisionCards":1,"acceptance":1,"inspections":1}}
    ]}
    """#
  let status = try decodeStatus(fields)
  #expect(status.needsYouCount(available: true) == 3)
  #expect(status.acceptanceCount(available: true) == 2)
  #expect(status.projectCount(available: true) == 2)
  #expect(status.singleReviewProject(available: true) == nil)
  #expect(status.needsYouCount(available: false) == nil)
  #expect(status.acceptanceCount(available: false) == nil)
  #expect(status.projectCount(available: false) == nil)
  #expect(iconState(status) == .needsYou)

  // A mismatched scope, stale totals or a duplicated project cannot stand in for the account.
  for invalid in [
    fields.replacingOccurrences(of: "account", with: "project"),
    fields.replacingOccurrences(of: #""needsYou":3"#, with: #""needsYou":2"#),
    fields.replacingOccurrences(of: #""acceptance":1"#, with: #""acceptance":0"#),
    fields.replacingOccurrences(of: #""q""#, with: #""p""#),
  ] {
    let invalidStatus = try decodeStatus(invalid)
    #expect(invalidStatus.needsYouCount(available: true) == nil)
    #expect(invalidStatus.acceptanceCount(available: true) == nil)
    #expect(invalidStatus.projectCount(available: true) == nil)
    #expect(iconState(invalidStatus) == .running)
  }
}

@Test func confirmedEmptyAccountIsDistinctFromUnavailableAndLegacyStatus() throws {
  let empty = try decodeStatus(#"""
    "needsYou":0,"awaitingAcceptance":0,
    "today":{"scope":"account","decisions":0,"acceptance":0,"projects":[]}
    """#)
  #expect(empty.needsYouCount(available: true) == 0)
  #expect(empty.acceptanceCount(available: true) == 0)
  #expect(empty.projectCount(available: true) == 0)
  let unavailable = try decodeStatus(#""needsYou":null,"awaitingAcceptance":null,"today":null"#)
  #expect(unavailable.needsYouCount(available: true) == nil)
  #expect(unavailable.acceptanceCount(available: true) == nil)
  #expect(unavailable.activeRuns == 1)
  let legacy = try decodeStatus(#""needsYou":4"#)
  #expect(legacy.needsYouCount(available: true) == 4)
  #expect(legacy.acceptanceCount(available: true) == nil)
  #expect(legacy.projectCount(available: true) == nil)
}

@Test func clearingARevokedSnapshotRetainsTheStopConfirmationState() throws {
  var status = try decodeStatus(#"""
    "needsYou":0,"awaitingAcceptance":1,
    "today":{"scope":"account","decisions":0,"acceptance":1,"projects":[
      {"projectId":"p","snapshotId":"s","counts":{"decisions":0,"acceptance":1}}
    ]}
    """#)
  status.draining = true
  #expect(status.singleReviewProject(available: true) == "p")
  #expect(status.singleReviewProject(available: false) == nil)
  #expect(status.acceptanceCount(available: true) == 1)
  #expect(iconState(status) == .running)
  status.clearCounts()
  #expect(status.needsYou == nil)
  #expect(status.awaitingAcceptance == nil)
  #expect(status.today == nil)
  #expect(status.running && status.draining && status.activeRuns == 1)
  #expect(status.needsYouCount(available: true) == nil)
  #expect(status.acceptanceCount(available: true) == nil)
}
