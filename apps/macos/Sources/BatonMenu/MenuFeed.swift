import BatonCore
import Foundation

/// The SSE cursor acknowledges consumed events. Only a matching ETag can reuse menu counts.
struct MenuFeed {
  private(set) var etag: String?
  private(set) var cursor: String?

  mutating func invalidate(_ status: inout Status, resetCursor: Bool = false) {
    status.clearCounts()
    etag = nil
    if resetCursor { cursor = nil }
  }

  mutating func accept(
    _ data: Data, http: HTTPURLResponse, requested: String?, status: inout Status
  ) throws {
    let received = http.value(forHTTPHeaderField: "ETag")
    switch http.statusCode {
    case 200:
      do {
        status = try JSONDecoder().decode(Status.self, from: data)
        etag = received
      } catch {
        invalidate(&status)
        throw error
      }
    case 304 where requested != nil && requested == etag && received == etag:
      break
    default:
      invalidate(&status)
      throw Failure(
        tr(
          "读取菜单状态失败（HTTP \(http.statusCode)）",
          "Failed to load menu status (HTTP \(http.statusCode))"))
    }
  }

  mutating func consumed(_ id: String?) {
    if let id { cursor = id }
  }
}

/// A lost HTTP receipt or a feed reset can replay a banner already handed to macOS.
/// Keep only recent delivery outcomes in memory, with no project names, links or text.
@MainActor
final class DesktopReceipts {
  private var recent: [String: Task<NoticeReceipt, Never>] = [:]
  private var order: [String] = []

  func receipt(for id: String, deliver: @escaping @MainActor () async -> NoticeReceipt) async -> NoticeReceipt {
    if let pending = recent[id] { return await pending.value }
    // Register before awaiting the system permission dialog or notification center.
    let pending = Task { await deliver() }
    recent[id] = pending
    order.append(id)
    if order.count > 512 { recent.removeValue(forKey: order.removeFirst()) }
    return await pending.value
  }
}
