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

/// Encodes click-through metadata into `UNNotificationContent.userInfo` (R31.17).
public func notificationUserInfo(for notice: DesktopNotice) -> [String: String] {
  var info: [String: String] = [
    "noticeId": notice.noticeId,
    "projectId": notice.projectId,
    "itemId": notice.itemId,
  ]
  if let taskId = notice.taskId, !taskId.isEmpty {
    info["taskId"] = taskId
  }
  if let target = notice.target, isSafeRelativeTarget(target) {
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
  let target = rawTarget.flatMap { isSafeRelativeTarget($0) ? $0 : nil }
  return NotificationClickTarget(
    projectId: projectId, itemId: itemId, taskId: taskId, target: target)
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
