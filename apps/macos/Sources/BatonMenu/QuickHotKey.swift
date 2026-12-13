import Carbon.HIToolbox
import SwiftUI

struct QuickShortcut: Equatable {
  static let standard = QuickShortcut(code: kVK_ANSI_B, modifiers: optionKey)!
  static let alternate = QuickShortcut(code: kVK_ANSI_B, modifiers: controlKey | shiftKey)!

  private static let letters = [
    kVK_ANSI_A, kVK_ANSI_B, kVK_ANSI_C, kVK_ANSI_D, kVK_ANSI_E, kVK_ANSI_F, kVK_ANSI_G,
    kVK_ANSI_H, kVK_ANSI_I, kVK_ANSI_J, kVK_ANSI_K, kVK_ANSI_L, kVK_ANSI_M, kVK_ANSI_N,
    kVK_ANSI_O, kVK_ANSI_P, kVK_ANSI_Q, kVK_ANSI_R, kVK_ANSI_S, kVK_ANSI_T, kVK_ANSI_U,
    kVK_ANSI_V, kVK_ANSI_W, kVK_ANSI_X, kVK_ANSI_Y, kVK_ANSI_Z,
    kVK_ANSI_0, kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5, kVK_ANSI_6,
    kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9,
  ]
  private static let names = Dictionary(
    uniqueKeysWithValues: zip(letters, "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".map(String.init)))
  private static let keys: [(NSEvent.ModifierFlags, Int, String)] = [
    (.control, controlKey, "⌃"), (.option, optionKey, "⌥"),
    (.shift, shiftKey, "⇧"), (.command, cmdKey, "⌘"),
  ]

  let code: Int
  let modifiers: Int

  init?(code: Int, modifiers: Int) {
    let required = controlKey | optionKey | cmdKey
    guard Self.names[code] != nil, modifiers & required != 0,
      modifiers & ~(required | shiftKey) == 0
    else { return nil }
    self.code = code
    self.modifiers = modifiers
  }

  init?(code: Int, flags: NSEvent.ModifierFlags) {
    guard flags.isDisjoint(with: [.function, .numericPad]) else { return nil }
    let modifiers = Self.keys.reduce(0) { flags.contains($1.0) ? $0 | $1.1 : $0 }
    self.init(code: code, modifiers: modifiers)
  }

  var label: String {
    let symbols = Self.keys.compactMap { modifiers & $0.1 == 0 ? nil : $0.2 }
    return (symbols + [Self.names[code]!]).joined(separator: " ")
  }
}

// Carbon delivers only the registered combination to our application event target.
@MainActor
private final class CarbonHotKey {
  private var handler: EventHandlerRef?
  private var hotKey: EventHotKeyRef?
  private var identifier = EventHotKeyID(signature: 0x42746E51, id: 0)  // BtnQ
  private var pressed: (@MainActor () -> Void)?

  deinit {
    if let hotKey { UnregisterEventHotKey(hotKey) }
    if let handler { RemoveEventHandler(handler) }
  }

  private func listen() -> Bool {
    if handler != nil { return true }
    var spec = EventTypeSpec(
      eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
    let callback: EventHandlerUPP = { _, event, context in
      guard let context else { return OSStatus(eventNotHandledErr) }
      var id = EventHotKeyID()
      let result = GetEventParameter(
        event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
        nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
      guard result == noErr else { return result }
      return MainActor.assumeIsolated {
        let source = Unmanaged<CarbonHotKey>.fromOpaque(context).takeUnretainedValue()
        guard source.identifier.signature == id.signature, source.identifier.id == id.id,
          let pressed = source.pressed
        else { return OSStatus(eventNotHandledErr) }
        pressed()
        return noErr
      }
    }
    return InstallEventHandler(
      GetApplicationEventTarget(), callback, 1, &spec, Unmanaged.passUnretained(self).toOpaque(),
      &handler) == noErr
  }

  func replace(_ key: QuickShortcut?, action: @escaping @MainActor () -> Void) -> Bool {
    var next: EventHotKeyRef?
    let id = EventHotKeyID(signature: identifier.signature, id: identifier.id &+ 1)
    if let key {
      guard listen(),
        RegisterEventHotKey(
          UInt32(key.code), UInt32(key.modifiers), id, GetApplicationEventTarget(),
          UInt32(kEventHotKeyExclusive), &next) == noErr
      else { return false }
    }
    // Keep the last working binding if the replacement is taken.
    if let hotKey, UnregisterEventHotKey(hotKey) != noErr {
      if let next { UnregisterEventHotKey(next) }
      return false
    }
    identifier = id
    hotKey = next
    pressed = key == nil ? nil : action
    return true
  }
}

@MainActor
final class QuickHotKey: ObservableObject {
  typealias Register = (QuickShortcut?, @escaping @MainActor () -> Void) -> Bool
  private static let preference = "baton.quickHotKey"
  private let defaults: UserDefaults
  private let register: Register
  private var onPress: (@MainActor () -> Void)?
  @Published private(set) var shortcut: QuickShortcut?
  @Published private(set) var conflict = false
  var label: String? { conflict || onPress == nil ? nil : shortcut?.label }

  init(defaults: UserDefaults = .standard, register: Register? = nil) {
    self.defaults = defaults
    self.register = register ?? CarbonHotKey().replace
    if defaults.object(forKey: Self.preference) == nil {
      shortcut = .standard
    } else if let saved = defaults.array(forKey: Self.preference) as? [Int], saved.count == 2 {
      shortcut = QuickShortcut(code: saved[0], modifiers: saved[1])
    }
  }

  func start(onPress: @escaping @MainActor () -> Void) {
    let alreadyActive = label != nil
    self.onPress = onPress
    if !alreadyActive, let shortcut { conflict = !register(shortcut, trigger) }
  }

  private var trigger: @MainActor () -> Void {
    { [weak self] in
      guard let self, let shortcut = self.shortcut, !self.conflict else { return }
      if let recorder = NSApp?.keyWindow?.firstResponder as? KeyRecorder.Responder {
        recorder.receive(shortcut)
      } else {
        self.onPress?()
      }
    }
  }

  func save(_ choice: QuickShortcut?) -> Bool {
    if choice == shortcut && !conflict { return true }
    guard onPress != nil, register(choice, trigger) else { return false }
    shortcut = choice
    conflict = false
    defaults.set(choice.map { [$0.code, $0.modifiers] } ?? [], forKey: Self.preference)
    return true
  }
}

// Only receive keystrokes while the recording field itself has keyboard focus.
private struct KeyRecorder: NSViewRepresentable {
  let receive: (QuickShortcut?) -> Void
  let cancel: () -> Void

  final class Responder: NSView {
    var receive: (QuickShortcut?) -> Void = { _ in }
    var cancel: () -> Void = {}
    override var acceptsFirstResponder: Bool { true }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.window?.makeFirstResponder(self)
      }
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
      guard window?.firstResponder === self else { return false }
      keyDown(with: event)
      return true
    }

    override func keyDown(with event: NSEvent) {
      guard !event.isARepeat else { return }
      let code = Int(event.keyCode)
      if code == kVK_Escape || code == kVK_Tab {
        cancel()
      } else {
        receive(QuickShortcut(code: code, flags: event.modifierFlags))
      }
    }
  }

