import Combine
import Foundation

@MainActor protocol QuickInputService {
  func quickProjects() async throws -> [QuickProject]
  func exchangeQuick(_ prefill: QuickPrefill) async throws -> URL
  func lookupQuick(projectId: String, inputId: String) async throws -> QuickLookup
}

extension Service: QuickInputService {}

extension QuickAttachment {
  // Read only a user-selected regular file. Keep its display name, never its URL.
  static func read(_ url: URL) throws -> QuickAttachment {
    guard url.isFileURL else { throw QuickServiceError.invalid }
    let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
    guard fd >= 0 else { throw QuickServiceError.invalid }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? file.close() }
    var info = stat()
    // A UTF-16 code unit takes at most three bytes in UTF-8.
    guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
      info.st_size > 0, info.st_size <= 36_000,
      let data = try file.read(upToCount: 36_001), data.count == info.st_size,
      let text = String(data: data, encoding: .utf8)
    else { throw QuickServiceError.invalid }
    let attachment = QuickAttachment(name: url.lastPathComponent, text: text)
    guard attachment.isValid else { throw QuickServiceError.invalid }
    return attachment
  }
}

/// One in-memory editor per panel. A closed panel cannot open a browser from a late response.
@MainActor
final class QuickInput: ObservableObject {
  enum Phase: Equatable {
    case editing, opened, uncertain, result(QuickLookup)
  }

  @Published private(set) var projects: [QuickProject] = []
  @Published private var selected = ""
  @Published private var text = ""
  @Published private(set) var attachments: [QuickAttachment] = []
  @Published private(set) var phase = Phase.editing
  @Published private(set) var busy = false
  @Published private(set) var connected = false
  @Published private(set) var problem: String?

  private let api: QuickInputService?
  private let open: (URL) -> Bool
  private let inputId = "quick:" + UUID().uuidString
  private var closed = false
  private var sending: Task<URL, Error>?

  init(api: QuickInputService?, open: @escaping (URL) -> Bool) {
    self.api = api
    self.open = open
  }

  var hasInput: Bool { !goal.isEmpty || !attachments.isEmpty }
  var editable: Bool { !closed && phase == .editing }
  var editingText: Bool { editable && sending == nil }

  // A delayed picker or field callback cannot change a pending lookup or a retry.
  var projectId: String {
    get { selected }
    set {
      if editable && !busy && connected { selected = newValue }
    }
  }

  var goal: String {
    get { text }
    set {
      if editingText { text = newValue }
    }
  }

  var canSend: Bool {
    !closed && connected && !busy && (editable || phase == .result(.missing))
      && projects.contains { $0.id == projectId } && prefill.isValid
  }

  private var prefill: QuickPrefill {
    QuickPrefill(
      projectId: projectId, inputId: inputId, intent: "complete", goal: goal,
      attachments: attachments)
  }

  func connect() async {
    guard editable, !busy else { return }
    busy = true
    defer { busy = false }
    do {
      guard let api else { throw QuickServiceError.unavailable }
      let current = try await api.quickProjects()
      guard !closed else { return }
      let firstConnection = projects.isEmpty && projectId.isEmpty
      projects = current
      if !current.contains(where: { $0.id == projectId }) {
        selected = firstConnection && current.count == 1 ? current[0].id : ""
      }
      connected = !current.isEmpty
      problem = connected ? nil : tr("暂无可用项目，请从菜单打开 Baton", "No projects. Open Baton from the menu.")
    } catch {
      if !closed { failed(error) }
    }
  }

  func attach(_ urls: [URL]) {
    guard editable, !busy, !urls.isEmpty else { return }
    guard attachments.count + urls.count <= 4,
      let files = try? urls.map(QuickAttachment.read)
    else {
      problem = tr(
        "最多 4 份非空 UTF-8 文本，每份不超过 12000 字符，文件名最多 128 字符。",
        "Choose up to 4 nonempty UTF-8 files, each up to 12,000 characters with a name up to 128.")
      return
    }
    attachments += files
    if connected { problem = nil }
  }

  func remove(_ index: Int) {
    guard editable, !busy, attachments.indices.contains(index) else { return }
    attachments.remove(at: index)
    if connected { problem = nil }
  }

  func send() async {
    guard canSend, let api else { return }
    let request = prefill
    let operation = Task { try await api.exchangeQuick(request) }
    sending = operation
    busy = true
    defer {
      sending = nil
      busy = false
    }
    problem = nil
    do {
      let url = try await operation.value
      guard !closed else { return }
      if open(url) {
        phase = .opened
        return
      }
    } catch QuickServiceError.uncertain {
      // The service may have received the POST. Only a read may follow automatically.
    } catch {
      if !closed { failed(error) }
      return
    }
    if !closed { await resolve(api) }
  }

  func check() async {
    guard !closed, !busy, !editable, let api else { return }
    if case .result(.found) = phase { return }
    busy = true
    defer { busy = false }
    await resolve(api)
  }

  private func resolve(_ api: QuickInputService) async {
    phase = .uncertain
    problem = nil
    do {
      let result = try await api.lookupQuick(projectId: projectId, inputId: inputId)
      guard !closed else { return }
      connected = true
      phase = .result(result)
      if case .found = result {
        text = ""
        attachments = []
      }
    } catch {
      if !closed { failed(error) }
    }
  }

  private func failed(_ error: Error) {
    let failure = error as? QuickServiceError ?? .unavailable
    switch failure {
    case .denied, .unavailable: connected = false
    default: break
    }
    problem = failure.errorDescription
  }

  func discard() {
    closed = true
    sending?.cancel()
    text = ""
    attachments = []
    projects = []
    selected = ""
    problem = nil
  }
}
