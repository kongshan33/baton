import Foundation
import Testing

@testable import BatonCore

@Test func notificationWarningVisibility() {
  #expect(shouldShowNotificationWarning(.denied))
  #expect(shouldShowNotificationWarning(.unavailable))
  #expect(!shouldShowNotificationWarning(.authorized))
  #expect(!shouldShowNotificationWarning(.notDetermined))
  #expect(!shouldShowNotificationWarning(.unknown))
}

@Test func notificationUserInfoAndExchangePayloadRoundTrip() {
  let notice = DesktopNotice(
    noticeId: "n-123",
    channel: "desktop",
    category: "needs_you",
    title: "需要你",
    body: "[Beta] 请确认是否扩大修改范围",
    projectId: "proj-2",
    taskId: "task-9",
    itemId: "req-42",
    target: "/?project=proj-2&running=task-9"
  )
  let info = notificationUserInfo(for: notice)
  let parsed = parseNotificationClickTarget(from: info)
  #expect(
    parsed
      == NotificationClickTarget(
        projectId: "proj-2",
        itemId: "req-42",
        taskId: "task-9",
        target: "/?project=proj-2&running=task-9"
      ))
  let body = exchangeRequestBody(for: parsed)
  #expect(body["projectId"] == "proj-2")
  #expect(body["itemId"] == "req-42")
  #expect(body["taskId"] == "task-9")
  #expect(body["target"] == "/?project=proj-2&running=task-9")
  #expect(exchangeRequestBody(for: nil).isEmpty)
  #expect(exchangeRequestBody(for: nil, needsYou: true) == ["target": "/?view=needs"])
}

@Test func unsafeNotificationTargetsAreDropped() {
  for bad in ["/\\evil.com", "https://evil.com/x", "//evil.com/x", "/ok\r\nX-Injected: 1"] {
    #expect(!isSafeRelativeTarget(bad))
    let notice = DesktopNotice(
      noticeId: "n-bad",
      category: "needs_you",
      title: "需要你",
      body: "[Alpha] test",
      projectId: "proj-1",
      itemId: "req-1",
      target: bad
    )
    let info = notificationUserInfo(for: notice)
    #expect(info["target"] == nil)
    let parsed = parseNotificationClickTarget(from: [
      "projectId": "proj-1",
      "itemId": "req-1",
      "target": bad,
    ])
    #expect(parsed?.target == nil)
  }
}

@Test func sanitizeNotificationTextRemovesCodeDiffAndTokens() {
  let raw = """
    [Alpha] Failed with Bearer secret_token_abcdef123456
    ```swift
    let apiKey = "sk-1234567890abcdef"
    ```
    diff --git a/file.swift b/file.swift
    @@ -1,3 +1,3 @@
    Please review the failure.
    """
  let clean = sanitizeNotificationText(raw)
  #expect(!clean.contains("secret_token_abcdef123456"))
  #expect(!clean.contains("sk-1234567890abcdef"))
  #expect(!clean.contains("diff --git"))
  #expect(!clean.contains("@@ -1,3"))
  #expect(clean.contains("Please review the failure."))
  #expect(systemNotificationSettingsURL().scheme == "x-apple.systempreferences")
}

@Test func resultClickCarriesOnlyTheOriginalLocatorAndOldReportsExpire() throws {
  let version = String(repeating: "a", count: 64)
  let report = String(repeating: "b", count: 64)
  let path = "/?project=p&report=t&candidate=c&specVersion=2&resultVersion=\(version)&reportVersion=\(report)"
  var notice = DesktopNotice(
    noticeId: "n", category: "completed", title: "Ready", body: "private text",
    projectId: "p", taskId: "t", itemId: "c", target: path)
  let info = notificationUserInfo(for: notice)
  #expect(!info.values.contains("private text"))
  let body = exchangeRequestBody(for: parseNotificationClickTarget(from: info))
  #expect(body == ["projectId": "p", "taskId": "t", "itemId": "c", "target": path])

  for unsafe in [
    "/?project=p&report=t", path + "&report=t", path + "&code=private",
    path.replacingOccurrences(of: "candidate=c", with: "candidate=new"),
    path.replacingOccurrences(of: "project=p", with: "project=q"),
  ] {
    notice.target = unsafe
    let filtered = notificationUserInfo(for: notice)
    let expired = try #require(parseNotificationClickTarget(from: filtered))
    #expect(expired.target?.contains("needKind=expired") == true)
    #expect(!filtered.values.contains(unsafe))
  }
  for old in ["/?project=p&report=t", "/?project=p", "//invalid.example", "/?report=t&needKind=x"] {
    let legacy = parseNotificationClickTarget(from: [
      "projectId": "p", "itemId": "t", "taskId": "t", "target": old,
    ])
    #expect(legacy?.target?.contains("needKind=expired") == true)
    #expect(legacy?.itemId != "t")
  }
  let running = "/?project=p&running=t"
  let active = parseNotificationClickTarget(from: [
    "projectId": "p", "itemId": "t", "taskId": "t", "target": running,
  ])
  #expect(active?.target == running)

  let gate = "/?project=p&report=t&itemId=task:t&requestId=r&needKind=human_acceptance"
  let request = parseNotificationClickTarget(from: [
    "projectId": "p", "itemId": "task:t", "taskId": "t", "target": gate,
  ])
  #expect(request?.target == gate)
}
