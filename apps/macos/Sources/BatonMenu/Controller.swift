import BatonCore
import ServiceManagement
import SwiftUI

@MainActor
final class Controller: NSObject, ObservableObject, NSApplicationDelegate {
  @Published var status = Status.stopped
  @Published var message: String?
  @Published var busy = false
  @Published var login = false
  @Published var mismatch = false
  @Published var available = false
  @Published var notificationPermission: NotificationPermission = .unknown
  @Published var locale: AppLocale = AppLocale.current()
  private let service = Result { try Service() }
  let shortcut = QuickHotKey()
  private let panels = QuickPanels()
  private let agent = SMAppService.agent(plistName: "dev.baton.service.plist")
  private var notifications: NotificationManager?
  private var instance: Instance?
  private var pending: Instance?
  private var quitAfterStop = false
  private var restartAfterStop = false
  private var feed = MenuFeed()
  private let receipts = DesktopReceipts()
  private var stream: Task<Void, Never>?
  private var generation = 0
  private var wake: NSObjectProtocol?

  func applicationDidFinishLaunching(_ notification: Notification) {
    if let id = Bundle.main.bundleIdentifier,
      let other = NSRunningApplication.runningApplications(withBundleIdentifier: id)
        .first(where: { $0.processIdentifier < ProcessInfo.processInfo.processIdentifier })
    {
      other.activate(options: [])
      NSApp.terminate(nil)
      return
    }
    shortcut.start { [weak self] in self?.quickInput() }
    if let data = UserDefaults.standard.data(forKey: "lastServiceInstance") {
      instance = try? JSONDecoder().decode(Instance.self, from: data)
    }
    login = SMAppService.mainApp.status == .enabled
    notifications = NotificationManager { [weak self] target in
      self?.perform {
        try await self?.open(target: target)
      }
    }
    wake = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didWakeNotification,
      object: nil, queue: .main
    ) { [weak self] _ in Task { @MainActor in await self?.backgroundRefresh() } }
    Task {
      if let mgr = notifications {
        notificationPermission = await mgr.currentPermission()
      }
      await backgroundRefresh()
      if login && available && instance == nil && pending == nil {
        perform { try await self.start() }
      }
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(60))
        await backgroundRefresh()
      }
    }
  }

  func quickInput() {
    panels.showInput(api: try? service.get())
  }

  func configureShortcut() {
    panels.showSettings(shortcut)
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    panels.closeInput() ? .terminateNow : .terminateCancel
  }

  func setLocale(_ next: AppLocale) {
    locale = next
    next.save()
  }

  private func bind(_ next: Instance?) {
    if instance != next {
      instance = next
      if let next, let data = try? JSONEncoder().encode(next) {
        UserDefaults.standard.set(data, forKey: "lastServiceInstance")
      } else {
        UserDefaults.standard.removeObject(forKey: "lastServiceInstance")
      }
      stream?.cancel()
      stream = nil
      invalidateMenu(resetCursor: true)
    }
  }

  private func invalidateMenu(resetCursor: Bool = false) {
    available = false
    feed.invalidate(&status, resetCursor: resetCursor)
  }

  private func refresh() async throws {
    generation += 1
    let ticket = generation
    do {
      try await refresh(ticket: ticket)
    } catch {
      if ticket == generation { invalidateMenu() }
      throw error
    }
  }

  private func refresh(ticket: Int) async throws {
    let api = try service.get()
    let current = try await api.health()
    guard ticket == generation else { throw CancellationError() }
    login = SMAppService.mainApp.status == .enabled
    if let previous = pending ?? instance, current == nil,
      agent.status == .enabled || pending != nil
    {
      guard api.stoppedCleanly(previous) else {
        throw Failure(
          tr(
            "服务已断开，等待服务恢复或停写与退出回执",
            "Service disconnected; waiting for recovery or clean stop receipt",
            locale: locale))
      }
      if agent.status == .enabled { try await agent.unregister() }
      pending = nil
      bind(nil)
      if quitAfterStop {
        NSApp.terminate(nil)
        return
      }
      if restartAfterStop {
        restartAfterStop = false
        try await start()
        return
      }
    }
    if pending != nil && current != pending {
      throw Failure(
        tr(
          "等待原服务的停写与退出回执",
          "Waiting for write-stop and exit receipt from the previous service",
          locale: locale))
    }
    bind(current)
    mismatch = false
    guard let current else {
      status = .stopped
      available = true
      message = nil
      return
    }
    if case let .mismatch(client, server) = versionCheck(Service.version, current.protocolVersion) {
      mismatch = true
      throw Failure(
        tr(
          "协议不一致（菜单栏 \(client)，服务 \(server)），请升级或重启服务",
          "Protocol mismatch (menu bar \(client), service \(server)); upgrade or restart the service",
          locale: locale))
    }
    var req = try api.request(current, "menubar/status")
    let requested = feed.etag
    req.setValue(requested, forHTTPHeaderField: "If-None-Match")
    let (data, http) = try await api.send(req)
    guard ticket == generation else { throw CancellationError() }
    try feed.accept(data, http: http, requested: requested, status: &status)
    available = true
    message = nil
    if status.draining { pending = current }
    if let mgr = notifications {
      notificationPermission = await mgr.currentPermission()
    }
    guard ticket == generation, instance == current else { throw CancellationError() }
    if stream == nil {
      stream = Task {
        var retrySeconds = 1
        while !Task.isCancelled {
          do {
            try await api.events(current, after: feed.cursor) { event in
              try Task.checkCancellation()
              guard self.instance == current, !self.busy else { throw CancellationError() }
              switch event {
              case .reset:
                // A 410 also expires the old cursor if this first full read fails.
                self.invalidateMenu(resetCursor: true)
                try await self.refresh()
              case .status(let id):
                try await self.refresh()
                guard self.instance == current else { throw CancellationError() }
                self.feed.consumed(id)
              case .noticeDeliver(let id, let notice):
                if let mgr = self.notifications {
                  let receipt = await self.receipts.receipt(for: notice.noticeId) {
                    let (receipt, permission) = await mgr.deliver(notice)
                    self.notificationPermission = permission
                    return receipt
                  }
                  try Task.checkCancellation()
                  try await api.reportReceipt(current, noticeId: notice.noticeId, receipt: receipt)
                }
                guard self.instance == current else { throw CancellationError() }
                self.feed.consumed(id)
              }
              retrySeconds = 1
            }
          } catch is CancellationError {
            // Another menu action can interrupt a stream refresh.
          } catch {
            guard !Task.isCancelled, instance == current else { return }
            invalidateMenu()
          }
          guard !Task.isCancelled, instance == current else { return }
          await backgroundRefresh()
          try? await Task.sleep(for: .seconds(retrySeconds))
          retrySeconds = min(retrySeconds * 2, 60)
        }
      }
    }
  }

  private func backgroundRefresh() async {
    guard !busy else { return }
    do { try await refresh() } catch is CancellationError {} catch {
      message = error.localizedDescription
    }
  }

  func perform(_ action: @escaping () async throws -> Void) {
    guard !busy else { return }
    generation += 1
    busy = true
    Task {
      defer { busy = false }
      do { try await action() } catch { message = error.localizedDescription }
    }
  }

  func start() async throws {
    let api = try service.get()
    if try await api.health() == nil {
      guard pending == nil else {
        throw Failure(tr("等待停写确认", "Waiting for write-stop confirmation", locale: locale))
      }
      if agent.status == .requiresApproval {
        throw Failure(
          tr(
            "请在系统设置的登录项中允许 Baton",
            "Allow Baton in System Settings → Login Items",
            locale: locale))
      }
      if agent.status == .enabled {
        // launchd may retain a normally exited job until it is unregistered.
        throw Failure(
          tr(
            "托管服务尚未就绪，请检查服务日志与停止回执",
            "Managed service is not ready; check service logs and stop receipt",
            locale: locale))
      }
      try agent.register()
      let deadline = ContinuousClock.now + .seconds(15)
      var healthy = false
      while ContinuousClock.now < deadline {
        if (try? await api.health()) != nil {
          healthy = true
          break
        }
        if agent.status == .requiresApproval {
          throw Failure(
            tr(
              "请在系统设置的登录项中允许 Baton",
              "Allow Baton in System Settings → Login Items",
              locale: locale))
        }
        try await Task.sleep(for: .milliseconds(200))
      }
      guard healthy else {
        throw Failure(
          tr(
            "15 秒内未发现健康服务，请检查 Baton 日志",
            "No healthy service detected within 15s; check Baton logs",
            locale: locale))
      }
    }
    try await refresh()
  }

  func open(
    target: NotificationClickTarget? = nil, needsYou: Bool = false, acceptance: Bool = false
  ) async throws {
    try await start()
    let api = try service.get()
    guard let instance, !mismatch else {
      throw Failure(tr("服务不可用", "Service unavailable", locale: locale))
    }
    let project = acceptance ? status.singleReviewProject(available: available) : nil
    let url = try await api.exchange(
      instance, target: target, needsYou: needsYou, reviewProject: project)
    guard NSWorkspace.shared.open(url) else {
      throw Failure(tr("无法打开 Baton", "Unable to open Baton", locale: locale))
    }
  }

  func openNotificationSettings() {
    _ = NSWorkspace.shared.open(systemNotificationSettingsURL())
  }

  private func confirmed(_ count: Int) -> Bool {
    let alert = NSAlert()
    alert.messageText = tr(
      "取消 \(count) 个活动执行并停止服务？",
      "Cancel \(count) active run(s) and stop service?",
      locale: locale)
    alert.informativeText = tr(
      "Baton 会等待执行者确认停写。",
      "Baton will wait for workers to confirm writes have stopped.",
      locale: locale)
    alert.addButton(withTitle: tr("返回", "Back", locale: locale))
    alert.addButton(withTitle: tr("取消执行并停止", "Cancel Runs & Stop", locale: locale))
    NSApp.activate(ignoringOtherApps: true)
    return alert.runModal() == .alertSecondButtonReturn
  }

  func stop(quit: Bool = false, restart: Bool = false) async throws {
    if quit && !panels.closeInput() { return }
    let api = try service.get()
    if !restart { try await refresh() }
    guard let current = instance else {
      if quit && pending == nil {
        if agent.status == .enabled {
          throw Failure(
            tr(
              "服务仍由系统托管，等待停止回执",
              "Service is still managed by the system; waiting for stop receipt",
              locale: locale))
        }
        NSApp.terminate(nil)
      }
      return
    }
    guard try await api.health() == current else {
      throw Failure(tr("服务实例已变化", "Service instance changed", locale: locale))
    }
    if pending == nil {
      guard
        let cancel = cancellationFlag(
          activeRuns: restart ? 0 : status.activeRuns, confirm: confirmed)
      else { return }
      func requestStop(_ cancel: Bool) async throws -> (Data, HTTPURLResponse) {
        try await api.send(api.request(current, "stop", body: ["cancelRunning": cancel]))
      }
      var (data, http) = try await requestStop(cancel)
      if http.statusCode == 409 {
        struct Conflict: Decodable { let activeExecutions: Int }
        let count = try JSONDecoder().decode(Conflict.self, from: data).activeExecutions
        guard count > 0, let accepted = cancellationFlag(activeRuns: count, confirm: confirmed)
        else { return }
        (_, http) = try await requestStop(accepted)
      }
      guard http.statusCode == 202 else {
        throw Failure(
          tr(
            "服务拒绝停止（HTTP \(http.statusCode)）",
            "Service refused stop (HTTP \(http.statusCode))",
            locale: locale))
      }
      pending = current
    }
    quitAfterStop = quit
    restartAfterStop = restart
    message = tr("正在排空，等待执行者停写…", "Draining, waiting for workers to stop…", locale: locale)
    let deadline = ContinuousClock.now + .seconds(30)
    while !api.stoppedCleanly(current) {
      guard ContinuousClock.now < deadline else {
        throw Failure(
          tr(
            "仍在排空，等待停写与服务退出确认",
            "Still draining; awaiting write-stop and exit confirmation",
            locale: locale))
      }
      try await Task.sleep(for: .milliseconds(250))
    }
    if agent.status == .enabled { try await agent.unregister() }
    pending = nil
    quitAfterStop = false
    restartAfterStop = false
    bind(nil)
    try await refresh()
    if restart { try await start() }
    if quit { NSApp.terminate(nil) }
  }

  func toggleLogin() async throws {
    if SMAppService.mainApp.status == .enabled {
      try await SMAppService.mainApp.unregister()
    } else {
      try SMAppService.mainApp.register()
    }
    login = SMAppService.mainApp.status == .enabled
    if SMAppService.mainApp.status == .requiresApproval {
      throw Failure(
        tr(
          "请在系统设置中允许开机自启",
          "Allow launch at login in System Settings",
          locale: locale))
    }
  }
}
