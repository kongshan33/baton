import Foundation
import Testing

@testable import BatonCore

@Test func activeRunsRequireConfirmation() {
  for count in 0...1000 {
    for consent in [false, true] {
      var prompts = [Int]()
      let flag = cancellationFlag(activeRuns: count) {
        prompts.append($0)
        return consent
      }
      #expect(prompts == (count > 0 ? [count] : []))
      #expect(flag == (count == 0 ? false : (consent ? true : nil)))
    }
    #expect(stopDecision(count) == (count > 0 ? .confirm(count) : .stopNow))
  }
}

@Test func disconnectAndLateReceipt() {
  #expect(!stopCompleted(processExited: false, discoveryRemoved: false))
  #expect(!stopCompleted(processExited: false, discoveryRemoved: true))
  #expect(!stopCompleted(processExited: true, discoveryRemoved: false))
  #expect(stopCompleted(processExited: true, discoveryRemoved: true))
}
