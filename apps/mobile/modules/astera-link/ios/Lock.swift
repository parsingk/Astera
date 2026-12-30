import LocalAuthentication
import UIKit

/// The lock of the iPhone itself: Face ID or Touch ID, or its passcode.
enum Lock {
  static func isThere() -> Bool { LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) }

  /// `done` is told once.
  static func ask(_ title: String, _ cancel: String, _ done: @escaping @Sendable (Bool) -> Void) {
    let context = LAContext()
    context.localizedCancelTitle = cancel
    // Held until it is answered: one that is let go gives its question up
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: title) { ok, _ in
      context.invalidate()
      done(ok)
    }
  }
}