  func makeNSView(context: Context) -> Responder { Responder() }
  func updateNSView(_ view: Responder, context: Context) {
    view.receive = receive
    view.cancel = cancel
  }
}

struct QuickHotKeySettings: View {
  @ObservedObject var model: QuickHotKey
  let done: () -> Void
  @State private var selection: QuickShortcut?
  @State private var recording = false
  @State private var unavailable = false
  @State private var invalid = false

  private func select(_ value: QuickShortcut?) {
    selection = value
    unavailable = false
    recording = false
    invalid = false
  }

  var body: some View {
    let off = tr("关闭，仅使用菜单栏", "Off, use the menu bar only")
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Text(tr("快速委托快捷键", "Quick input shortcut")).font(.headline)
        Spacer()
        Button(action: done) { Image(systemName: "xmark") }
          .buttonStyle(.plain)
          .accessibilityLabel(tr("关闭", "Close"))
          .keyboardShortcut(recording ? nil : .cancelAction)
      }
      Text(tr("唤起方式", "Open with"))
      if recording {
        Text(invalid
          ? tr("不支持这个组合，请重新录入", "Unsupported shortcut. Try another.")
          : tr("请按组合键，Esc 取消录入", "Press a shortcut, Esc to cancel"))
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(10)
          .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.accentColor, lineWidth: 2))
          .background(KeyRecorder { key in
            if let key { select(key) } else { invalid = true }
          } cancel: {
            select(selection)
          })
      } else {
        Menu {
          Button(QuickShortcut.standard.label) { select(.standard) }
          Button(QuickShortcut.alternate.label) { select(.alternate) }
          Button(tr("录入自定义快捷键…", "Record custom shortcut…")) { recording = true }
          Divider()
          Button(off) { select(nil) }
        } label: {
          Text(selection?.label ?? off).frame(maxWidth: .infinity, alignment: .leading)
        }
        .controlSize(.large)
      }
      if recording {
        Text(tr("按住 ⌃、⌥ 或 ⌘，再按字母或数字键。", "Hold ⌃, ⌥ or ⌘ and press a letter or digit."))
          .foregroundStyle(invalid ? Color.orange : .secondary)
      } else if unavailable {
        Text(tr(
          "无法注册此组合键，请换一组。仍可从菜单打开。",
          "Shortcut unavailable. Choose another or use the menu."))
          .foregroundStyle(.orange)
      } else {
        Text(tr(
          "组合键被占用时，请换一组。始终可从菜单打开。",
          "If a shortcut is taken, choose another. The menu is always available."))
          .foregroundStyle(.secondary)
      }
      Divider()
      HStack {
        Spacer()
        if recording {
          Button(tr("取消录入", "Cancel recording")) { select(selection) }
            .keyboardShortcut(.cancelAction)
        } else {
          Button(tr("保存", "Save")) {
            if model.save(selection) { done() } else { unavailable = true }
          }
          .keyboardShortcut(.defaultAction)
          .buttonStyle(.borderedProminent)
          .tint(.black)
          .foregroundStyle(.white)
        }
      }
    }
    .padding(22)
    .onAppear {
      selection = model.shortcut
      unavailable = model.conflict
    }
  }
}
