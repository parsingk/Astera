import BackgroundTasks
import UIKit

/// iOS starts the app now and then while it is closed, for half a minute, and says neither when nor whether (Mobile M4 design
/// §6). What it does then is JavaScript's (`createLooking`, src/lib/notices.ts).
final class Wake {
  static let shared = Wake()
  /// app.config.ts permits it.
  static let id = "run.astera.app.look"
  /// No sooner than this after the last one.
  private static let apart: TimeInterval = 15 * 60
  /// A scene that comes starts React Native itself, a fifth of a second after the app. None may come.
  private static let alone: TimeInterval = 1

  private let queue = DispatchQueue(label: "run.astera.wake")
  /// Everything below that changes is only touched in `queue`.
  private var task: BGTask?
  private var name: String?
  private var woken: (() -> Void)?
  private var may = "on"

  /// Before the launch ends, and once: iOS stops an app that does it later.
  func register() {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: Wake.id, using: queue) { [weak self] in self?.begin($0) }
  }

  func hear(_ then: (() -> Void)?) { queue.sync { woken = then } }

  /// The look that waits for its end.
  func looking() -> String? { queue.sync { name } }

  func want(_ on: Bool) { queue.async { on ? self.next() : BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Wake.id) } }

  func done(_ name: String) {
    Notices.shared.shown { self.queue.async { self.end(name, true) } }
  }

  /// Whether the person lets iOS start the app: `changed` where it is not what it was. On the main thread.
  @MainActor func read(_ changed: @escaping () -> Void) {
    let now = UIApplication.shared.backgroundRefreshStatus == .available ? "on" : "off"
    queue.async {
      if self.may == now { return }
      self.may = now
      changed()
    }
  }
  func wakes() -> String { queue.sync { may } }

  private func begin(_ task: BGTask) {
    // First: whatever comes of this one, there is another
    next()
    if let name { end(name, false) }
    let name = UUID().uuidString
    self.task = task
    self.name = name
    task.expirationHandler = { self.queue.async { self.end(name, false) } }
    woken?()
    DispatchQueue.main.asyncAfter(deadline: .now() + Wake.alone) {
      // plugins/withIos.js puts it there. Where React Native runs already, it does nothing
      let start = NSSelectorFromString("startWithoutWindow")
      if let app = UIApplication.shared.delegate as? NSObject, app.responds(to: start) { app.perform(start) }
    }
  }

  private func end(_ name: String, _ ok: Bool) {
    guard self.name == name else { return }
    task?.setTaskCompleted(success: ok)
    task = nil
    self.name = nil
  }

  private func next() {
    let request = BGAppRefreshTaskRequest(identifier: Wake.id)
    request.earliestBeginDate = Date(timeIntervalSinceNow: Wake.apart)
    // It takes none where the person turned them off, and on a simulator
    try? BGTaskScheduler.shared.submit(request)
  }
}
