package run.astera.link

import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.inspector.WindowInspector
import android.widget.FrameLayout

/** Over all of the app from when it was left until it said what is to be seen: it is drawn as it was before it could tell that
 *  it is locked now. All of it on the main thread. */
internal class Cover(private val app: Application) : Application.ActivityLifecycleCallbacks {
  private val over = mutableListOf<View>()
  private var on = false
  private var away = false

  fun start() = app.registerActivityLifecycleCallbacks(this)

  fun stop() {
    app.unregisterActivityLifecycleCallbacks(this)
    lift()
  }

  fun set(on: Boolean, activity: Activity?) {
    this.on = on
    activity?.let { hide(it) }
    if (!on) lift()
  }

  fun lift() {
    if (away) return
    over.forEach { (it.parent as? FrameLayout)?.removeView(it) }
    over.clear()
  }

  override fun onActivityStarted(activity: Activity) {
    away = false
  }

  // The phone may have got a lock, or lost it, meanwhile
  override fun onActivityResumed(activity: Activity) = hide(activity)

  override fun onActivityStopped(activity: Activity) {
    away = true
    if (!on || over.isNotEmpty() || !Lock.isThere(activity)) return
    val ground = TypedValue().also { activity.theme.resolveAttribute(android.R.attr.windowBackground, it, true) }.resourceId
    // A sheet is a window of its own
    WindowInspector.getGlobalWindowViews().filterIsInstance<FrameLayout>().forEach { window ->
      val view = View(activity).apply {
        setBackgroundResource(ground)
        isClickable = true
        elevation = 100f
      }
      window.addView(view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
      over += view
    }
  }

  /** The picture of the app in the list of open ones. */
  private fun hide(activity: Activity) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) activity.setRecentsScreenshotEnabled(!(on && Lock.isThere(activity)))
  }

  override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
  override fun onActivityPaused(activity: Activity) = Unit
  override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
  override fun onActivityDestroyed(activity: Activity) = Unit
}
