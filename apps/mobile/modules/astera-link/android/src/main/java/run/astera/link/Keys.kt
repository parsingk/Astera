package run.astera.link

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

/** This phone's keys, one for each computer: made in the Android Keystore, where they sign and cannot be read out. */
object Keys {
  private const val STORE = "AndroidKeyStore"
  private fun alias(id: String) = "astera-phone:$id"
  private fun store() = KeyStore.getInstance(STORE).apply { load(null) }
  private fun base64url(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

  /** A new P-256 key; its public half as SPKI DER. */
  fun make(id: String): String {
    val maker = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE)
    maker.initialize(
      KeyGenParameterSpec.Builder(alias(id), KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .build()
    )
    return base64url(maker.generateKeyPair().public.encoded)
  }

  fun sign(id: String, text: String): String {
    val key = store().getKey(alias(id), null) as? PrivateKey ?: throw IllegalStateException("this phone has no such key")
    val signer = Signature.getInstance("SHA256withECDSA")
    signer.initSign(key)
    signer.update(text.toByteArray(Charsets.UTF_8))
    return base64url(signer.sign())
  }

  /** One that is not there is dropped as well. */
  fun drop(id: String) = store().deleteEntry(alias(id))

  /** Whether the key can be read out of its store: held to false by the proof. */
  fun readable(id: String): Boolean = (store().getKey(alias(id), null) as? PrivateKey)?.encoded != null
}
