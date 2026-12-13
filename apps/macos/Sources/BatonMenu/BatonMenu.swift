import BatonCore
import SwiftUI

@main
struct BatonMenu: App {
  @NSApplicationDelegateAdaptor(Controller.self) private var model
  private var available: Bool { model.available && !model.mismatch }

  private func countText(_ count: Int?) -> String {
    guard let count else { return tr("数量未知", "unknown", locale: model.locale) }
    return tr("\(count) 项", String(count), locale: model.locale)
  }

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
          if available && model.status.activeRuns > 0 {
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
        case .quick:
          Divider()
          QuickMenuItem(shortcut: model.shortcut, action: model.quickInput)
        case .shortcut:
          Button(tr("快捷键设置…", "Shortcut Settings…", locale: model.locale)) {
            model.configureShortcut()
          }
        case .open:
          Button {
            model.perform { try await model.open() }
          } label: {
            Label(tr("打开 Baton", "Open Baton", locale: model.locale), systemImage: "house")
          }.disabled(model.mismatch)
        case .needsYou:
          if let projects = model.status.projectCount(available: available) {
            Text(
              tr(
                "本账号 · \(projects) 个可见项目",
                projects == 1 ? "Account · 1 visible project" : "Account · \(projects) visible projects",
                locale: model.locale))
          }
          let value = countText(model.status.needsYouCount(available: available))
          Button {
            model.perform { try await model.open(needsYou: true) }
          } label: {
            Label(
              tr("需要你决定（\(value)）", "Decisions (\(value))", locale: model.locale),
              systemImage: "tray")
          }
          .disabled(model.mismatch)
        case .acceptance:
          let value = countText(model.status.acceptanceCount(available: available))
          Button {
            model.perform { try await model.open(acceptance: true) }
          } label: {
            Label(
              tr("等你验收（\(value)）", "Awaiting Review (\(value))", locale: model.locale),
              systemImage: "checkmark.circle")
          }
          .disabled(model.mismatch)
          Divider()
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
      Image(nsImage: menuBarIcon(available: available, status: model.status))
    }
  }
}

private struct QuickMenuItem: View {
  @ObservedObject var shortcut: QuickHotKey
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Label(tr("快速委托", "Quick Input") + (shortcut.label.map { "   " + $0 } ?? ""), systemImage: "plus")
    }
    if shortcut.conflict {
      Text(tr("快捷键被占用，请在快捷键设置中更换", "Shortcut unavailable. Choose another in Shortcut Settings."))
    }
  }
}
