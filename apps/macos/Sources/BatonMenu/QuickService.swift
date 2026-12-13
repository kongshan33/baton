import BatonCore
import Foundation

struct QuickProject: Identifiable, Equatable {
  let id: String
  let name: String
}

// The wire limits are JavaScript String.length, measured in UTF-16 code units.
private func validText(_ text: String, limit: Int) -> Bool {
  text.utf16.count <= limit && !text.contains("\0")
    && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
}

private func validInputID(_ id: String) -> Bool {
  id.utf8.count == 42 && id.hasPrefix("quick:") && UUID(uuidString: String(id.dropFirst(6))) != nil
}

struct QuickAttachment: Codable, Equatable {
  let name: String
  let text: String

  var isValid: Bool {
    validText(name, limit: 128)
      && name.rangeOfCharacter(from: CharacterSet(charactersIn: "\\/\r\n")) == nil
      && validText(text, limit: 12_000)
  }
}

struct QuickPrefill: Encodable, Equatable {
  let projectId: String
  let inputId: String
  let intent: String
  let goal: String
  let attachments: [QuickAttachment]

  var isValid: Bool {
    validText(projectId, limit: 200) && validInputID(inputId) && intent == "complete"
      && validText(goal, limit: 32_000) && attachments.count <= 4
      && attachments.allSatisfy(\.isValid)
  }
}

enum QuickLookup: Equatable {
  case found(taskId: String, shortId: String, state: String)
  case pending
  case missing
}

enum QuickServiceError: LocalizedError, Equatable {
  case unavailable, invalid, tooLarge, denied, busy, uncertain

  var errorDescription: String? {
    switch self {
    case .unavailable:
      return tr("快速输入暂不可用，请检查本机服务和版本", "Check the local service and version for Quick Input")
    case .invalid:
      return tr(
        "请检查目标与附件的内容和长度，移除敏感信息", "Check the goal and attachment limits and remove sensitive data")
    case .tooLarge:
      return tr(
        "请求超过 256 KiB，请缩短目标或移除附件", "Request exceeds 256 KiB. Shorten the goal or remove attachments"
      )
    case .denied:
      return tr("请检查本机用户凭据和项目权限", "Check the local user credential and project access")
    case .busy:
      return tr("等待取出的预填过多，请稍后再试", "Too many pending drafts. Try again later")
    case .uncertain:
      return tr("无法确认发送结果，请查询原输入", "Delivery is uncertain. Check the original input")
    }
  }
}

extension Service {
  static let prefillVersion = 1

  // Check a fresh, unauthenticated health response before reading the local credential.
  private func quickRequest<Body: Encodable>(_ path: String, _ body: Body) async throws
    -> (Instance, URLRequest)
  {
    guard let instance = try? await health(requireQuickInput: true) else {
      throw QuickServiceError.unavailable
    }
    try Task.checkCancellation()
    guard let request = try? request(instance, path, body: body) else {
      if (try? recorded()) != instance { throw QuickServiceError.unavailable }
      throw QuickServiceError.denied
    }
    return (instance, request)
  }

  private func quickRead<Result: Decodable>(_ method: String, _ params: [String: String])
    async throws
    -> Result
  {
    let (instance, request) = try await quickRequest(
      "api", QuickRead(method: method, params: params))
    guard let (data, http) = try? await send(request), (try? recorded()) == instance else {
      throw QuickServiceError.unavailable
    }
    if [401, 403].contains(http.statusCode) { throw QuickServiceError.denied }
    guard http.statusCode == 200, let result = try? JSONDecoder().decode(Result.self, from: data)
    else { throw QuickServiceError.unavailable }
    return result
  }

  func quickProjects() async throws -> [QuickProject] {
    struct Project: Decodable {
      let id: String
      let name: String
      let lifecycle: String
    }
    let projects: [Project] = try await quickRead("projects_list", [:])
    return projects.filter { $0.lifecycle == "active" }.map {
      QuickProject(id: $0.id, name: $0.name)
    }
  }

  func exchangeQuick(_ prefill: QuickPrefill) async throws -> URL {
    guard prefill.isValid else { throw QuickServiceError.invalid }
    struct Envelope: Encodable {
      let protocolVersion = Service.version
      let draftPrefillVersion = Service.prefillVersion
      let prefill: QuickPrefill
    }
    let (instance, request) = try await quickRequest("exchange", Envelope(prefill: prefill))
    guard let size = request.httpBody?.count, size <= 262_144 else {
      throw QuickServiceError.tooLarge
    }
    try Task.checkCancellation()

    // Once the POST has left, only a definite refusal can safely return to editing.
    // A timeout or an unusable link must be reconciled by the original input ID.
    guard let (data, http) = try? await send(request), (try? recorded()) == instance else {
      throw QuickServiceError.uncertain
    }
    switch http.statusCode {
    case 200:
      struct Link: Decodable {
        let url: String
        let expiresAt: Double
      }
      let prefix = instance.url.absoluteString + "/open?code="
      guard let link = try? JSONDecoder().decode(Link.self, from: data),
        link.expiresAt > Date.now.timeIntervalSince1970 * 1000,
        link.url.hasPrefix(prefix),
        link.url.dropFirst(prefix.count).wholeMatch(of: #/[A-Za-z0-9_-]{43}/#) != nil,
        let url = URL(string: link.url)
      else { throw QuickServiceError.uncertain }
      return url
    case 400: throw QuickServiceError.invalid
    case 401, 403: throw QuickServiceError.denied
    case 404: throw QuickServiceError.unavailable
    case 409:
      struct Rejection: Decodable { let code: String }
      let code = try? JSONDecoder().decode(Rejection.self, from: data).code
      if code == "draft_protocol_mismatch" || code == "intent_unavailable" {
        throw QuickServiceError.unavailable
      }
      throw QuickServiceError.uncertain
    case 413: throw QuickServiceError.tooLarge
    case 429: throw QuickServiceError.busy
    default: throw QuickServiceError.uncertain
    }
  }

  func lookupQuick(projectId: String, inputId: String) async throws -> QuickLookup {
    struct Progress: Decodable {
      struct Handoff: Decodable {
        let projectId: String
        let taskId: String
        let shortId: String
        let state: String
      }
      let found: Bool
      let pending: Bool?
      let handoff: Handoff?
    }
    guard validText(projectId, limit: 200), validInputID(inputId) else {
      throw QuickServiceError.invalid
    }
    let reply: Progress = try await quickRead(
      "baton_task_status", ["projectId": projectId, "inputId": inputId, "source": "quick"])
    if !reply.found, let pending = reply.pending, reply.handoff == nil {
      return pending ? .pending : .missing
    }
    guard reply.found, reply.pending == nil, let handoff = reply.handoff,
      handoff.projectId == projectId,
      handoff.taskId.wholeMatch(of: #/[A-Za-z0-9_-]{1,200}/#) != nil,
      handoff.shortId.wholeMatch(of: #/[0-9A-F]{4}/#) != nil,
      handoff.state.wholeMatch(of: #/[A-Z][A-Z_0-9]{0,63}/#) != nil
    else { throw QuickServiceError.unavailable }
    return .found(taskId: handoff.taskId, shortId: handoff.shortId, state: handoff.state)
  }
}

private struct QuickRead: Encodable {
  let method: String
  let params: [String: String]
}
