import AppKit
import SwiftUI
import UniformTypeIdentifiers

@MainActor
final class QuickPanels: NSObject, NSWindowDelegate {
  private var input: NSPanel?
  private var editor: QuickInput?
  private var settings: NSPanel?
  private var confirming = false

  private func panel<Content: View>(_ title: String, _ content: Content) -> NSPanel {
    let window = NSPanel(contentViewController: NSHostingController(rootView: content))
    window.title = title
    window.styleMask = [.titled, .closable]
    window.level = .floating
    window.hidesOnDeactivate = false
    window.isRestorable = false
    window.isReleasedWhenClosed = false
    window.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    window.delegate = self
    window.center()
    return window
  }

  private func activate(_ window: NSPanel?) {
    NSApp.activate(ignoringOtherApps: true)
    window?.makeKeyAndOrderFront(nil)
  }

  func showInput(api: QuickInputService?) {
    guard !confirming else { return }
    if input == nil {
      let model = QuickInput(api: api) { [weak self] url in
        guard NSWorkspace.shared.open(url) else { return false }
        self?.input?.orderOut(nil)
        return true
      }
      editor = model
      let view = QuickInputView(
        model: model, choose: { [weak self] in self?.chooseFiles() },
        hide: { [weak self] in self?.input?.orderOut(nil) },
        close: { [weak self] in self?.input?.performClose(nil) })
      input = panel(tr("Baton · 快速委托", "Baton · Quick Input"), view)
      Task { await model.connect() }
    }
    activate(input)
  }

  private func chooseFiles() {
    guard let input, let editor, editor.editable, input.attachedSheet == nil else { return }
    let picker = NSOpenPanel()
    picker.canChooseDirectories = false
    picker.allowsMultipleSelection = true
    picker.allowedContentTypes = [.text]
    picker.resolvesAliases = false
    picker.message = tr(
      "只附加你选中的 UTF-8 纯文本，最多 4 份。添加后可预览或移除。",
      "Choose up to 4 plain UTF-8 files. Preview or remove them before sharing.")
    picker.beginSheetModal(for: input) { response in
      if response == .OK { editor.attach(picker.urls) }
    }
  }

  func showSettings(_ shortcut: QuickHotKey) {
    if settings == nil {
      let view = QuickHotKeySettings(model: shortcut) { [weak self] in
        self?.settings?.close()
      }.frame(width: 430)
      settings = panel("Baton", view)
    }
    activate(settings)
  }

  private func canDiscard() -> Bool {
    guard let editor, editor.hasInput else { return true }
    guard !confirming else { return false }
    confirming = true
    defer { confirming = false }
    activate(input)
    let alert = NSAlert()
    alert.messageText = tr("放弃这次输入？", "Discard this input?")
    alert.informativeText = tr(
      "本窗口中的文字和附件会被清除。已交给网页的内容不会撤回。",
      "This clears the text and attachments here. Anything already shared with the browser remains there.")
    alert.addButton(withTitle: tr("保留输入", "Keep Input"))
    alert.addButton(withTitle: tr("放弃", "Discard")).hasDestructiveAction = true
    return alert.runModal() == .alertSecondButtonReturn
  }

  func closeInput() -> Bool {
    guard canDiscard() else { return false }
    input?.close()
    return true
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    sender !== input || canDiscard()
  }

  func windowWillClose(_ notification: Notification) {
    guard let window = notification.object as? NSWindow else { return }
    if window === input {
      editor?.discard()
      editor = nil
      input = nil
    } else if window === settings {
      settings = nil
    }
  }
}

// Handle Return in the editor itself, leaving marked text and the OS input method alone.
private struct GoalEditor: NSViewRepresentable {
  @Binding var text: String
  let editable: Bool
  let submit: () -> Void
  let cancel: () -> Void

  final class Editor: NSTextView {
    var submit: () -> Void = {}
    var cancel: () -> Void = {}
    var changed: (String) -> Void = { _ in }

    override func didChangeText() {
      super.didChangeText()
      changed(string)
    }

    // A menu-only app has no standard Edit menu to dispatch these commands.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
      if window?.firstResponder === self,
        event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command
      {
        switch event.charactersIgnoringModifiers {
        case "a": selectAll(nil)
        case "c": copy(nil)
        case "v" where isEditable: pasteAsPlainText(nil)
        case "x" where isEditable: cut(nil)
        case "w": cancel()
        default: return super.performKeyEquivalent(with: event)
        }
        return true
      }
      return super.performKeyEquivalent(with: event)
    }

