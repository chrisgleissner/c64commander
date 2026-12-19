/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.Inet6Address
import java.net.Inet4Address
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class C64AddressesTest {
  private val executor = Executors.newFixedThreadPool(4)

  @After
  fun tearDown() {
    executor.shutdownNow()
  }

  private fun resolve(
    name: String,
    timeoutMs: Long = 2000,
    vararg lookups: (String) -> List<InetAddress>,
  ) = C64Addresses.resolve(name, lookups.mapIndexed { index, lookup -> network("net$index", lookup = lookup) }, executor, timeoutMs)

  private fun network(
    label: String,
    accepts: (Inet4Address) -> Boolean = { true },
    lookup: (String) -> List<InetAddress>,
  ) = C64Addresses.NetworkLookup(label, accepts, lookup = lookup)

  private fun answering(ip: String) = { _: String -> listOf(InetAddress.getByName(ip)) }

  @Test
  fun aDottedAddressIsReadWithoutAnyLookup() {
    assertEquals("192.168.1.146", C64Addresses.literal("192.168.1.146")?.hostAddress)
  }

  @Test
  fun textThatLooksLikeAnAddressButIsNotOneIsNotALiteral() {
    for (host in listOf("999.1.1.1", "1.2.3", "1.2.3.4.5", "1..2.3", "1.2.3.-4", "a.b.c.d", "c64u", "")) {
      assertNull(host, C64Addresses.literal(host))
    }
  }

  @Test
  fun aNameIsLookedUpOnEveryLocalNetworkAndTheFirstIpv4AnswerIsUsed() {
    val none = { _: String -> emptyList<InetAddress>() }

    assertEquals("192.168.1.146", resolve("c64u", 2000, none, answering("192.168.1.146"))?.address?.hostAddress)
  }

  @Test
  fun theResolutionNamesTheNetworkWhoseDnsGaveTheAddress() {
    val none = { _: String -> emptyList<InetAddress>() }
    val first = Any()
    val second = Any()
    val networks =
      listOf(
        C64Addresses.NetworkLookup("first", { true }, first, none),
        C64Addresses.NetworkLookup("second", { true }, second, answering("192.168.1.146")),
      )

    val resolution = C64Addresses.resolve("c64u", networks, executor, 2000)

    assertSame(second, resolution.answeredOn)
  }

  @Test
  fun anIpv6AnswerIsNotUsed() {
    val ipv6 = { _: String -> listOf(InetAddress.getByName("fe80::1")) }

    assertNull(resolve("c64u", 2000, ipv6).address)
    assertEquals("10.0.0.7", resolve("c64u", 2000, ipv6, answering("10.0.0.7")).address?.hostAddress)
    assertEquals(true, InetAddress.getByName("fe80::1") is Inet6Address)
  }

  @Test
  fun aFailedLookupIsReportedAsAProblemAndTheOthersStillCount() {
    val failing = { name: String -> throw UnknownHostException(name) }

    val failedAlone = resolve("c64u", 2000, failing)
    val withAnswer = resolve("c64u", 2000, failing, answering("10.0.0.7"))

    assertNull(failedAlone.address)
    assertEquals(listOf("java.net.UnknownHostException: c64u"), failedAlone.problems.map { it.message })
    assertEquals(UnknownHostException::class.java, failedAlone.problems.single().error?.javaClass)
    assertEquals("10.0.0.7", withAnswer.address?.hostAddress)
  }

  @Test
  fun aFailureThatFinishedAfterTheAnswerButBeforeItWasReadIsStillReported() {
    val failing = { name: String -> throw UnknownHostException(name) }
    val lookups = listOf(network("answers", lookup = answering("10.0.0.7")), network("fails", lookup = failing))

    val resolution = C64Addresses.resolve("c64u", lookups, { it.run() }, 2000)

    assertEquals("10.0.0.7", resolution.address?.hostAddress)
    assertEquals(listOf("fails"), resolution.problems.map { it.network })
    assertEquals(UnknownHostException::class.java, resolution.problems.single().error?.javaClass)
  }

  @Test
  fun aLookupThatDoesNotAnswerInTimeEndsTheWaitAndIsReported() {
    val release = CountDownLatch(1)
    val stuck = { _: String -> release.await(); emptyList<InetAddress>() }
    val started = System.nanoTime()

    val resolution = resolve("c64u", 100, stuck)
    release.countDown()

    assertNull(resolution.address)
    assertEquals(listOf("no answer within 100 ms"), resolution.problems.map { it.message })
    assertEquals(true, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started) < 1500)
  }

  @Test
  fun aStuckLookupDoesNotKeepAFasterNetworkFromAnswering() {
    val release = CountDownLatch(1)
    val stuck = { _: String -> release.await(); emptyList<InetAddress>() }

    val resolution = resolve("c64u", 2000, stuck, answering("10.0.0.7"))
    release.countDown()

    assertEquals("10.0.0.7", resolution.address?.hostAddress)
  }

  @Test
  fun aLookupThatCannotBeStartedIsReportedAsAProblem() {
    executor.shutdown()

    val resolution = resolve("c64u", 100, answering("10.0.0.7"))

    assertNull(resolution.address)
    assertEquals(1, resolution.problems.size)
    assertEquals(java.util.concurrent.RejectedExecutionException::class.java, resolution.problems.single().error?.javaClass)
  }

  @Test
  fun anIpv4AnswerIsUsedEvenWhenTheSameLookupListsAnIpv6AddressFirst() {
    val mixed = { _: String -> listOf(InetAddress.getByName("fe80::1"), InetAddress.getByName("10.0.0.7")) }

    assertEquals("10.0.0.7", resolve("c64u", 2000, mixed).address?.hostAddress)
  }

  @Test
  fun aLookupThatIsStillRunningWhenTheWaitEndsIsInterrupted() {
    val interrupted = CountDownLatch(1)
    val started = CountDownLatch(1)
    val stuck = { _: String ->
      started.countDown()
      try {
        Thread.sleep(60_000)
      } catch (expected: InterruptedException) {
        interrupted.countDown()
      }
      emptyList<InetAddress>()
    }

    resolve("c64u", 200, stuck)

    assertEquals(true, started.await(2, TimeUnit.SECONDS))
    assertEquals(true, interrupted.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun lookupsThatAreStillRunningAfterAnAnswerAreInterrupted() {
    val interrupted = CountDownLatch(1)
    val started = CountDownLatch(1)
    val slow = { _: String ->
      started.countDown()
      try {
        Thread.sleep(60_000)
      } catch (expected: InterruptedException) {
        interrupted.countDown()
      }
      emptyList<InetAddress>()
    }
    val fast = { _: String ->
      started.await(2, TimeUnit.SECONDS)
      listOf(InetAddress.getByName("10.0.0.7"))
    }

    assertEquals("10.0.0.7", resolve("c64u", 2000, slow, fast).address?.hostAddress)
    assertEquals(true, interrupted.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun anAnswerOutsideTheNetworkThatGaveItIsSkippedForALaterOneOnTheSameNetwork() {
    val onHome = { address: Inet4Address -> address.hostAddress!!.startsWith("192.168.1.") }
    val twoAnswers = { _: String -> listOf(InetAddress.getByName("10.9.9.9"), InetAddress.getByName("192.168.1.146")) }

    val resolution = C64Addresses.resolve("c64u", listOf(network("wifi", onHome, twoAnswers)), executor, 2000)

    assertEquals("192.168.1.146", resolution.address?.hostAddress)
  }

  @Test
  fun anAnswerOutsideEveryNetworkIsNoAddressAndIsReportedWithTheNetworkThatGaveIt() {
    val onHome = { address: Inet4Address -> address.hostAddress!!.startsWith("192.168.1.") }

    val resolution = C64Addresses.resolve("c64u", listOf(network("wifi", onHome, answering("10.9.9.9"))), executor, 2000)

    assertNull(resolution.address)
    assertEquals("wifi", resolution.problems.single().network)
    assertEquals("answered 10.9.9.9, which is not on this network", resolution.problems.single().message)
  }
}
