package run.astera.link

import android.graphics.Bitmap
import android.media.MediaDataSource
import android.media.MediaMetadataRetriever
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.util.TreeMap
import kotlin.math.max
import kotlin.math.min

/** One of the computer's files on its way here (Mobile M3d design §4.2): as large as there from the start, with holes that its
 *  readers wait at. `need` is told where they are, each stretch once. */
internal class Film(private val file: File, val size: Long, private val need: (Long, Int) -> Unit) {
  private val disk = RandomAccessFile(file, "rw").apply { setLength(size) }
  /** What is here: where each stretch begins, and where it ends. None touches another. */
  private val here = TreeMap<Long, Long>()
  private val told = ArrayDeque<Long>()
  private var over = false

  /** False for bytes that are not what they were sent as. */
  fun put(at: Long, base64: String, sha256: String): Boolean {
    val bytes = try {
      Base64.decode(base64, Base64.DEFAULT)
    } catch (_: IllegalArgumentException) {
      return false
    }
    if (Digest.hex(bytes) != sha256) return false
    synchronized(this) {
      if (over) return true
      disk.seek(at)
      disk.write(bytes)
      add(at, at + bytes.size)
      wake()
    }
    return true
  }

  /** What there is from there on, at least a byte of it, which is waited for; -1 past the end, and once nobody `wants` it. */
  fun read(from: Long, into: ByteArray, offset: Int, length: Int, wants: () -> Boolean): Int = synchronized(this) {
    if (from >= size) return -1
    if (length == 0) return 0
    tell(from, length)
    while (wants() && !over && until(from) == from) lock.wait()
    if (over || !wants()) return -1
    disk.seek(from)
    return disk.read(into, offset, min(length.toLong(), until(from) - from).toInt())
  }

  fun wake() = synchronized(this) { lock.notifyAll() }

  fun close(): Boolean = synchronized(this) {
    if (!over) {
      over = true
      disk.close()
      lock.notifyAll()
    }
    return file.delete() || !file.exists()
  }

  /** A picture of its beginning, as a JPEG no wider than a phone; null where there is none. */
  fun first(): String? {
    val source = Reader(this)
    val look = MediaMetadataRetriever()
    try {
      look.setDataSource(source)
      val picture = look.getScaledFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, WIDE, WIDE) ?: return null
      val out = ByteArrayOutputStream()
      picture.compress(Bitmap.CompressFormat.JPEG, 80, out)
      return "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    } catch (_: RuntimeException) { // no video, or closed meanwhile
      return null
    } finally {
      look.release()
    }
  }

  @Suppress("PLATFORM_CLASS_MAPPED_TO_KOTLIN")
  private val lock get() = this as Object

  private fun until(at: Long): Long = here.floorEntry(at)?.value?.takeIf { it > at } ?: at

  private fun add(from: Long, to: Long) {
    var (a, b) = from to to
    here.floorEntry(a)?.let { if (it.value >= a) { a = it.key; b = max(b, it.value) } }
    while (true) {
      val next = here.higherEntry(a) ?: break
      if (next.key > b) break
      b = max(b, next.value)
      here.remove(next.key)
    }
    here[a] = b
  }

  /** A film's sound and pictures are read in turn, a little apart. */
  private fun tell(from: Long, length: Int) {
    val stretch = from / STRETCH
    if (stretch in told) return
    told.addFirst(stretch)
    if (told.size > 4) told.removeLast()
    need(from, length)
  }

  private companion object {
    const val STRETCH = 1L shl 19
    const val WIDE = 1080
  }
}

/** One reader of a film, which may be let go before the film is closed. */
internal class Reader(private val film: Film) : MediaDataSource() {
  @Volatile private var gone = false

  override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int) = film.read(position, buffer, offset, size) { !gone }
  override fun getSize() = film.size
  override fun close() {
    gone = true
    film.wake()
  }
}
