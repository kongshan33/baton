import AppKit
import Carbon.HIToolbox
import Testing

@testable import BatonMenu

@Test func shortcutRecordingRejectsBareTypingAndReservedControls() {
  #expect(QuickShortcut(code: kVK_ANSI_B, flags: .option) == .standard)
  #expect(QuickShortcut(code: kVK_ANSI_B, flags: [.control, .shift]) == .alternate)
  #expect(QuickShortcut.standard.label == "⌥ B")
  #expect(QuickShortcut.alternate.label == "⌃ ⇧ B")
  #expect(QuickShortcut(code: kVK_ANSI_6, flags: [.command, .option])?.label == "⌥ ⌘ 6")
  #expect(QuickShortcut(code: kVK_ANSI_B, flags: []) == nil)
  #expect(QuickShortcut(code: kVK_ANSI_B, flags: .shift) == nil)
  #expect(QuickShortcut(code: kVK_Escape, flags: .command) == nil)
  #expect(QuickShortcut(code: kVK_Tab, flags: .control) == nil)
  #expect(QuickShortcut(code: kVK_ANSI_B, modifiers: -1) == nil)
}

@MainActor
@Test func unavailableShortcutCanBeRetriedWithoutClaimingItIsActive() throws {
  let domain = "BatonMenuTests.\(UUID().uuidString)"
  let preferences = try #require(UserDefaults(suiteName: domain))
  defer { preferences.removePersistentDomain(forName: domain) }
  var available = false
  var press: (@MainActor () -> Void)?
  let model = QuickHotKey(defaults: preferences) { key, callback in
    guard key == .standard, available else { return false }
    press = callback
    return true
  }
  var count = 0
  model.start { count += 1 }
  #expect(model.conflict)
  #expect(model.shortcut == .standard)
  #expect(model.label == nil)
  #expect(!model.save(.standard))
  available = true
  #expect(model.save(.standard))
  #expect(!model.conflict)
  #expect(model.label == "⌥ B")
  press?()
  #expect(count == 1)
}

@MainActor
@Test func failedChangePreservesWorkingBindingAndMenuOnlySurvivesRestart() throws {
  let domain = "BatonMenuTests.\(UUID().uuidString)"
  let preferences = try #require(UserDefaults(suiteName: domain))
  defer { preferences.removePersistentDomain(forName: domain) }
  var registrations: [QuickShortcut?] = []
  let install: QuickHotKey.Register = { key, _ in
    registrations.append(key)
    return key != .alternate
  }
  let model = QuickHotKey(defaults: preferences, register: install)
  model.start {}
  model.start {}
  #expect(registrations == [.standard])
  let custom = try #require(QuickShortcut(code: kVK_ANSI_T, flags: [.command, .control]))
  #expect(model.save(custom))
  #expect(!model.save(.alternate))
  #expect(model.label == "⌃ ⌘ T")
  let restored = QuickHotKey(defaults: preferences, register: install)
  restored.start {}
  #expect(restored.shortcut == custom)
  #expect(restored.save(nil))
  #expect(restored.label == nil)
  let disabled = QuickHotKey(defaults: preferences, register: install)
  disabled.start {}
  #expect(disabled.label == nil)
  #expect(!disabled.conflict)
  #expect(registrations == [.standard, custom, .alternate, custom, nil])
}
