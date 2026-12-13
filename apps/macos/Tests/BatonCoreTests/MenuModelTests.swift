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
              .status, .quick, .open, .needsYou, .login(login), .shortcut,
              running ? .stop : .start, .quit,
            ])
          #expect(status.needsYouCount(available: false) == nil)
          #expect(status.needsYouCount(available: true) == (running ? count : nil))
          #expect(iconState(status) == (!running ? .stopped : count > 0 ? .needsYou : .running))
        }
      }
    }
  }
}
