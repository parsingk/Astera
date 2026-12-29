package run.astera.link

import java.security.MessageDigest

object Digest {
  fun of(text: String): ByteArray = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
  fun hex(text: String): String = of(text).joinToString("") { "%02x".format(it) }
}
