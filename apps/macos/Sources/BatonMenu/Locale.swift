import Foundation

enum AppLocale: String, CaseIterable {
  case zhCN = "zh-CN"
  case en = "en"

  static let storageKey = "baton.locale"

  var nativeLabel: String {
    switch self {
    case .zhCN: return "简体中文"
    case .en: return "English"
    }
  }

  static func current() -> AppLocale {
    if let raw = UserDefaults.standard.string(forKey: storageKey),
      let parsed = AppLocale(rawValue: raw)
    {
      return parsed
    }
    return .zhCN
  }

  func save() {
    UserDefaults.standard.set(rawValue, forKey: Self.storageKey)
  }
}

func tr(_ zh: String, _ en: String, locale: AppLocale? = nil) -> String {
  let active = locale ?? AppLocale.current()
  return active == .en ? en : zh
}
