package run.astera.link

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.interfaces.permissions.Permissions

/** What the person is told while the app is not on the screen (Mobile M4 design §5, §7). What it says is the app's to choose. */
class Notices(private val context: Context) {
  private val manager = context.getSystemService(NotificationManager::class.java)

  /** `ask`: the system would still ask the person. Before Android 13 it asks nobody. */
  fun state(permissions: Permissions?): String {
    if (manager.areNotificationsEnabled()) return "on"
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || permissions == null) return "off"
    var asks = false
    permissions.getPermissions({ asks = it[Manifest.permission.POST_NOTIFICATIONS]?.canAskAgain == true }, Manifest.permission.POST_NOTIFICATIONS)
    return if (asks && !context.checkGranted()) "ask" else "off"
  }

  /** Granted once and switched off since is the person's word in the settings, which only they take back there. */
  private fun Context.checkGranted(): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED

  fun settings() {
    context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  /** The kinds as the phone's settings list them. Named again, a kind keeps what the person chose for it. */
  fun name(asks: String, ends: String, replies: String, hold: String) {
    val kinds = listOf(
      NotificationChannel(ASKS, asks, NotificationManager.IMPORTANCE_HIGH),
      NotificationChannel(ENDS, ends, NotificationManager.IMPORTANCE_DEFAULT),
      NotificationChannel(REPLIES, replies, NotificationManager.IMPORTANCE_DEFAULT),
      NotificationChannel(HOLD, hold, NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) }
    )
    manager.createNotificationChannels(kinds)
  }

  /** `plain`: it says nothing of the work, and may be read on a lock screen that hides what others say. */
  fun show(key: String, channel: String, title: String, text: String, link: String, at: Long, plain: Boolean) {
    val notice = Notification.Builder(context, channel)
      .setSmallIcon(R.drawable.astera_notice)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(Notification.BigTextStyle().bigText(text))
      .setWhen(at)
      .setShowWhen(true)
      .setAutoCancel(true)
      .setCategory(if (channel == ASKS) Notification.CATEGORY_REMINDER else Notification.CATEGORY_STATUS)
      .setVisibility(if (plain) Notification.VISIBILITY_PUBLIC else Notification.VISIBILITY_PRIVATE)
      .setContentIntent(press(context, link))
      .build()
    manager.notify(key, NOTICE, notice)
  }

  fun drop(keys: List<String>) = keys.forEach { manager.cancel(it, NOTICE) }

  fun keys(): List<String> = manager.activeNotifications.filter { it.id == NOTICE }.mapNotNull { it.tag }

  companion object {
    const val ASKS = "asks"
    const val ENDS = "ends"
    const val REPLIES = "replies"
    const val HOLD = "hold"
    private const val NOTICE = 1

    fun press(context: Context, link: String): PendingIntent =
      PendingIntent.getActivity(
        context, link.hashCode(),
        Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
  }
}
