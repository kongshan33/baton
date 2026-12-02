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
              .status, .open, .needsYou, running ? .stop : .start, .login(login), .quit,
            ])
          #expect(iconState(status) == (!running ? .stopped : count > 0 ? .needsYou : .running))
        }
      }
    }
  }
}
