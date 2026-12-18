/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject

internal data class DiscoveryCandidate(
  val address: String,
  val host: String?,
  val httpPort: Int,
  val sources: Set<String>,
  val product: String?,
  val firmwareVersion: String?,
  val fpgaVersion: String?,
  val coreVersion: String?,
  val hostname: String?,
  val uniqueId: String?,
  val requiresPassword: Boolean,
  // An Ultimate on Ethernet and Wi-Fi answers on both addresses; the app needs all of them to
  // keep the address it saved instead of whichever probe happened to answer first.
  val addresses: Set<String> = setOf(address),
)

internal fun candidateFromInfo(info: org.json.JSONObject, address: String, host: String?, port: Int, source: String) =
  DiscoveryCandidate(
    address = address,
    host = host,
    httpPort = port,
    sources = setOf(source),
    product = info.optString("product").takeIf { it.isNotBlank() },
    firmwareVersion = info.optString("firmware_version").takeIf { it.isNotBlank() },
    fpgaVersion = info.optString("fpga_version").takeIf { it.isNotBlank() },
    coreVersion = info.optString("core_version").takeIf { it.isNotBlank() },
    hostname = info.optString("hostname").takeIf { it.isNotBlank() },
    uniqueId = info.optString("unique_id").takeIf { it.isNotBlank() },
    requiresPassword = false,
  )

/** What a password-protected Ultimate shows of itself: its address and name, and that it wants a password. */
internal fun passwordProtectedCandidate(address: String, host: String?, port: Int, source: String) =
  DiscoveryCandidate(
    address = address,
    host = host,
    httpPort = port,
    sources = setOf(source),
    product = "C64 Ultimate",
    firmwareVersion = null,
    fpgaVersion = null,
    coreVersion = null,
    hostname = host,
    uniqueId = null,
    requiresPassword = true,
  )

// The user can set the unique id, so two Ultimates may share one; the hostname (MAC-derived by
// default) must match too before two answers are treated as one device on two addresses.
internal fun candidateGroupKey(candidate: DiscoveryCandidate): String {
  val uniqueId = candidate.uniqueId?.trim()?.lowercase().orEmpty()
  val hostname = candidate.hostname?.trim()?.lowercase().orEmpty()
  if (uniqueId.isEmpty() || hostname.isEmpty()) return "address:${candidate.address}"
  return "id:$uniqueId@$hostname"
}

// Merged in a fixed order rather than completion order, so the primary address of a device that
// answers on two addresses is the same on every scan: a known host first, then the lowest address.
internal fun mergeCandidateGroup(group: List<DiscoveryCandidate>): DiscoveryCandidate =
  group
    .sortedWith(compareBy<DiscoveryCandidate>({ "hostname" !in it.sources }, { it.address }, { it.httpPort }))
    .reduce { left, right -> mergeCandidate(left, right) }

internal fun mergeCandidate(left: DiscoveryCandidate, right: DiscoveryCandidate): DiscoveryCandidate {
  return left.copy(
    address = left.address.ifBlank { right.address },
    host = left.host ?: right.host,
    httpPort = left.httpPort,
    sources = left.sources + right.sources,
    product = left.product ?: right.product,
    firmwareVersion = left.firmwareVersion ?: right.firmwareVersion,
    fpgaVersion = left.fpgaVersion ?: right.fpgaVersion,
    coreVersion = left.coreVersion ?: right.coreVersion,
    hostname = left.hostname ?: right.hostname,
    uniqueId = left.uniqueId ?: right.uniqueId,
    requiresPassword = left.requiresPassword || right.requiresPassword,
    addresses = (left.addresses + right.addresses).filter { it.isNotBlank() }.toSortedSet(),
  )
}

internal fun candidatesToJson(candidates: List<DiscoveryCandidate>): JSArray {
  val array = JSArray()
  candidates.forEach { candidate -> array.put(candidateToJson(candidate)) }
  return array
}

internal fun candidateToJson(candidate: DiscoveryCandidate): JSObject {
  val sources = JSArray()
  candidate.sources.forEach { source -> sources.put(source) }
  val item = JSObject()
  item.put("address", candidate.address)
  item.put("host", candidate.host)
  item.put("httpPort", candidate.httpPort)
  item.put("source", sources)
  item.put("product", candidate.product)
  item.put("firmwareVersion", candidate.firmwareVersion)
  item.put("fpgaVersion", candidate.fpgaVersion)
  item.put("coreVersion", candidate.coreVersion)
  item.put("hostname", candidate.hostname)
  item.put("uniqueId", candidate.uniqueId)
  item.put("requiresPassword", candidate.requiresPassword)
  val addresses = JSArray()
  candidate.addresses.sorted().forEach { address -> addresses.put(address) }
  item.put("addresses", addresses)
  return item
}
