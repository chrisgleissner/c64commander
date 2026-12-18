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
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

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
   * The first IPv4 address that one of [lookups] finds for [name]. Every lookup asks one local network, because the
   * phone's default network may be mobile data, which cannot know a local name. The lookups run on [executor] side
   * by side, and the caller waits at most [timeoutMs] for all of them, so a stuck resolver cannot hold it.
   */
  fun resolve(name: String, lookups: List<(String) -> List<InetAddress>>, executor: Executor, timeoutMs: Long): Resolution {
    val done = ExecutorCompletionService<List<InetAddress>>(executor)
    val running = mutableListOf<Future<List<InetAddress>>>()
    val problems = mutableListOf<String>()
    for (lookup in lookups) {
      try {
        running.add(done.submit(Callable { lookup(name) }))
      } catch (error: RejectedExecutionException) {
        problems.add("the lookup could not start: ${error.message}")
      }
    }
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    try {
      repeat(running.size) {
        val remaining = deadline - System.nanoTime()
        val finished = done.poll(remaining.coerceAtLeast(0), TimeUnit.NANOSECONDS)
        if (finished == null) {
          problems.add("no answer within $timeoutMs ms")
          return Resolution(null, problems)
        }
        try {
          finished.get().filterIsInstance<Inet4Address>().firstOrNull()?.let { return Resolution(it, problems) }
        } catch (error: ExecutionException) {
          problems.add(error.cause?.toString() ?: error.toString())
        }
      }
    } finally {
      running.forEach { it.cancel(true) }
    }
    return Resolution(null, problems)
  }

  /** An IPv4 address, or why none was found. */
  data class Resolution(val address: Inet4Address?, val problems: List<String>)
}