    override func keyDown(with event: NSEvent) {
      if !hasMarkedText() {
        switch event.keyCode {
        case 36, 76:
          guard isEditable else { return }
          if event.modifierFlags.contains(.shift) { insertNewline(nil) }
          else if !event.isARepeat { submit() }
          return
        case 53: cancel(); return
        case 48:
          if event.modifierFlags.contains(.shift) { window?.selectPreviousKeyView(nil) }
          else { window?.selectNextKeyView(nil) }
          return
        default: break
        }
      }
      super.keyDown(with: event)
    }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      if let window { window.makeFirstResponder(self) }
    }
  }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSScrollView()
    let editor = Editor()
    editor.isRichText = false
    editor.importsGraphics = false
    editor.allowsUndo = false
    editor.isContinuousSpellCheckingEnabled = false
    editor.isAutomaticTextCompletionEnabled = false
    editor.isAutomaticTextReplacementEnabled = false
    editor.isAutomaticQuoteSubstitutionEnabled = false
    editor.isAutomaticDashSubstitutionEnabled = false
    editor.isAutomaticDataDetectionEnabled = false
    editor.isAutomaticLinkDetectionEnabled = false
    editor.isGrammarCheckingEnabled = false
    editor.font = .systemFont(ofSize: 15)
    editor.focusRingType = .exterior
    editor.drawsBackground = false
    editor.isVerticallyResizable = true
    editor.autoresizingMask = [.width]
    editor.textContainer?.widthTracksTextView = true
    editor.setAccessibilityLabel(tr("目标", "Goal"))
    scroll.drawsBackground = false
    scroll.hasVerticalScroller = true
    scroll.documentView = editor
    return scroll
  }

  func updateNSView(_ view: NSScrollView, context: Context) {
    guard let editor = view.documentView as? Editor else { return }
    editor.submit = submit
    editor.cancel = cancel
    editor.changed = { text = $0 }
    editor.isEditable = editable
    if editor.string != text && !editor.hasMarkedText() { editor.string = text }
  }
}

private struct QuickInputView: View {
  @ObservedObject var model: QuickInput
  let choose: () -> Void
  let hide: () -> Void
  let close: () -> Void
  @State private var preview: Int?

  private func submit() {
    guard model.canSend, model.editable else { return }
    Task { await model.send() }
  }

  private var project: some View {
    Picker(tr("项目", "Project"), selection: $model.projectId) {
      Text(tr("选择项目", "Select project")).tag("")
      ForEach(model.projects) { project in
        let duplicate = model.projects.contains { $0.id != project.id && $0.name == project.name }
        Text(duplicate ? "\(project.name) · \(project.id)" : project.name).tag(project.id)
      }
    }
    .frame(maxWidth: 255)
    .disabled(!model.connected || !model.editable || model.busy)
  }

  private var intent: some View {
    Picker(tr("委托方式", "Intent"), selection: .constant("complete")) {
      Text(tr("帮我完成", "Complete")).tag("complete")
      Text(tr("帮我检查", "Inspect")).tag("inspect").disabled(true)
      Text(tr("帮我修好", "Repair")).tag("repair").disabled(true)
    }
    .pickerStyle(.segmented)
    .labelsHidden()
    .frame(width: 260)
    .help(tr("当前仅支持帮我完成", "Only Complete is currently supported"))
  }

  private func attachment(_ file: QuickAttachment, at index: Int) -> some View {
    HStack {
      Button { preview = index } label: {
        Label(file.name, systemImage: "doc.text").lineLimit(1).truncationMode(.middle)
      }
      .buttonStyle(.link)
      .popover(isPresented: Binding(
        get: { preview == index }, set: { if !$0 { preview = nil } })
      ) {
        ScrollView {
          Text(verbatim: file.text).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
        }.padding().frame(width: 390, height: 240)
      }
      Spacer()
      Text("\(file.text.utf8.count) B").foregroundStyle(.secondary)
      if model.editable {
        Button { model.remove(index) } label: { Image(systemName: "xmark") }
          .disabled(model.busy)
          .accessibilityLabel(tr("移除 \(file.name)", "Remove \(file.name)"))
      }
    }
  }

