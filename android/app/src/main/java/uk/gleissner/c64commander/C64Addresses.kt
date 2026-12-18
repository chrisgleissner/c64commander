/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.Inet4Address
import java.net.InetAddress

/** Finds the IPv4 address of the C64 the app is told to reach. */
internal object C64Addresses {
  /** The address in a dotted IPv4 literal, read without any name lookup; null for anything else. */
  fun literal(host: String): Inet4Address? {
    val parts = host.split(".")
    if (parts.size != 4) return null
    val bytes = ByteArray(4)
    for (index in parts.indices) {
      val value = parts[index].takeIf { it.length in 1..3 && it.all(Char::isDigit) }?.toInt() ?: return null
      if (value > 255) return null
      bytes[index] = value.toByte()
    }
    return InetAddress.getByAddress(bytes) as Inet4Address
  }

  /**
   * The literal itself, or the first IPv4 address that one of [lookups] finds for the name. Each lookup asks one
   * local network, because the phone's default network may be mobile data, which cannot know a local name.
   */
  fun resolve(host: String, lookups: List<(String) -> List<InetAddress>>, warn: (String, Throwable?) -> Unit): Inet4Address? {
    val name = host.trim()
    literal(name)?.let { return it }
    for (lookup in lookups) {
      try {
        lookup(name).filterIsInstance<Inet4Address>().firstOrNull()?.let { return it }
      } catch (error: Exception) {
        warn("Looking up $name on a local network failed", error)
      }
    }
    warn("Found no IPv4 address for $name on a local network; the app does not bind to one for this C64", null)
    return null
  }
}
