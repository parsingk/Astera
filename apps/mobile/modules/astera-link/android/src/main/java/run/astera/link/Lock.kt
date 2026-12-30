package run.astera.link

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import java.util.concurrent.atomic.AtomicBoolean

/** The lock of the phone itself: biometrics, or its PIN, pattern or password. */
internal object Lock {
  fun isThere(context: Context): Boolean = context.getSystemService(KeyguardManager::class.java).isDeviceSecure

  /** On the main thread. `done` is told once, and a finger that was not read is no end. */
  fun ask(activity: Activity, title: String, done: (Boolean) -> Unit) {
    val ended = AtomicBoolean()
    val end = { ok: Boolean -> if (ended.compareAndSet(false, true)) done(ok) }
    val prompt = BiometricPrompt.Builder(activity).setTitle(title).setConfirmationRequired(false).apply {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
      } else {
        @Suppress("DEPRECATION") setDeviceCredentialAllowed(true)
      }
    }.build()
    prompt.authenticate(CancellationSignal(), activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = end(true)
      override fun onAuthenticationError(code: Int, why: CharSequence) = end(false)
    })
  }
}
