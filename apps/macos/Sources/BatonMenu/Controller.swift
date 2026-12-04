import BatonCore
import ServiceManagement
import SwiftUI

@MainActor
final class Controller: ObservableObject {
  @Published var status = Status.stopped
  @Published var message: String?
  @Published var busy = false
  @Published var login = false
  @Published var mismatch = false
  @Published var available = false
  @Published var notificationPermission: NotificationPermission = .unknown
  private let service = Result { try Service() }
  private let agent = SMAppService.agent(plistName: "dev.baton.service.plist")
  private var notifications: NotificationManager?
  private var instance: Instance?
  private var pending: Instance?
  private var quitAfterStop = false
  private var restartAfterStop = false
  private var etag: String?
  private var stream: Task<Void, Never>?
  private var generation = 0
  private var wake: NSObjectProtocol?

  init() {
    if let id = Bundle.main.bundleIdentifier,
      let other = NSRunningApplication.runningApplications(withBundleIdentifier: id)
        .first(where: { $0.processIdentifier < ProcessInfo.processInfo.processIdentifier })
    {
      other.activate(options: [])
      NSApp.terminate(nil)
      return
    }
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
      etag = nil
    }
  }

  private func refresh() async throws {
    generation += 1
    let ticket = generation
    let api = try service.get()
    let current = try await api.health()
    guard ticket == generation else { throw CancellationError() }
    login = SMAppService.mainApp.status == .enabled
    if let previous = pending ?? instance, current == nil,
      agent.status == .enabled || pending != nil
    {
      guard api.stoppedCleanly(previous) else {
        throw Failure("服务已断开，等待服务恢复或停写与退出回执")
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
    if pending != nil && current != pending { throw Failure("等待原服务的停写与退出回执") }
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
      throw Failure("协议不一致（菜单栏 \(client)，服务 \(server)），请升级或重启服务")
    }
    var req = try api.request(current, "menubar/status")
    req.setValue(etag, forHTTPHeaderField: "If-None-Match")
    let (data, http) = try await api.send(req)
    guard ticket == generation else { throw CancellationError() }
    switch http.statusCode {
    case 200:
      status = try JSONDecoder().decode(Status.self, from: data)
      etag = http.value(forHTTPHeaderField: "ETag")
    case 304 where etag != nil: break
    default: throw Failure("读取菜单状态失败（HTTP \(http.statusCode)）")
    }
    available = true
    message = nil
    if status.draining { pending = current }
    if let mgr = notifications {
      notificationPermission = await mgr.currentPermission()
    }
    if stream == nil {
      stream = Task {
        var cursor: String?
        var retrySeconds = 1
        while !Task.isCancelled {
          do {
            try await api.events(current, after: cursor) { event in
              try Task.checkCancellation()
              guard self.instance == current, !self.busy else { throw CancellationError() }
              switch event {
              case .reset:
                self.etag = nil
                try await self.refresh()
                cursor = nil
                retrySeconds = 1
              case .status(let id):
                try await self.refresh()
                cursor = id
                retrySeconds = 1
              case .noticeDeliver(let id, let notice):
                if let mgr = self.notifications {
                  let (receipt, permission) = await mgr.deliver(notice)
                  self.notificationPermission = permission
                  try? await api.reportReceipt(current, noticeId: notice.noticeId, receipt: receipt)
                }
                cursor = id
                retrySeconds = 1
              }
            }
          } catch { /* Reconnect from the last successfully refreshed event. */  }
          guard !Task.isCancelled else { return }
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
      available = false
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
      guard pending == nil else { throw Failure("等待停写确认") }
      if agent.status == .requiresApproval { throw Failure("请在系统设置的登录项中允许 Baton") }
      if agent.status == .enabled {
        // launchd may retain a normally exited job until it is unregistered.
        throw Failure("托管服务尚未就绪，请检查服务日志与停止回执")
      }
      try agent.register()
      let deadline = ContinuousClock.now + .seconds(15)
      var healthy = false
      while ContinuousClock.now < deadline {
        if (try? await api.health()) != nil {
          healthy = true
          break
        }
        if agent.status == .requiresApproval { throw Failure("请在系统设置的登录项中允许 Baton") }
        try await Task.sleep(for: .milliseconds(200))
      }
      guard healthy else { throw Failure("15 秒内未发现健康服务，请检查 Baton 日志") }
    }
    try await refresh()
  }

  func open(target: NotificationClickTarget? = nil) async throws {
    try await start()
    let api = try service.get()
    guard let instance, !mismatch else { throw Failure("服务不可用") }
    let payload = exchangeRequestBody(for: target)
    let (data, http) = try await api.send(api.request(instance, "exchange", body: payload))
    struct Exchange: Decodable { let url: URL }
    guard http.statusCode == 200,
      let url = try? JSONDecoder().decode(Exchange.self, from: data).url,
      url.scheme == "http", url.host == "127.0.0.1", url.port == instance.url.port,
      url.user == nil, url.password == nil, url.path == "/open", NSWorkspace.shared.open(url)
    else { throw Failure("无法打开 Baton") }
  }

  func openNotificationSettings() {
    _ = NSWorkspace.shared.open(systemNotificationSettingsURL())
  }

  private func confirmed(_ count: Int) -> Bool {
    let alert = NSAlert()
    alert.messageText = "取消 \(count) 个活动执行并停止服务？"
    alert.informativeText = "Baton 会等待执行者确认停写。"
    alert.addButton(withTitle: "返回")
    alert.addButton(withTitle: "取消执行并停止")
    NSApp.activate(ignoringOtherApps: true)
    return alert.runModal() == .alertSecondButtonReturn
  }

  func stop(quit: Bool = false, restart: Bool = false) async throws {
    let api = try service.get()
    if !restart { try await refresh() }
    guard let current = instance else {
      if quit && pending == nil {
        if agent.status == .enabled { throw Failure("服务仍由系统托管，等待停止回执") }
        NSApp.terminate(nil)
      }
      return
    }
    guard try await api.health() == current else { throw Failure("服务实例已变化") }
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
      guard http.statusCode == 202 else { throw Failure("服务拒绝停止（HTTP \(http.statusCode)）") }
      pending = current
    }
    quitAfterStop = quit
    restartAfterStop = restart
    message = "正在排空，等待执行者停写…"
    let deadline = ContinuousClock.now + .seconds(30)
    while !api.stoppedCleanly(current) {
      guard ContinuousClock.now < deadline else { throw Failure("仍在排空，等待停写与服务退出确认") }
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
    if SMAppService.mainApp.status == .requiresApproval { throw Failure("请在系统设置中允许开机自启") }
  }
}
