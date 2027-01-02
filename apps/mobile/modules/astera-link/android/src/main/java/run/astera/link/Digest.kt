package run.astera.link

import android.util.Base64
import java.io.ByteArrayOutputStream
import java.security.MessageDigest

object Digest {
  fun of(text: String): ByteArray = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
  fun hex(text: String): String = hexOf(of(text))
  fun hex(bytes: ByteArray): String = hexOf(MessageDigest.getInstance("SHA-256").digest(bytes))
  private fun hexOf(digest: ByteArray) = digest.joinToString("") { "%02x".format(it) }

  /** Throws for a part that is no base64. A letter may be cut between two of them. */
  fun join(parts: List<String>): String {
    val out = ByteArrayOutputStream(parts.sumOf { it.length } / 4 * 3)
    for (p in parts) out.write(Base64.decode(p, Base64.DEFAULT))
    return String(out.toByteArray(), Charsets.UTF_8)
  }
}
