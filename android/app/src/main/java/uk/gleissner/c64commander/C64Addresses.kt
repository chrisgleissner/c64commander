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

  /** One local network's DNS: [lookup] asks it, and [accepts] says whether an answer lies on that network. [network] is handed back as the network that answered. */
  class NetworkLookup(
    val label: String,
    val accepts: (Inet4Address) -> Boolean = { true },
    val network: Any? = null,
    val lookup: (String) -> List<InetAddress>,
  )

  /** Why one network did not give an address; [error] keeps the stack trace of a failure. */
  data class Problem(val network: String, val message: String, val error: Throwable? = null)

  /**
   * The first IPv4 address that one of [lookups] finds for [name] and that lies on the network that answered. Every
   * lookup asks one local network, because the phone's default network may be mobile data, which cannot know a
   * local name. The lookups run on [executor] side by side, and the caller waits at most [timeoutMs] for all of
   * them, so a stuck resolver cannot hold it. Answers outside the answering network's prefix are skipped.
   */
  fun resolve(name: String, lookups: List<NetworkLookup>, executor: Executor, timeoutMs: Long): Resolution {
    val done = ExecutorCompletionService<List<InetAddress>>(executor)
    val running = mutableMapOf<Future<List<InetAddress>>, NetworkLookup>()
    val problems = mutableListOf<Problem>()
    for (entry in lookups) {
      try {
        running[done.submit(Callable { entry.lookup(name) })] = entry
      } catch (error: RejectedExecutionException) {
        problems.add(Problem(entry.label, "the lookup could not start: ${error.message}", error))
      }
    }
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    try {
      repeat(running.size) {
        val remaining = deadline - System.nanoTime()
        val finished = done.poll(remaining.coerceAtLeast(0), TimeUnit.NANOSECONDS)
        if (finished == null) {
          problems.add(Problem("all", "no answer within $timeoutMs ms"))
          return Resolution(null, problems)
        }
        val entry = running.getValue(finished)
        try {
          val answers = finished.get().filterIsInstance<Inet4Address>()
          val accepted = answers.firstOrNull(entry.accepts)
          if (accepted != null) {
            problems.addAll(failuresAlreadyFinished(done, running))
            return Resolution(accepted, problems, entry.network)
          }
          if (answers.isNotEmpty()) {
            problems.add(Problem(entry.label, "answered ${answers.joinToString { it.hostAddress.orEmpty() }}, which is not on this network"))
          }
        } catch (error: ExecutionException) {
          problems.add(Problem(entry.label, error.cause?.toString() ?: error.toString(), error.cause ?: error))
        }
      }
    } finally {
      running.keys.forEach { it.cancel(true) }
    }
    return Resolution(null, problems)
  }

  private fun failuresAlreadyFinished(
    done: ExecutorCompletionService<List<InetAddress>>,
    running: Map<Future<List<InetAddress>>, NetworkLookup>,
  ): List<Problem> {
    val failures = mutableListOf<Problem>()
    while (true) {
      val finished = done.poll() ?: return failures
      try {
        finished.get()
      } catch (error: ExecutionException) {
        failures.add(Problem(running.getValue(finished).label, error.cause?.toString() ?: error.toString(), error.cause ?: error))
      }
    }
  }

  /** An IPv4 address, or why none was found. */
  data class Resolution(val address: Inet4Address?, val problems: List<Problem>, val answeredOn: Any? = null)
}
