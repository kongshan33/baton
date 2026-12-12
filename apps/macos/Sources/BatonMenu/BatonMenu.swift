import BatonCore
import SwiftUI

@main
struct BatonMenu: App {
  @StateObject private var model = Controller()
  private var statusText: String {
    if let message = model.message { return message }
    if !model.available { return tr("正在检查服务…", "Checking service…", locale: model.locale) }
    if model.status.draining {
      return tr("正在排空，等待停写确认", "Draining, awaiting write-stop confirmation", locale: model.locale)
    }
    if model.status.running {
      return tr(
        "服务运行中 · \(model.status.activeRuns) 个活动执行",
        "Service running · \(model.status.activeRuns) active run(s)",
        locale: model.locale)
    }
    return tr("服务已停止", "Service stopped", locale: model.locale)
  }

  var body: some Scene {
    MenuBarExtra {
      ForEach(menuModel(model.status, loginItem: model.login), id: \.self) { item in
        switch item {
        case .status:
          Text(statusText)
          if model.status.activeRuns > 0 {
            Text(tr("休眠期间任务暂停", "Tasks pause during sleep", locale: model.locale))
          }
          if shouldShowNotificationWarning(model.notificationPermission) {
            Text(tr("系统通知未开启", "System notifications are off", locale: model.locale))
            Button(tr("打开系统设置", "Open System Settings", locale: model.locale)) {
              model.openNotificationSettings()
            }
          }
          if model.mismatch {
            Button(tr("重启服务", "Restart Service", locale: model.locale)) {
              model.perform { try await model.stop(restart: true) }
            }
          }
        case .open:
          Button(tr("打开 Baton", "Open Baton", locale: model.locale)) {
            model.perform { try await model.open() }
          }.disabled(model.mismatch)
        case .needsYou:
          Button(
            tr(
              "需要你（\(model.status.needsYou)）",
              "Needs You (\(model.status.needsYou))",
              locale: model.locale)
          ) { model.perform { try await model.open(needsYou: true) } }
          .disabled(model.mismatch)
        case .start:
          Button(tr("启动服务", "Start Service", locale: model.locale)) {
            model.perform { try await model.start() }
          }.disabled(model.mismatch)
        case .stop:
          Button(tr("停止服务", "Stop Service", locale: model.locale)) {
            model.perform { try await model.stop() }
          }.disabled(model.mismatch)
        case .login(let enabled):
          Toggle(
            tr("开机自启", "Launch at Login", locale: model.locale),
            isOn: Binding(
              get: { enabled }, set: { _ in model.perform { try await model.toggleLogin() } }))
        case .quit:
          Menu(tr("语言 / Language", "Language / 语言", locale: model.locale)) {
            ForEach(AppLocale.allCases, id: \.self) { option in
              Button {
                model.setLocale(option)
              } label: {
                if model.locale == option {
                  Text("✓ \(option.nativeLabel)")
                } else {
                  Text(option.nativeLabel)
                }
              }
            }
          }
          Button(tr("退出 Baton", "Quit Baton", locale: model.locale)) {
            model.perform { try await model.stop(quit: true) }
          }.disabled(model.mismatch)
        }
      }.disabled(model.busy)
    } label: {
      Image(nsImage: menuBarIcon(available: model.available, status: model.status))
    }
  }
}
