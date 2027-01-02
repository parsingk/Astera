package run.astera.link

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities

/** What the phone is on now, and each change of it: another network, or another address on the same one. */
class NetworkWatch(context: Context, private val onChange: (String) -> Unit) {
  private val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
  /** The network and this phone's addresses on it, as last told. Null before the first word of the system, which is no change. */
  private var last: String? = null
  /** What that network is. Kept as told: asking the manager from inside a callback may still answer with the network before. */
  private var able: NetworkCapabilities? = null

  private val callback = object : ConnectivityManager.NetworkCallback() {
    override fun onCapabilitiesChanged(network: Network, now: NetworkCapabilities) {
      able = now
    }
    override fun onLinkPropertiesChanged(network: Network, links: LinkProperties) =
      told("${network.networkHandle} ${links.linkAddresses.map { it.address.hostAddress }.filter { it?.startsWith("fe80") == false }.sortedBy { it }}")
    override fun onLost(network: Network) {
      able = null
      told("none")
    }
  }

  private fun told(now: String) {
    val before = last
    last = now
    if (before != null && before != now) onChange(kindOf(able))
  }

  fun kind(): String = kindOf(manager.activeNetwork?.let { manager.getNetworkCapabilities(it) })

  private fun kindOf(on: NetworkCapabilities?): String =
    when {
      on == null -> "none"
      on.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
      on.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      on.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile"
      else -> "other"
    }

  fun start() {
    // Where there is none the system says nothing until one comes, and that one is a change
    if (manager.activeNetwork == null) last = "none"
    manager.registerDefaultNetworkCallback(callback)
  }
  fun stop() = manager.unregisterNetworkCallback(callback)
}
