import BatonCore
import Foundation
import UserNotifications

/// Bridges `UNUserNotificationCenter` for the menu bar shell (R31.16–R31.18).
/// Falls back cleanly to `.unavailable` when running outside a `.app` bundle (e.g. `swift test`).
final class NotificationManager: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
  private let hasAppBundle: Bool
  private let onOpenTarget: @MainActor (NotificationClickTarget) -> Void

  init(
    hasAppBundle: Bool = Bundle.main.bundleURL.pathExtension == "app",
    onOpenTarget: @escaping @MainActor (NotificationClickTarget) -> Void
  ) {
    self.hasAppBundle = hasAppBundle
    self.onOpenTarget = onOpenTarget
    super.init()
    if hasAppBundle {
      UNUserNotificationCenter.current().delegate = self
    }
  }

  func currentPermission() async -> NotificationPermission {
    guard hasAppBundle else { return .unavailable }
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    return mapAuthorizationStatus(settings.authorizationStatus)
  }

  func requestPermissionIfNeeded() async -> NotificationPermission {
    guard hasAppBundle else { return .unavailable }
    let center = UNUserNotificationCenter.current()
    let settings = await center.notificationSettings()
    if settings.authorizationStatus == .notDetermined {
      do {
        let granted = try await center.requestAuthorization(options: [.alert, .sound])
        return granted ? .authorized : .denied
      } catch {
        return .unavailable
      }
    }
    return mapAuthorizationStatus(settings.authorizationStatus)
  }

  func deliver(_ notice: DesktopNotice) async -> (NoticeReceipt, NotificationPermission) {
    let permission = await requestPermissionIfNeeded()
    guard permission == .authorized else {
      let reason =
        permission == .denied
        ? "notification_permission_denied"
        : "notification_center_unavailable"
      return (NoticeReceipt(channel: "desktop", status: "failed", error: reason), permission)
    }

    let content = UNMutableNotificationContent()
    content.title = sanitizeNotificationText(notice.title, maxLength: 60)
    content.body = sanitizeNotificationText(notice.body, maxLength: 160)
    content.sound = .default
    content.userInfo = notificationUserInfo(for: notice)

    let request = UNNotificationRequest(
      identifier: notice.noticeId, content: content, trigger: nil)
    do {
      try await UNUserNotificationCenter.current().add(request)
      return (NoticeReceipt(channel: "desktop", status: "sent", error: nil), permission)
    } catch {
      return (
        NoticeReceipt(
          channel: "desktop", status: "failed", error: "notification_delivery_failed"),
        permission
      )
    }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .sound])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
      let target = parseNotificationClickTarget(
      from: response.notification.request.content.userInfo)
    {
      let callback = onOpenTarget
      Task { @MainActor in
        callback(target)
      }
    }
    completionHandler()
  }

  private func mapAuthorizationStatus(_ status: UNAuthorizationStatus) -> NotificationPermission {
    switch status {
    case .authorized, .provisional:
      return .authorized
    case .denied:
      return .denied
    case .notDetermined:
      return .notDetermined
    @unknown default:
      return .unknown
    }
  }
}
