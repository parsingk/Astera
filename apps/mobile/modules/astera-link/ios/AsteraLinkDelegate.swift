import ExpoModulesCore
import UIKit
import UserNotifications

/// Both have to be there before the launch ends: a press on a notice may be what starts the app.
public class AsteraLinkDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    UNUserNotificationCenter.current().delegate = Notices.shared
    Wake.shared.register()
    return true
  }
}
