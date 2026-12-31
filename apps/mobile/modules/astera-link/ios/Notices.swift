import ExpoModulesCore
import UIKit
import UserNotifications

/// What the person is told of while the app is not on the screen, and what of it they press (Mobile M4 design §6).
final class Notices: NSObject, UNUserNotificationCenterDelegate {
  static let shared = Notices()
  private let center = UNUserNotificationCenter.current()
  /// Those the system has not taken yet: an app that is stopped before it did has told nobody.
  private let going = DispatchGroup()
  private let queue = DispatchQueue(label: "run.astera.notices")
  /// What the person lets the app do, as it was last read. Everything below that changes is only touched in `queue`.
  private var known: String?
  private var changed: (() -> Void)?

  func hear(_ then: (() -> Void)?) { queue.sync { changed = then } }

  /// The system answers this later than the app asks: the first time is waited for.
  func state() -> String { queue.sync { known } ?? waited("off") { self.look($0) } }

  /// Reads it anew: the person changes it outside the app.
  func look(_ then: @escaping (String) -> Void = { _ in }) {
    center.getNotificationSettings { settings in
      let now: String
      switch settings.authorizationStatus {
      case .notDetermined: now = "ask"
      case .denied: now = "off"
      default: now = "on"
      }
      let told: (() -> Void)? = self.queue.sync {
        defer { self.known = now }
        return self.known == nil || self.known == now ? nil : self.changed
      }
      then(now)
      told?()
    }
  }

  func ask(_ then: @escaping (Bool) -> Void) {
    center.requestAuthorization(options: [.alert, .sound]) { ok, _ in self.look { _ in then(ok) } }
  }

  func settings() {
    DispatchQueue.main.async {
      if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
    }
  }

  func show(_ n: Notice) {
    let content = UNMutableNotificationContent()
    content.title = n.title
    content.body = n.text
    content.sound = .default
    content.userInfo = ["link": n.link]
    going.enter()
    center.add(UNNotificationRequest(identifier: n.key, content: content, trigger: nil)) { _ in self.going.leave() }
  }

  func drop(_ keys: [String]) {
    center.removePendingNotificationRequests(withIdentifiers: keys)
    center.removeDeliveredNotifications(withIdentifiers: keys)
  }

  func keys() -> [String] {
    waited([]) { then in self.center.getDeliveredNotifications { then($0.map { $0.request.identifier }) } }
  }

  /// Once the system has all that were shown.
  func shown(_ then: @escaping () -> Void) { going.notify(queue: queue, execute: then) }

  /// The app says it itself while a person sees it (src/ui/News.tsx), and asks for no notice then: this one is over its lock.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .list, .sound])
  }

  /// Opened as a link of the app's own: the way there is the same whether the app was at work or is only starting.
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    let link = response.notification.request.content.userInfo["link"] as? String
    DispatchQueue.main.async {
      if let url = link.flatMap({ URL(string: $0) }) { UIApplication.shared.open(url) }
      done()
    }
  }

  /// JavaScript asks at once, and the system answers on a thread of its own.
  private func waited<T>(_ otherwise: T, _ ask: (@escaping (T) -> Void) -> Void) -> T {
    let come = DispatchSemaphore(value: 0)
    let answer = Answer(otherwise)
    ask { value in
      answer.value = value
      come.signal()
    }
    return come.wait(timeout: .now() + 1) == .success ? answer.value : otherwise
  }
}

private final class Answer<T> {
  var value: T
  init(_ value: T) { self.value = value }
}

struct Notice: Record {
  @Field var key: String = ""
  @Field var title: String = ""
  @Field var text: String = ""
  @Field var link: String = ""
}
