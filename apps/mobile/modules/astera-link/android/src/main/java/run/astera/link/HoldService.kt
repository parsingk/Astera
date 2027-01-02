package run.astera.link

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import com.facebook.react.ReactApplication
import java.util.concurrent.CopyOnWriteArraySet

/** Keeps the app, and with it its connections, at work while it is off the screen (Mobile M4 design §5). Android lets an app do so
 *  that says so: with a service of its own, and a notice that is there for as long. */
class HoldService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // First of all, whatever comes of it: Android ends an app that was let start one and does not show it
    startForeground(Hold.NOTICE, Hold.notice(this, Hold.wanted(this) ?: Hold.Lasting("Astera", "", "astera://")), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
    Hold.shown()
    // Read after that: whoever takes it back meanwhile leaves the end of it to this
    if (Hold.wanted(this) == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    Hold.began(this)
    // Started by Android and not by the app: nothing of the app runs yet
    val host = (application as ReactApplication).reactHost
    if (host != null && host.currentReactContext == null) host.start()
    return START_STICKY
  }

  override fun onDestroy() = Hold.ended(this)
}

/** The phone was started, the app was updated, or a quarter of an hour is over. */
class Started : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (Hold.wanted(context) == null) return
    if (intent.action == Hold.TICK && Hold.on) Hold.tick(context) else Hold.start(context)
  }
}

object Hold {
  /** What the lasting notice says, and what a press on it opens. */
  data class Lasting(val title: String, val text: String, val link: String)

  const val NOTICE = 2
  const val TICK = "run.astera.link.TICK"
  private const val TICK_MS = 15 * 60_000L
  /** Time to read a line, to ask what it is of, and to tell of it. */
  private const val LINE_MS = 5_000L
  /** Time to find out that nobody answers. */
  const val TRY_MS = 10_000L

  @Volatile var on = false
    private set
  /** Told `held`, once it began or ended, and `tick`. */
  val heard = CopyOnWriteArraySet<(String) -> Unit>()
  private var lock: PowerManager.WakeLock? = null
  private var until = 0L
  /** Android was asked to start it and has not shown it yet. Stopped before that, it would take the app with it. */
  @Volatile private var starting = false

  private fun kept(context: Context) = context.getSharedPreferences("astera-hold", Context.MODE_PRIVATE)

  /** Kept, for Android starts the service again with nothing of the app there to ask. */
  fun wanted(context: Context): Lasting? = kept(context).run { getString("title", null)?.let { Lasting(it, getString("text", "")!!, getString("link", "")!!) } }

  /** False where Android does not let it begin now: only an app on the screen may. */
  fun want(context: Context, lasting: Lasting?): Boolean {
    val same = wanted(context) == lasting
    kept(context).edit().apply {
      if (lasting == null) clear() else putString("title", lasting.title).putString("text", lasting.text).putString("link", lasting.link)
    }.commit()
    if (lasting == null) {
      if (!starting) context.stopService(Intent(context, HoldService::class.java))
      return true
    }
    if (!on) return start(context)
    // One the person swiped away is shown again only for something new
    if (!same) context.getSystemService(NotificationManager::class.java).notify(NOTICE, notice(context, lasting))
    return true
  }

  fun start(context: Context): Boolean =
    try {
      starting = true
      context.startForegroundService(Intent(context, HoldService::class.java))
      true
    } catch (_: IllegalStateException) {
      starting = false
      false
    }

  fun shown() {
    starting = false
  }

  fun notice(context: Context, lasting: Lasting): Notification =
    Notification.Builder(context, Notices.HOLD)
      .setSmallIcon(R.drawable.astera_notice)
      .setContentTitle(lasting.title)
      .setContentText(lasting.text)
      .setOngoing(true)
      .setShowWhen(false)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setContentIntent(Notices.press(context, lasting.link))
      .build()

  fun began(context: Context) {
    val was = on
    on = true
    alarm(context)
    if (!was) heard.forEach { it("held") }
  }

  fun ended(context: Context) {
    on = false
    context.getSystemService(AlarmManager::class.java).cancel(ticking(context))
    heard.forEach { it("held") }
  }

  fun tick(context: Context) {
    awake(context, TRY_MS)
    alarm(context)
    heard.forEach { it("tick") }
  }

  /** A phone at rest goes back to sleep as soon as nothing keeps it: what came is read and told first. */
  @Synchronized
  fun awake(context: Context, ms: Long = LINE_MS) {
    val held = lock ?: context.getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "astera:line").also {
      it.setReferenceCounted(false)
      lock = it
    }
    val now = SystemClock.elapsedRealtime()
    until = maxOf(until, now + ms)
    held.acquire(until - now)
  }

  private fun ticking(context: Context) =
    PendingIntent.getBroadcast(context, 0, Intent(TICK).setClass(context, Started::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  private fun alarm(context: Context) =
    context.getSystemService(AlarmManager::class.java).setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + TICK_MS, ticking(context))
}
