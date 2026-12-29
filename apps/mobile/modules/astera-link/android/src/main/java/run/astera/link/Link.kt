package run.astera.link

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/** The key at the address is not the one the person paired with. */
class OtherComputer : CertificateException("another computer")

/** One connection to a computer: TLS 1.3 to a pinned key, a line at a time (Mobile M3a design §4). The system's own trust is
 *  never asked: a certificate is the computer's by the hash of its public key, or it is not. */
class Link(private val onLine: (String) -> Unit, private val onEnd: () -> Unit) {
  private val raw = Socket()
  @Volatile private var tls: SSLSocket? = null
  private val closed = AtomicBoolean(false)
  private val out = LinkedBlockingQueue<ByteArray>()

  /** Blocks until the computer has shown the pinned key. Nothing is sent before. */
  fun open(address: String, port: Int, pin: String) {
    try {
      raw.connect(InetSocketAddress(address, port), CONNECT_MS)
      raw.tcpNoDelay = true
      raw.soTimeout = CONNECT_MS
      val context = SSLContext.getInstance("TLSv1.3")
      context.init(null, arrayOf<TrustManager>(Pinned(pin)), null)
      val socket = context.socketFactory.createSocket(raw, address, port, true) as SSLSocket
      socket.enabledProtocols = arrayOf("TLSv1.3")
      socket.startHandshake()
      raw.soTimeout = 0
      tls = socket
    } catch (e: Throwable) {
      shut()
      throw e
    }
    // Closed while it was still connecting: whoever closed it is not told of a connection
    if (closed.get()) {
      shut()
      throw IOException("closed")
    }
  }

  /** From here lines are told, and the end once. */
  fun start() {
    val socket = tls ?: return
    Thread({ read(socket) }, "astera-link-in").start()
    Thread({ write(socket) }, "astera-link-out").start()
  }

  fun send(line: String) {
    if (!closed.get()) out.offer((line + "\n").toByteArray(Charsets.UTF_8))
  }

  fun close() {
    if (closed.getAndSet(true)) return
    out.offer(STOP)
    shut()
  }

  private fun read(socket: SSLSocket) {
    try {
      val from = socket.inputStream
      val piece = ByteArray(32 * 1024)
      // Bytes, not text, are held until a line is whole: a letter may be cut between two reads
      var held = ByteArray(64 * 1024)
      var size = 0
      while (true) {
        val n = from.read(piece)
        if (n < 0) break
        if (size + n > held.size) held = held.copyOf(maxOf(held.size * 2, size + n))
        System.arraycopy(piece, 0, held, size, n)
        var start = 0
        for (i in size until size + n) {
          if (held[i] != NEW_LINE) continue
          if (i > start && !closed.get()) onLine(String(held, start, i - start, Charsets.UTF_8))
          start = i + 1
        }
        size = size + n - start
        if (start > 0) System.arraycopy(held, start, held, 0, size)
        if (size > LINE_MAX) break
      }
    } catch (_: IOException) {
      // Gone, or closed from here: the end below says so
    } finally {
      val byUs = closed.getAndSet(true)
      out.offer(STOP)
      shut()
      if (!byUs) onEnd()
    }
  }

  private fun write(socket: SSLSocket) {
    try {
      val to = socket.outputStream
      while (true) {
        val bytes = out.take()
        if (bytes === STOP) return
        to.write(bytes)
        to.flush()
      }
    } catch (_: IOException) {
      // The reader sees the same end, and tells it
      shut()
    }
  }

  private fun shut() {
    // The one under TLS first: closing TLS writes a farewell, which waits where nobody reads
    try {
      raw.close()
    } catch (_: IOException) {
    }
  }

  private class Pinned(private val pin: String) : X509TrustManager {
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String): Unit = throw CertificateException("not a server")
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
      val key = chain.firstOrNull()?.publicKey?.encoded ?: throw CertificateException("no key")
      val hash = Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(key))
      if (hash != pin) throw OtherComputer()
    }
    override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
  }

  private companion object {
    /** The client waits ten seconds for an address, and gives up on it itself. */
    const val CONNECT_MS = 10_000
    /** The protocol's longest line (src/core/remote/frames.ts): a longer answer comes in pieces. */
    const val LINE_MAX = 1 shl 20
    const val NEW_LINE = '\n'.code.toByte()
    val STOP = ByteArray(0)
  }
}
