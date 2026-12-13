import Foundation

public enum NotificationPermission: String, Equatable, Codable, Sendable {
  case unknown
  case notDetermined
  case authorized
  case denied
  case unavailable
}

public struct DesktopNotice: Codable, Equatable, Sendable {
  public var noticeId: String
  public var channel: String
  public var category: String
  public var title: String
  public var body: String
  public var projectId: String
  public var taskId: String?
  public var itemId: String
  public var target: String?

  public init(
    noticeId: String,
    channel: String = "desktop",
    category: String,
    title: String,
    body: String,
    projectId: String,
    taskId: String? = nil,
    itemId: String,
    target: String? = nil
  ) {
    self.noticeId = noticeId
    self.channel = channel
    self.category = category
    self.title = title
    self.body = body
    self.projectId = projectId
    self.taskId = taskId
    self.itemId = itemId
    self.target = target
  }
}

public struct NoticeReceipt: Codable, Equatable, Sendable {
  public var channel: String
  public var status: String
  public var error: String?

  public init(channel: String = "desktop", status: String, error: String? = nil) {
    self.channel = channel
    self.status = status
    self.error = error
  }
}

public struct NotificationClickTarget: Codable, Equatable, Sendable {
  public var projectId: String
  public var itemId: String
  public var taskId: String?
  public var target: String?

  public init(projectId: String, itemId: String, taskId: String? = nil, target: String? = nil) {
    self.projectId = projectId
    self.itemId = itemId
    self.taskId = taskId
    self.target = target
  }
}

/// Shows the "系统通知未开启" menu hint whenever permission is explicitly denied or unavailable (R31.18).
public func shouldShowNotificationWarning(_ permission: NotificationPermission) -> Bool {
  permission == .denied || permission == .unavailable
}

// Only the service can verify the original event. Preserve its exact locator or
// return to the expired-item view, never to the current version of the task.
private func checkedTarget(
  projectId: String, taskId: String?, itemId: String, path: String?, result: Bool
) -> NotificationClickTarget {
  let safe = path.flatMap { isSafeRelativeTarget($0) ? $0 : nil }
  let target = NotificationClickTarget(
    projectId: projectId, itemId: itemId, taskId: taskId, target: safe)
  let parts = safe.flatMap { URLComponents(string: $0) }
  let fields = parts?.queryItems ?? []
  let names = fields.map(\.name)
  func value(_ key: String) -> String? { fields.first { $0.name == key }?.value }
  // Missing or malformed legacy links must not become a task-only exchange.
  // Human acceptance requests carry their own item and needKind.
  let unboundTask = itemId == taskId
    && (names.contains("report") || (value("running") != itemId && value("draft") != itemId))
  guard result || unboundTask || (names.contains("report") && !names.contains("needKind")) else {
    return target
  }
  let expected = Set(["project", "report", "candidate", "specVersion", "resultVersion", "reportVersion"])
  if let taskId, parts?.path == "/", parts?.fragment == nil,
    Set(names) == expected, names.count == expected.count,
    value("project") == projectId, value("report") == taskId, value("candidate") == itemId,
    Int(value("specVersion") ?? "") != nil,
    ["resultVersion", "reportVersion"].allSatisfy({
      value($0)?.wholeMatch(of: #/[a-f0-9]{64}/#) != nil
    })
  { return target }

  let expiredId = "expired:" + itemId
  var fallback = URLComponents()
  fallback.path = "/"
  fallback.queryItems = [
    URLQueryItem(name: "project", value: projectId), URLQueryItem(name: "view", value: "needs"),
    URLQueryItem(name: "itemId", value: expiredId), URLQueryItem(name: "needKind", value: "expired"),
  ]
  return NotificationClickTarget(
    projectId: projectId, itemId: expiredId, taskId: taskId, target: fallback.string)
}

/// Encodes click-through metadata into `UNNotificationContent.userInfo` (R31.17).
public func notificationUserInfo(for notice: DesktopNotice) -> [String: String] {
  let checked = checkedTarget(
    projectId: notice.projectId, taskId: notice.taskId, itemId: notice.itemId,
    path: notice.target, result: notice.category == "completed")
  var info: [String: String] = [
    "noticeId": notice.noticeId,
    "projectId": notice.projectId,
    "itemId": checked.itemId,
  ]
  if let taskId = notice.taskId, !taskId.isEmpty {
    info["taskId"] = taskId
  }
  if let target = checked.target {
    info["target"] = target
  }
  return info
}

/// Extracts click-through metadata from `UNNotificationContent.userInfo` (R31.17).
public func parseNotificationClickTarget(from userInfo: [AnyHashable: Any]) -> NotificationClickTarget?
{
  guard let projectId = userInfo["projectId"] as? String, !projectId.isEmpty,
    let itemId = userInfo["itemId"] as? String, !itemId.isEmpty
  else { return nil }
  let taskId = (userInfo["taskId"] as? String).flatMap { $0.isEmpty ? nil : $0 }
  let rawTarget = userInfo["target"] as? String
  return checkedTarget(
    projectId: projectId, taskId: taskId, itemId: itemId, path: rawTarget,
    result: false)
}

/// Builds the JSON payload for `POST /exchange` (R31.17, R23.8).
public func exchangeRequestBody(
  for target: NotificationClickTarget?, needsYou: Bool = false
) -> [String: String] {
  guard let target else { return needsYou ? ["target": "/?view=needs"] : [:] }
  var body: [String: String] = [
    "projectId": target.projectId,
    "itemId": target.itemId,
  ]
  if let taskId = target.taskId, !taskId.isEmpty {
    body["taskId"] = taskId
  }
  if let path = target.target, isSafeRelativeTarget(path) {
    body["target"] = path
  }
  return body
}

public func isSafeRelativeTarget(_ path: String) -> Bool {
  path.hasPrefix("/") && !path.hasPrefix("//") && !path.contains("\\")
    && !path.unicodeScalars.contains(where: { $0 == "\r" || $0 == "\n" })
}

/// Defense-in-depth sanitizer on the shell side so notifications stay a single safe sentence (R31.16).
public func sanitizeNotificationText(_ text: String, maxLength: Int = 160) -> String {
  let withoutFences = text.replacingOccurrences(
    of: "```[\\s\\S]*?```", with: " ", options: .regularExpression)
  let lines = withoutFences
    .components(separatedBy: .newlines)
    .map { $0.trimmingCharacters(in: .whitespaces) }
    .filter { line in
      guard !line.isEmpty else { return false }
      if line.hasPrefix("diff --git") || line.hasPrefix("@@ ") || line.hasPrefix("--- ")
        || line.hasPrefix("+++ ")
      {
        return false
      }
      return true
    }
  var collapsed = lines.joined(separator: " ")
    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
    .trimmingCharacters(in: .whitespacesAndNewlines)
  // Strip bearer tokens or obvious key prefixes if any slipped through.
  collapsed = collapsed.replacingOccurrences(
    of: "(?i)(bearer\\s+[a-z0-9._\\-]{8,}|sk-[a-z0-9]{12,}|ghp_[a-z0-9]{12,})",
    with: "[REDACTED]",
    options: .regularExpression)
  if collapsed.count > maxLength {
    let idx = collapsed.index(collapsed.startIndex, offsetBy: max(1, maxLength - 1))
    collapsed = String(collapsed[..<idx]).trimmingCharacters(in: .whitespaces) + "…"
  }
  return collapsed
}

/// Deep link into macOS System Settings -> Notifications (R31.18).
public func systemNotificationSettingsURL() -> URL {
  URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!
}
