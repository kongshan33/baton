import BatonCore
import SwiftUI

@main
struct BatonMenu: App {
  @StateObject private var model = Controller()
  private var statusText: String {
    if let message = model.message { return message }
    if !model.available { return "正在检查服务…" }
    if model.status.draining { return "正在排空，等待停写确认" }
    if model.status.running { return "服务运行中 · \(model.status.activeRuns) 个活动执行" }
    return "服务已停止"
  }

  var body: some Scene {
    MenuBarExtra {
      ForEach(menuModel(model.status, loginItem: model.login), id: \.self) { item in
        switch item {
        case .status:
          Text(statusText)
          if model.status.activeRuns > 0 { Text("休眠期间任务暂停") }
          if shouldShowNotificationWarning(model.notificationPermission) {
            Text("系统通知未开启")
            Button("打开系统设置") { model.openNotificationSettings() }
          }
          if model.mismatch {
            Button("重启服务") { model.perform { try await model.stop(restart: true) } }
          }
        case .open:
          Button("打开 Baton") { model.perform { try await model.open() } }.disabled(model.mismatch)
        case .needsYou:
          Button("需要你（\(model.status.needsYou)）") { model.perform { try await model.open() } }
            .disabled(model.mismatch)
        case .start:
          Button("启动服务") { model.perform { try await model.start() } }.disabled(model.mismatch)
        case .stop:
          Button("停止服务") { model.perform { try await model.stop() } }.disabled(model.mismatch)
        case .login(let enabled):
          Toggle(
            "开机自启",
            isOn: Binding(
              get: { enabled }, set: { _ in model.perform { try await model.toggleLogin() } }))
        case .quit:
          Button("退出 Baton") { model.perform { try await model.stop(quit: true) } }.disabled(
            model.mismatch)
        }
      }.disabled(model.busy)
    } label: {
      Image(nsImage: menuBarIcon(available: model.available, status: model.status))
    }
  }
}
