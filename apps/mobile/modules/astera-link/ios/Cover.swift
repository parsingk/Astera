import UIKit

/// Over the whole app from when it is not in use until it said what is to be seen. The system takes its picture for the list of
/// open apps right after the app is told, and shows the app as it was before it could tell that it is locked now: both too soon
/// for a screen of React's.
@MainActor final class Cover {
  private var over: UIView?
  private var listens: [NSObjectProtocol] = []
  /// The phone's own question is on the screen, which takes the app out of use as well.
  var asks = false
  nonisolated init() {}

  func set(_ on: Bool) {
    if !on {
      listens.forEach { NotificationCenter.default.removeObserver($0) }
      listens = []
      drop()
    } else if listens.isEmpty {
      listens = [
        hear(UIApplication.willResignActiveNotification) { if !$0.asks { $0.put() } },
        hear(UIApplication.didEnterBackgroundNotification) { $0.put() }
      ]
    }
  }

  func lift() {
    if UIApplication.shared.applicationState == .active { drop() }
  }

  private func hear(_ name: Notification.Name, _ then: @escaping @MainActor @Sendable (Cover) -> Void) -> NSObjectProtocol {
    NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in
      MainActor.assumeIsolated { if let self { then(self) } }
    }
  }

  private func put() {
    guard over == nil, Lock.isThere() else { return }
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
    guard let window = windows.first(where: { $0.isKeyWindow }) ?? windows.first else { return }
    let view = UIView(frame: window.bounds)
    view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    // Both of plugins/withIos.js
    view.backgroundColor = UIColor(named: "Ground") ?? .black
    let mark = UIImageView(image: UIImage(named: "Mark"))
    mark.frame = CGRect(x: 0, y: 0, width: 92, height: 92)
    mark.center = view.center
    mark.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin, .flexibleLeftMargin, .flexibleRightMargin]
    mark.layer.cornerRadius = 23
    mark.clipsToBounds = true
    view.addSubview(mark)
    window.addSubview(view)
    over = view
  }

  private func drop() {
    over?.removeFromSuperview()
    over = nil
  }
}
