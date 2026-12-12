// Run only against the isolated fixture supplied by web-e2e.test.ts.
// Exercise AppKit and the shipping Swift client without registering a LaunchAgent,
// requesting desktop notification permission or opening a personal browser.
import AppKit
import BatonCore
import Foundation
import UserNotifications

@MainActor
private final class Selection: NSObject {
  var selected = false
  @objc func selectNeeds() { selected = true }
}

@main
struct MenuVisit {
  struct Received: Error { let notice: DesktopNotice }

  @MainActor
  static func main() async throws {
    let args = CommandLine.arguments
    guard args.count == 3 else { throw Failure("Expected a fixture and task") }
    let client = Service(state: URL(fileURLWithPath: args[1]))
    guard let instance = try await client.health(), instance.pid == getppid(),
      instance.protocolVersion == Service.version
    else { throw Failure("Isolated parent service required") }
    let (data, response) = try await client.send(client.request(instance, "menubar/status"))
    let status = try JSONDecoder().decode(Status.self, from: data)
    guard response.statusCode == 200, menuModel(status, loginItem: false).contains(.needsYou),
      iconState(status) == .needsYou
    else { throw Failure("Missing Needs You") }

    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let bar = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    defer { NSStatusBar.system.removeStatusItem(bar) }
    let selection = Selection()
    let menu = NSMenu()
    bar.menu = menu
    let item = menu.addItem(
      withTitle: "需要你（\(status.needsYou)）", action: #selector(Selection.selectNeeds), keyEquivalent: "")
    item.target = selection
    menu.performActionForItem(at: 0)
    guard selection.selected else { throw Failure("Menu action was not received") }

    func visit(_ target: NotificationClickTarget?) async throws -> String {
      let link = try await client.exchange(instance, target: target, needsYou: target == nil)
      let (_, first) = try await client.send(URLRequest(url: link))
      let (_, replay) = try await client.send(URLRequest(url: link))
      guard first.statusCode == 302, replay.statusCode == 401,
        let path = first.value(forHTTPHeaderField: "Location"), path.hasPrefix("/?"),
        !path.contains("code=")
      else { throw Failure("Expected a single-use same-origin redirect") }
      return path
    }

    let home = try await visit(nil)
    do {
      try await client.events(instance, after: nil) { event in
        if case .noticeDeliver(_, let notice) = event, notice.taskId == args[2],
          notice.category == "needs_you"
        { throw Received(notice: notice) }
      }
      throw Failure("Missing desktop event")
    } catch let result as Received {
      let content = UNMutableNotificationContent()
      content.userInfo = notificationUserInfo(for: result.notice)
      let request = UNNotificationRequest(
        identifier: result.notice.noticeId, content: content, trigger: nil)
      guard let target = parseNotificationClickTarget(from: request.content.userInfo)
      else { throw Failure("Missing click target") }
      let path = try await visit(target)
      guard try await visit(target) == path else { throw Failure("Different repeat target") }
      let summary = ["count": String(status.needsYou), "home": home, "path": path]
      FileHandle.standardOutput.write(try JSONEncoder().encode(summary))
    }
  }
}
