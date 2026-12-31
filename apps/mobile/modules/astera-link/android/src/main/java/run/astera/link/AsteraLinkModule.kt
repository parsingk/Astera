package run.astera.link

import android.app.Application
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.WindowManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** What the client's Platform needs of the phone (Mobile M3a design §4). `src/platform.ts` is the other half. */
class AsteraLinkModule : Module() {
  private val context: Context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val links = ConcurrentHashMap<String, Link>()
  private var network: NetworkWatch? = null
  private val store by lazy { Store(context) }
  private val clock = Handler(Looper.getMainLooper())
  private var cover: Cover? = null
  private val films = ConcurrentHashMap<String, Film>()
  private val saves = ConcurrentHashMap<String, Save>()
  private val filmFolder by lazy { File(context.cacheDir, "films") }

  override fun definition() = ModuleDefinition {
    Name("AsteraLink")
    Events("line", "end", "network", "denied", "need")

    OnCreate {
      network = NetworkWatch(context) { kind -> sendEvent("network", mapOf("kind" to kind)) }.also { it.start() }
      cover = Cover(context.applicationContext as Application).also { clock.post(it::start) }
      // Of an app that was stopped while it had them open
      filmFolder.deleteRecursively()
      Save.forget(context)
    }
    OnDestroy {
      network?.stop()
      clock.removeCallbacksAndMessages(null)
      cover?.let { clock.post(it::stop) }
      links.values.forEach { it.close() }
      links.clear()
      films.values.forEach { it.close() }
      films.clear()
      saves.values.forEach { it.drop() }
      saves.clear()
    }

    // On a thread of its own: an address nobody answers at holds it for seconds, and the module's one queue with it
    AsyncFunction("connect") { id: String, address: String, port: Int, pin: String, promise: Promise ->
      val link = Link(
        onLine = { text -> sendEvent("line", mapOf("id" to id, "text" to text)) },
        onEnd = {
          links.remove(id)
          sendEvent("end", mapOf("id" to id))
        }
      )
      links[id] = link
      Thread({
        try {
          link.open(address, port, pin)
          promise.resolve(null)
        } catch (e: Throwable) {
          links.remove(id)
          val other = generateSequence(e) { it.cause }.any { it is OtherComputer }
          promise.reject(CodedException(if (other) "OTHER_COMPUTER" else "UNREACHABLE", e.message ?: e.javaClass.simpleName, e))
        }
      }, "astera-link-open").start()
    }
    // Lines are read from here, once somebody listens
    Function("start") { id: String -> links[id]?.start() }
    Function("send") { id: String, line: String -> links[id]?.send(line) }
    Function("close") { id: String -> links.remove(id)?.close() }

    AsyncFunction("makeKey") { id: String -> Keys.make(id) }
    AsyncFunction("sign") { id: String, text: String -> Keys.sign(id, text) }
    AsyncFunction("dropKey") { id: String -> Keys.drop(id) }

    AsyncFunction("read") { name: String -> store.read(name) }
    AsyncFunction("write") { name: String, text: String -> store.write(name, text) }
    AsyncFunction("drop") { name: String -> store.drop(name) }

    // React Native's own timers stand still while the app is off screen, where the client still has a connection to close
    AsyncFunction("wait") { ms: Double, promise: Promise -> clock.postDelayed({ promise.resolve(null) }, ms.toLong()) }

    AsyncFunction("sha256") { text: String -> Digest.of(text).map { it.toInt() and 0xff } }
    AsyncFunction("join") { parts: List<String> -> Digest.join(parts) }
    Function("newId") { UUID.randomUUID().toString() }
    Function("network") { network?.kind() ?: "none" }
    // An iPhone's: Android asks nobody before an app reaches the local network
    Function("denied") { false }
    /** What the person calls this phone, else its model: how the computer lists it. */
    Function("phoneName") { Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL }

    Function("lockable") { Lock.isThere(context) }
    AsyncFunction("unlock") { title: String, _: String, promise: Promise ->
      clock.post {
        val activity = appContext.currentActivity
        if (activity == null) promise.resolve(false)
        else try {
          Lock.ask(activity, title) { promise.resolve(it) }
        } catch (e: RuntimeException) {
          promise.reject(CodedException("LOCK", e.message ?: e.javaClass.simpleName, e))
        }
      }
    }
    Function("cover") { on: Boolean -> clock.post { cover?.set(on, appContext.currentActivity) } }
    Function("uncover") { clock.post { cover?.lift() } }

    AsyncFunction("filmOpen") { id: String, size: Double, name: String ->
      filmFolder.mkdirs()
      if (filmFolder.usableSpace < size + SPARE) throw CodedException("NO_ROOM", "$size bytes do not fit", null)
      val file = File(filmFolder, id + Regex("\\.[A-Za-z0-9]{1,5}$").find(name)?.value.orEmpty())
      films[id] = Film(file, size.toLong()) { offset, length -> sendEvent("need", mapOf("id" to id, "offset" to offset.toDouble(), "length" to length)) }
      file.path
    }
    AsyncFunction("filmPut") { id: String, offset: Double, base64: String, sha256: String -> films[id]?.put(offset.toLong(), base64, sha256) ?: true }
    // On a thread of its own: it waits for bytes that come through this module
    AsyncFunction("filmFirst") { id: String, promise: Promise -> Thread({ promise.resolve(films[id]?.first()) }, "astera-film-first").start() }
    AsyncFunction("filmClose") { id: String -> films.remove(id)?.close() ?: true }

    AsyncFunction("saveStart") { id: String, name: String, mime: String, size: Double ->
      saves[id] = Save(context, name, mime, size.toLong())
      awake()
    }
    AsyncFunction("savePut") { id: String, offset: Double, base64: String, sha256: String -> saves[id]?.put(offset.toLong(), base64, sha256) ?: true }
    AsyncFunction("saveEnd") { id: String ->
      saves[id]?.end()
      saves.remove(id)
      awake()
    }
    AsyncFunction("saveDrop") { id: String ->
      saves.remove(id)?.drop()
      awake()
    }
    View(FilmView::class) {
      Events("onReady", "onAt", "onWait", "onStop", "onEnd", "onFail")
      Prop("film") { view: FilmView, id: String -> view.show(films[id]) }
      Prop("playing") { view: FilmView, on: Boolean -> view.playing = on }
      Prop("at") { view: FilmView, ms: Double -> view.begins = ms.toLong() }
      AsyncFunction("seek") { view: FilmView, ms: Double -> view.seek(ms.toLong()) }
      OnViewDestroys { view: FilmView -> view.leave() }
    }
  }

  /** A phone nobody touches goes dark in half a minute, and the app is off the screen then. */
  private fun awake() {
    clock.post {
      val window = appContext.currentActivity?.window ?: return@post
      if (saves.isEmpty()) window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  private companion object {
    /** What is left to the phone beside a film. */
    const val SPARE = 200L shl 20
  }
}
