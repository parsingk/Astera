package run.astera.link

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Matrix
import android.graphics.SurfaceTexture
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.view.Surface
import android.view.TextureView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.min

/** Plays an open film, fitted into itself. The bytes it waits for are the film's to get. All of it on the main thread. */
internal class FilmView(context: Context, appContext: AppContext) : ExpoView(context, appContext), TextureView.SurfaceTextureListener {
  private val onReady by EventDispatcher()
  private val onAt by EventDispatcher()
  private val onWait by EventDispatcher()
  private val onStop by EventDispatcher()
  private val onEnd by EventDispatcher()
  private val onFail by EventDispatcher()
  override val shouldUseAndroidLayout = true

  private val screen = TextureView(context).also {
    it.isOpaque = false
    it.surfaceTextureListener = this
    addView(it, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }
  private var surface: Surface? = null
  private var film: Film? = null
  private var reader: Reader? = null
  private var player: MediaPlayer? = null
  private var ready = false

  var begins = 0L
  var playing = false
    set(on) {
      if (field == on) return
      field = on
      if (ready) if (on) go() else rest()
    }

  // Where it stood when it was last looked at, and for how many looks since
  private var stood = -1
  private var still = 0
  private val look = object : Runnable {
    override fun run() {
      val at = player?.currentPosition ?: return
      if (at != stood) onAt(mapOf("ms" to at))
      val before = still
      still = if (at == stood) still + 1 else 0
      if (before < STILL && still == STILL) onWait(mapOf("on" to true))
      if (before >= STILL && still == 0) onWait(mapOf("on" to false))
      stood = at
      postDelayed(this, LOOK_MS)
    }
  }

  private val sound = context.getSystemService(AudioManager::class.java)
  private val asMovie = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build()
  private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(asMovie)
    .setOnAudioFocusChangeListener { if (it == AudioManager.AUDIOFOCUS_LOSS || it == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) stopped() }.build()
  private val unplugged = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = stopped()
  }
  private var listens = false

  fun show(next: Film?) {
    if (next === film) return
    leave()
    film = next ?: return
    val source = Reader(next).also { reader = it }
    player = MediaPlayer().apply {
      setAudioAttributes(asMovie)
      setSurface(surface)
      setOnVideoSizeChangedListener { _, _, _ -> fit() }
      setOnPreparedListener { p ->
        // Its sound may be known where its pictures are not
        if (p.videoWidth == 0) return@setOnPreparedListener fails("format")
        ready = true
        fit()
        onReady(mapOf("durationMs" to p.duration, "width" to p.videoWidth, "height" to p.videoHeight))
        p.seekTo(begins, MediaPlayer.SEEK_CLOSEST)
        if (playing) go()
      }
      setOnInfoListener { _, what, _ -> (what == MediaPlayer.MEDIA_INFO_VIDEO_NOT_PLAYING).also { if (it) fails("format") } }
      setOnErrorListener { _, _, _ -> true.also { fails(if (ready) "broken" else "format") } }
      setOnCompletionListener {
        rest()
        onAt(mapOf("ms" to it.duration))
        onEnd(emptyMap())
      }
      setDataSource(source)
      prepareAsync()
    }
  }

  fun seek(ms: Long) {
    if (ready) player?.seekTo(ms, MediaPlayer.SEEK_CLOSEST) else begins = ms
  }

  /** Lets go of all of it. A player waits for its reader before it ends, and that one for bytes. */
  fun leave() {
    rest()
    reader?.close()
    player?.release()
    reader = null
    player = null
    film = null
    ready = false
  }

  private fun go() {
    sound.requestAudioFocus(focus)
    if (!listens) context.registerReceiver(unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
    listens = true
    keepScreenOn = true
    player?.start()
    stood = -1
    still = 0
    removeCallbacks(look)
    post(look)
  }

  private fun rest() {
    removeCallbacks(look)
    if (still >= STILL) onWait(mapOf("on" to false))
    still = 0
    keepScreenOn = false
    if (listens) context.unregisterReceiver(unplugged)
    listens = false
    if (ready) player?.run { if (isPlaying) pause() }
    sound.abandonAudioFocusRequest(focus)
  }

  /** By the phone, not by who watches. */
  private fun stopped() {
    if (!playing) return
    playing = false
    onStop(emptyMap())
  }

  private fun fails(why: String) {
    if (player == null) return
    leave()
    onFail(mapOf("why" to why))
  }

  /** The screen would stretch it. */
  private fun fit() {
    val p = player ?: return
    val (w, h) = p.videoWidth.toFloat() to p.videoHeight.toFloat()
    if (w == 0f || h == 0f || screen.width == 0 || screen.height == 0) return
    val scale = min(screen.width / w, screen.height / h)
    screen.setTransform(Matrix().apply { setScale(w * scale / screen.width, h * scale / screen.height, screen.width / 2f, screen.height / 2f) })
  }

  override fun onSurfaceTextureAvailable(texture: SurfaceTexture, width: Int, height: Int) {
    surface = Surface(texture)
    player?.setSurface(surface)
    fit()
  }

  override fun onSurfaceTextureSizeChanged(texture: SurfaceTexture, width: Int, height: Int) = fit()

  override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
    player?.setSurface(null)
    surface?.release()
    surface = null
    return true
  }

  override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit

  private companion object {
    const val LOOK_MS = 250L
    /** Looks at the same place that make it wait. */
    const val STILL = 3
  }
}