  @ViewBuilder private var controls: some View {
    switch model.phase {
    case .editing:
      Button(action: choose) {
        Label(tr("添加上下文", "Attach text"), systemImage: "plus")
      }
      .keyboardShortcut("o")
      .disabled(model.busy || model.attachments.count >= 4)
      Spacer()
      Button(tr("交给 Baton  ↑", "Send to Baton  ↑"), action: submit)
        .buttonStyle(.borderedProminent).tint(.primary).controlSize(.large)
        .disabled(!model.canSend)
    case .result(.found(let taskId, let shortId, let state)):
      VStack(alignment: .leading, spacing: 6) {
        Text(verbatim: tr("已找到原任务", "Original task found") + " · \(shortId) · \(state)")
        Text(verbatim: taskId).font(.callout.monospaced()).textSelection(.enabled)
      }
      Spacer()
      Button(tr("完成", "Done"), action: close)
    default:
      Button(tr("查询原输入", "Check input")) { Task { await model.check() } }
        .disabled(model.busy)
      Spacer()
      if model.phase == .result(.missing) {
        Button(tr("重新打开原输入", "Reopen original input")) { Task { await model.send() } }
          .disabled(!model.canSend)
      }
    }
  }

  @ViewBuilder private var guidance: some View {
    switch model.phase {
    case .editing:
      if !model.connected && !model.busy {
        Text(tr("请检查菜单中的服务状态。重新连接只刷新项目。", "Check service status in the menu. Reconnecting only reloads projects."))
        Spacer()
        Button(tr("重新连接", "Reconnect")) { Task { await model.connect() } }
      } else if model.goal.utf16.count > 32_000 || model.goal.contains("\0") {
        Text(tr("目标最多 32000 字符，不能包含空字符。", "Use up to 32,000 characters and no nulls."))
      } else {
        Text(tr("Esc 关闭   ⇧↩ 换行   ↩ 到网页核对，确认前不会开工",
                "Esc close   ⇧↩ new line   ↩ review in Web before starting"))
      }
    case .opened:
      Text(tr("已请求浏览器打开，请在网页核对。可在这里查询是否已生成草稿。", "Check the browser to review. You can check here whether a draft was created."))
    case .uncertain:
      Text(tr("结果未确认。输入已保留，不会自动重发。", "Unconfirmed. Input kept without resending."))
    case .result(.pending):
      Text(tr("仍在等待网页取出。请在浏览器中继续，稍后再查。", "Waiting for the browser to retrieve this input. Check again later."))
    case .result(.missing):
      Text(tr("未查到草稿。请先检查已打开的网页，再决定是否重试。", "No draft found. Check open tabs before retrying."))
    case .result(.found):
      Text(tr("从菜单打开 Baton 查看详情。若短号重复，请核对项目和任务。", "Open Baton from the menu. Verify project and task if a short code repeats."))
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        intent
        Spacer()
        project
      }
      if let problem = model.problem {
        Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
      }
      if case .result(.found) = model.phase {
        EmptyView()
      } else {
        GoalEditor(text: $model.goal, editable: model.editingText, submit: submit, cancel: close)
          .frame(height: 96)
          .padding(8)
          .background(.background, in: RoundedRectangle(cornerRadius: 10))
          .overlay(alignment: .topLeading) {
            if model.goal.isEmpty {
              Text(tr("想让 Baton 帮你完成什么？", "What should Baton do?"))
                .font(.system(size: 15)).foregroundStyle(.tertiary)
                .padding(.leading, 13).padding(.top, 8).allowsHitTesting(false)
            }
          }
          .overlay(RoundedRectangle(cornerRadius: 10).stroke(.quaternary).allowsHitTesting(false))
        ForEach(Array(model.attachments.enumerated()), id: \.offset) { index, file in
          attachment(file, at: index)
        }
      }
      HStack {
        controls
        if model.busy { ProgressView().controlSize(.small) }
      }
      Divider()
      HStack {
        guidance
        Spacer()
        if model.hasInput { Button(tr("保留输入", "Keep Input"), action: hide) }
        Button(tr("关闭", "Close"), action: close).keyboardShortcut(.cancelAction)
      }
      .font(.callout)
      .foregroundStyle(.secondary)
      .fixedSize(horizontal: false, vertical: true)
    }
    .padding(18)
    .frame(width: 570)
    .fixedSize(horizontal: false, vertical: true)
  }
}
