package run.astera.link

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException

/** The app's few records, each a file only this app reads. In the folder Android leaves out of a backup and of a move to a new
 *  phone, where the keys that go with them cannot come along. */
class Store(context: Context) {
  private val folder = File(context.noBackupFilesDir, "records").apply { mkdirs() }

  /** A record's name may hold what a file's may not. */
  private fun file(name: String) = AtomicFile(File(folder, Digest.hex(name)))

  fun read(name: String): String? = try {
    String(file(name).readFully(), Charsets.UTF_8)
  } catch (_: FileNotFoundException) {
    null
  }

  /** The old one stays until the new one is whole. */
  fun write(name: String, text: String) {
    val to = file(name)
    val out = to.startWrite()
    try {
      out.write(text.toByteArray(Charsets.UTF_8))
      to.finishWrite(out)
    } catch (e: Throwable) {
      to.failWrite(out)
      throw e
    }
  }

  fun drop(name: String) = file(name).delete()
}
