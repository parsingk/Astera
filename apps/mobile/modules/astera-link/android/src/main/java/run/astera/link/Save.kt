package run.astera.link

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.util.Base64
import android.webkit.MimeTypeMap
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer

/** A video or an image on its way into the person's own (Mobile M3d design §4.4): an entry nobody else sees until it is whole,
 *  which asks for no permission since Android 10. */
internal class Save(private val context: Context, name: String, mime: String, size: Long) {
  private val entry: Uri
  private val file: ParcelFileDescriptor
  private val disk: FileOutputStream
  private var over = false

  init {
    val video = mime.startsWith("video/")
    val room = context.getExternalFilesDir(null)?.usableSpace ?: 0
    if (room < size + SPARE) throw CodedException("NO_ROOM", "$size bytes do not fit", null)
    val all = if (video) MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) else MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val about = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, name)
      // By another type than its own the phone would give the name a second ending
      val own = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.').lowercase())
      put(MediaStore.MediaColumns.MIME_TYPE, own?.takeIf { it.substringBefore('/') == mime.substringBefore('/') } ?: mime)
      put(MediaStore.MediaColumns.RELATIVE_PATH, if (video) "Movies/Astera" else "Pictures/Astera")
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    entry = context.contentResolver.insert(all, about) ?: throw CodedException("SAVE", "no entry was made", null)
    note(context).writeText(entry.toString())
    file = context.contentResolver.openFileDescriptor(entry, "rw") ?: throw CodedException("SAVE", "the entry does not open", null)
    disk = FileOutputStream(file.fileDescriptor)
  }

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
      val from = ByteBuffer.wrap(bytes)
      while (from.hasRemaining()) disk.channel.write(from, at + from.position())
    }
    return true
  }

  /** It is there for every app from here on. */
  fun end(): Unit = synchronized(this) {
    if (over) return
    file.fileDescriptor.sync()
    shut()
    val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
    if (context.contentResolver.update(entry, done, null, null) == 0) throw CodedException("SAVE", "the entry is gone", null)
    note(context).delete()
  }

  fun drop(): Unit = synchronized(this) {
    if (!over) shut()
    forget(context)
  }

  private fun shut() {
    over = true
    disk.close()
    file.close()
  }

  companion object {
    private const val SPARE = 200L shl 20
    private fun note(context: Context) = File(context.noBackupFilesDir, "saving")

    /** Deletes the entry that was being written, also by an app that was stopped meanwhile: Android itself keeps it for a week. */
    fun forget(context: Context) {
      val note = note(context)
      if (!note.exists()) return
      runCatching { context.contentResolver.delete(Uri.parse(note.readText()), null, null) }
      note.delete()
    }
  }
}
