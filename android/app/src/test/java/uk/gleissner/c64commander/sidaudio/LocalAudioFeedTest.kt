/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander.sidaudio

import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uk.gleissner.c64commander.PipelineClock

class LocalAudioFeedTest {
  private val rate = 48000

  private class VirtualClock : PipelineClock {
    var now = 0L

    override fun nanoTime(): Long = now

    override fun park(nanos: Long) {
      now += nanos
    }
  }

  /** A track that drains at the sample rate on virtual time, and remembers every sample written. */
  /**
   * [trackMs] is the part of what is queued that sits in the track's own buffer: a flush empties
   * the ring and leaves that to play out, as AudioPipeline's does.
   */
  private class FakeOutput(private val clock: VirtualClock, private val rate: Int, private val trackMs: Double = 0.0) :
      FeedOutput {
    val written = ByteArrayOutputStream()
    var writtenFrames = 0L
    private var consumedAtResume = 0L
    private var resumedAtNanos = clock.now
    var paused = false
    var flushes = 0
    var continuationFlushes = 0
    var lastGain = -1.0
    var offers = 0
    /** As the pipeline does when its ring runs dry: the track stays full of concealed silence. */
    var concealing = false

    private fun consumed(): Long {
      if (paused) return consumedAtResume
      val drained = consumedAtResume + (clock.now - resumedAtNanos) * rate / 1_000_000_000L
      return minOf(writtenFrames, drained)
    }

    override fun offer(data: ByteArray, offset: Int, length: Int) {
      val consumedNow = consumed()
      consumedAtResume = consumedNow
      resumedAtNanos = clock.now
      written.write(data, offset, length)
      writtenFrames += length / 4
      offers += 1
    }

    /** Frames the pipeline's player commits to the track between a depth reading and a separate flush. */
    var raceFrames = 0L

    override fun flush() {
      flushes += 1
      val trackFrames = (trackMs * rate / 1000).toLong()
      heardAtFlush = minOf(writtenFrames, consumed() + raceFrames)
      consumedAtResume = maxOf(heardAtFlush, writtenFrames - trackFrames)
      resumedAtNanos = clock.now
    }

    /** One step, as the pipeline does it under its lock: no block can slip into the track in between. */
    override fun flushRing(rate: Int): Long {
      continuationFlushes += 1
      val ring = ((ringMs() * rate) / 1000).toLong()
      val saved = raceFrames
      raceFrames = 0
      flush()
      raceFrames = saved
      return ring
    }

    /** How many frames of [samples] had reached the speaker when the last flush discarded the rest. */
    var heardAtFlush = 0L

    var cuts = 0
    /** [writtenFrames] when the last cut was made: everything before it that had not played was dropped. */
    var writtenAtCut = -1L

    /** As the pipeline does: the ring and the track's own buffer both go, so nothing queued is heard. */
    override fun cutTrack() {
      cuts += 1
      writtenAtCut = writtenFrames
      heardAtFlush = minOf(writtenFrames, consumed())
      consumedAtResume = writtenFrames
      resumedAtNanos = clock.now
    }

    override fun pause() {
      consumedAtResume = consumed()
      paused = true
    }

    override fun resume() {
      paused = false
      resumedAtNanos = clock.now
    }

    override fun setGain(gain: Double) {
      lastGain = gain
    }

    override fun bufferedMs(): Double {
      val queued = (writtenFrames - consumed()) * 1000.0 / rate
      return if (concealing) maxOf(queued, trackMs) else queued
    }

    override fun ringMs(): Double = maxOf(0.0, bufferedMs() - trackMs)

    override fun underruns(): Int = 0

    fun samples(): ShortArray {
      val bytes = written.toByteArray()
      return ShortArray(bytes.size / 2) { i -> ((bytes[i * 2].toInt() and 0xFF) or (bytes[i * 2 + 1].toInt() shl 8)).toShort() }
    }
  }

  private class FakeHost(private val clock: VirtualClock, private val rate: Int) : FeedOutputHost {
    val opened = mutableListOf<FakeOutput>()
    var current: FakeOutput? = null
    var failNextOpens = 0
    var trackMs = 0.0
    var concealing = false
    var racingFrames = 0L
    val closed = mutableListOf<FakeOutput>()

    override fun open(settings: FeedTrackSettings): FeedOutput {
      if (failNextOpens > 0) {
        failNextOpens -= 1
        throw IllegalStateException("the platform refused the track")
      }
      val output =
          FakeOutput(clock, rate, trackMs).also {
            it.concealing = concealing
            it.raceFrames = racingFrames
          }
      opened.add(output)
      current = output
      return output
    }

    override fun isCurrent(output: FeedOutput): Boolean = current === output

    override fun close(output: FeedOutput) {
      closed.add(output as FakeOutput)
      if (current === output) current = null
    }
  }

  private val clock = VirtualClock()
  private val host = FakeHost(clock, rate)
  private val logged = mutableListOf<String>()
  private val feed = LocalAudioFeed(host, clock) { _, message, _ -> logged.add(message) }
  private val settings = FeedTrackSettings(rate, 15000, 20000, 16, 600)

  private fun pcm(frames: Int, value: Int, right: Int = value): ByteArray {
    val out = ByteArray(frames * 4)
    for (i in 0 until frames) {
      out[i * 4] = (value and 0xFF).toByte()
      out[i * 4 + 1] = ((value shr 8) and 0xFF).toByte()
      out[i * 4 + 2] = (right and 0xFF).toByte()
      out[i * 4 + 3] = ((right shr 8) and 0xFF).toByte()
    }
    return out
  }

  /** Left and right swing apart, which is what the silence detector counts as sound; a constant is not. */
  private fun audible(frames: Int) = Segment(LocalAudioFeed.bytesSource(pcm(frames, 5000, -5000)), 0, frames.toLong())

  private fun segment(frames: Int, value: Int) = Segment(LocalAudioFeed.bytesSource(pcm(frames, value)), 0, frames.toLong())

  /** Run the feeder until it has nothing more to do right now, advancing virtual time as it parks. */
  private fun pump(maxPasses: Int = 10_000) {
    repeat(maxPasses) {
      val park = feed.runOnce()
      if (park > 0) return
    }
  }

  private fun advance(ms: Long, step: Long = 10) {
    var left = ms
    while (left > 0) {
      clock.now += step * 1_000_000
      left -= step
      feed.runOnce()
    }
  }

  @Test
  fun `writes a session's segments in sequence order even when they arrive out of order`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 2, segment(100, 2000))
    feed.enqueue(1, 1, segment(100, 1000))
    feed.enqueue(1, 3, segment(100, 3000))
    pump()
    val samples = host.current!!.samples()
    assertEquals(600, samples.size)
    assertEquals(1000, samples[0].toInt())
    assertEquals(2000, samples[200].toInt())
    assertEquals(3000, samples[400].toInt())
  }

  @Test
  fun `waits for a missing segment, then skips it once the gap has outlasted its bound`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 2, segment(100, 2000))
    pump()
    assertEquals(0L, host.opened.firstOrNull()?.writtenFrames ?: 0L)
    advance(2100)
    assertEquals(100L, host.current!!.writtenFrames)
    assertTrue(logged.any { it.contains("never arrived") })
    assertEquals(1, feed.stats(1)!!.missingSegments)
  }

  @Test
  fun `a segment that carried nothing moves the order on at once`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 2, segment(100, 2000))
    feed.enqueue(1, 1, null)
    pump()
    assertEquals(100L, host.current!!.writtenFrames)
  }

  @Test
  fun `a deferred transition flush preserves the output DSP continuation path`() {
    // Starting a transition before a track exists leaves its ring flush pending until the incoming
    // session opens. That flush must use flushRing, not the discontinuity-resetting flush method.
    feed.openSession(1, settings)
    feed.beginTransition(1, 1, 0.1)
    feed.enqueue(1, 2, segment(240, 1000))
    pump()
    val output = host.current!!
    assertEquals(1, output.continuationFlushes)
    assertEquals(1, output.flushes)
  }

  @Test
  fun `stops writing at the high-water mark and continues as the track drains`() {
    feed.openSession(1, settings)
    var seq = 1L
    repeat(40) { feed.enqueue(1, seq++, segment(rate / 2, 500)) }
    pump()
    val output = host.current!!
    assertTrue(output.bufferedMs() >= LocalAudioFeed.HIGH_WATER_MS)
    assertTrue(output.bufferedMs() < LocalAudioFeed.HIGH_WATER_MS + 100)
    val before = output.writtenFrames
    advance(2000)
    assertTrue(output.writtenFrames > before)
    assertTrue(output.bufferedMs() < LocalAudioFeed.HIGH_WATER_MS + 100)
  }

  @Test
  fun `a flush drops what is queued, here and in the track, and ignores late arrivals it covered`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(1000, 100))
    pump()
    feed.enqueue(1, 3, segment(1000, 300))
    feed.flush(1, 4)
    feed.enqueue(1, 2, segment(1000, 200))
    feed.enqueue(1, 5, segment(1000, 400))
    pump()
    val output = host.current!!
    assertEquals(1, output.flushes)
    val samples = output.samples()
    assertEquals(4000, samples.size)
    assertEquals(400, samples.last().toInt())
    assertEquals(1000L, feed.stats(1)!!.writtenFrames)
  }

  @Test
  fun `audio sent after a flush is kept even when it arrives before the flush`() {
    // PCM crosses on the binary port and the flush on the Capacitor bridge, so after a seek the new
    // audio can overtake the flush that was sent before it. The flush used to clear it anyway.
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(1000, 100))
    pump()
    feed.enqueue(1, 3, segment(1000, 300))
    feed.enqueue(1, 4, segment(1000, 400))
    feed.flush(1, 2)
    pump()
    val samples = host.current!!.samples()
    assertEquals(1, host.current!!.flushes)
    assertEquals(listOf(100, 300, 400), samples.map { it.toInt() }.distinct())
    assertEquals(2000L, feed.stats(1)!!.writtenFrames)
  }

  @Test
  fun `a fade-in sent before the first audio applies to it whichever arrives first`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 2, segment(rate / 5, 10000))
    pump()
    feed.fadeIn(1, 1, 100)
    pump()
    val left = host.current!!.samples().filterIndexed { i, _ -> i % 2 == 0 }
    assertTrue("the first sample was ${left[0]}", left[0] < 300)
  }

  @Test
  fun `the clock is what was written less what the track still holds`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate, 100))
    pump()
    assertEquals(0L, feed.stats(1)!!.playedFrames)
    advance(500)
    val played = feed.stats(1)!!.playedFrames
    assertTrue("played $played", played in (rate / 2 - 1000)..(rate / 2 + 1000))
  }

  @Test
  fun `holds the track on pause and lets it continue from the same sample on resume`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate, 100))
    pump()
    advance(200)
    feed.pause(1)
    pump()
    val held = feed.stats(1)!!.playedFrames
    advance(1000)
    assertEquals(held, feed.stats(1)!!.playedFrames)
    assertTrue(host.current!!.paused)
    feed.resume(1)
    advance(200)
    assertTrue(feed.stats(1)!!.playedFrames > held)
  }

  @Test
  fun `the newest session to write takes the track, and the older one goes quiet`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(1000, 111))
    pump()
    feed.openSession(2, settings)
    feed.enqueue(2, 1, segment(1000, 222))
    feed.enqueue(1, 2, segment(1000, 999))
    pump()
    val samples = host.current!!.samples()
    assertEquals(4000, samples.size)
    assertTrue(samples.none { it.toInt() == 999 })
    assertTrue(feed.stats(1)!!.superseded)
    assertTrue(feed.stats(2)!!.active)
    assertEquals(1, host.opened.size)
  }

  @Test
  fun `a superseded session cannot flush or close the track its successor is playing`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(1000, 111))
    pump()
    feed.openSession(2, settings)
    feed.enqueue(2, 1, segment(1000, 222))
    pump()
    feed.flush(1, 2)
    feed.close(1)
    pump()
    assertEquals(0, host.current!!.flushes)
    assertTrue(host.closed.isEmpty())
    feed.close(2)
    pump()
    assertEquals(1, host.closed.size)
  }

  @Test
  fun `a track with different settings is replaced, one with the same settings is inherited`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(100, 1))
    pump()
    feed.openSession(2, settings.copy(primeMs = 900))
    feed.enqueue(2, 1, segment(100, 2))
    pump()
    assertEquals(1, host.opened.size)
    feed.openSession(3, settings.copy(sampleRate = 44100))
    feed.enqueue(3, 1, segment(100, 3))
    pump()
    assertEquals(2, host.opened.size)
  }

  @Test
  fun `the listener's level survives the track being re-opened`() {
    feed.setGain(0.25)
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(100, 1))
    pump()
    assertEquals(0.25, host.current!!.lastGain, 1e-9)
    feed.openSession(2, settings.copy(sampleRate = 44100))
    feed.enqueue(2, 1, segment(100, 1))
    pump()
    assertEquals(0.25, host.current!!.lastGain, 1e-9)
    feed.setGain(4.0)
    pump()
    assertEquals(1.0, host.current!!.lastGain, 1e-9)
  }

  @Test
  fun `fades in from silence over the incoming tune's own audio`() {
    feed.openSession(1, settings)
    feed.fadeIn(1, 1, 100)
    feed.enqueue(1, 2, segment(rate / 5, 10000))
    pump()
    val left = host.current!!.samples().filterIndexed { i, _ -> i % 2 == 0 }
    assertTrue(left[0] < 300)
    assertTrue(left[rate / 20] in 4000..6000)
    assertEquals(10000, left[rate / 10 + 10].toInt())
    assertEquals(10000, left.last().toInt())
  }

  @Test
  fun `a zero-length fade is an immediate level change`() {
    feed.openSession(1, settings)
    feed.fade(1, 1, 0.5, 0)
    feed.enqueue(1, 2, segment(100, 10000))
    pump()
    assertTrue(host.current!!.samples().all { it.toInt() == 5000 })
  }

  @Test
  fun `crossfade - the outgoing tune plays on at full level until the incoming one has audio, then fades under it`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate * 2, 8000))
    pump()
    advance(100)
    feed.beginTransition(1, 2, 4.0)
    feed.openSession(2, settings)
    feed.takeTail(1, 3, 7, 4.0)
    feed.release(1, 4)
    feed.adoptTail(2, 1, 7, 0.5)
    feed.fadeIn(2, 2, 500)
    advance(300)
    val output = host.current!!
    assertTrue(output.flushes >= 1)
    val tailOnly = output.samples()
    assertTrue(tailOnly.isNotEmpty())
    assertTrue(tailOnly.takeLast(100).all { it.toInt() == 8000 })
    val before = tailOnly.size
    feed.enqueue(2, 3, segment(rate, 4000))
    advance(1000)
    val mixed = output.samples().drop(before).filterIndexed { i, _ -> i % 2 == 0 }
    assertTrue("starts with the outgoing tune near full level", mixed.first() in 7800..8100)
    val half = mixed[rate / 4]
    assertTrue("halfway through both fades the sum is about half of each: $half", half in 5500..6500)
    assertEquals(4000, mixed[rate / 2 + 100].toInt())
  }

  @Test
  fun `crossfade - the recovered tail begins at the playhead, never at audio already heard`() {
    feed.openSession(1, settings)
    var seq = 1L
    for (i in 0 until 20) feed.enqueue(1, seq++, segment(rate / 10, 100 + i))
    pump()
    advance(1000)
    val played = feed.stats(1)!!.playedFrames
    feed.beginTransition(1, seq++, 4.0)
    pump()
    val output = host.current!!
    assertEquals(1, output.flushes)
    val firstRecovered = output.samples()[rate * 2 * 2].toInt()
    val playingSlice = 100 + (played / (rate / 10)).toInt()
    assertTrue("recovery resumed at $firstRecovered, the playhead was in $playingSlice", firstRecovered == playingSlice)
  }

  @Test
  fun `crossfade - the recovered audio carries on from the last frame heard, even while the player commits a block`() {
    // On a Pixel 4 the player committed one 192-frame block to the track between the transition reading
    // the ring's depth and flushing it. That block was played and recovered as well: a click at the start
    // of every crossfade, a phase jump of 192 frames in the outgoing tune.
    host.racingFrames = 192
    feed.openSession(1, settings)
    var seq = 1L
    val counting = ByteArray(rate * 2 * 4)
    for (i in 0 until rate * 2) {
      val value = i % 30000
      counting[i * 4] = (value and 0xFF).toByte()
      counting[i * 4 + 1] = ((value shr 8) and 0xFF).toByte()
      counting[i * 4 + 2] = counting[i * 4]
      counting[i * 4 + 3] = counting[i * 4 + 1]
    }
    feed.enqueue(1, seq++, Segment(LocalAudioFeed.bytesSource(counting), 0, (rate * 2).toLong()))
    pump()
    advance(500)
    val output = host.current!!
    val writtenBefore = output.samples().size / 2
    feed.beginTransition(1, seq++, 4.0)
    pump()
    val left = output.samples().filterIndexed { i, _ -> i % 2 == 0 }
    val lastHeard = left[(output.heardAtFlush - 1).toInt()].toInt()
    val firstRecovered = left[writtenBefore].toInt()
    assertEquals("the recovered audio repeats or skips what was heard", (lastHeard + 1) % 30000, firstRecovered)
  }

  @Test
  fun `a transition refills the ring at once even while the track is deeper than the transition high water`() {
    // The flush empties the ring and leaves the track full. With 400 ms in the track the feed waited for it
    // to drain under 250 ms, and the pipeline's player, finding the ring empty, wrote silence instead.
    host.trackMs = 400.0
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate * 2, 8000))
    pump()
    advance(200)
    val output = host.current!!
    feed.beginTransition(1, 2, 4.0)
    feed.runOnce()
    assertTrue("the ring was left empty after the flush: ${output.ringMs()} ms", output.ringMs() > 0.0)
  }

  @Test
  fun `crossfade Off plays the outgoing tail at full level during a slow open then fades it over 10 ms on the same track`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate * 2, 8000))
    pump()
    advance(200)
    val output = host.current!!
    val before = output.samples().size / 2
    feed.beginTransition(1, 2, 4.01)
    advance(800)
    val waiting = output.samples().filterIndexed { i, _ -> i % 2 == 0 }.drop(before)
    assertTrue("the outgoing tail kept playing during the open", waiting.size >= rate * 8 / 10)
    assertTrue("the outgoing tail was not ramped down before the open", waiting.all { it.toInt() == 8000 })
    val handoff = output.samples().size / 2
    feed.openSession(2, settings)
    feed.takeTail(1, 3, 9, 4.01)
    feed.release(1, 4)
    feed.adoptTail(2, 1, 9, 0.01)
    feed.enqueue(2, 2, segment(rate / 10, 3000))
    advance(300)
    assertEquals("the next tune reopened the track", 1, host.opened.size)
    val after = output.samples().filterIndexed { i, _ -> i % 2 == 0 }.drop(handoff)
    val outgoing = after.take(rate / 100).map { it - 3000 }
    assertTrue("the cut starts near full level: ${outgoing.first()}", outgoing.first() > 7000)
    assertTrue("the cut ends near silence: ${outgoing.last()}", outgoing.last() < 200)
    assertTrue("the cut only falls", outgoing.zipWithNext().all { (a, b) -> b <= a })
    assertEquals("only the next tune after the ramp", 3000, after[rate / 100 + 10].toInt())
  }

  @Test
  fun `a listener's skip plays the outgoing tune on during the open, then cuts the track before the next tune's first audio`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate * 2, 8000))
    pump()
    advance(200)
    val output = host.current!!
    feed.beginTransition(1, 2, 4.01, cut = true)
    advance(300)
    assertEquals("the track was cut before the next tune had audio", 0, output.cuts)
    feed.openSession(2, settings)
    feed.takeTail(1, 3, 9, 4.01)
    feed.release(1, 4)
    feed.adoptTail(2, 1, 9, 0.01)
    feed.enqueue(2, 2, segment(rate / 10, 3000))
    advance(300)
    assertEquals("the track was not cut once", 1, output.cuts)
    val afterCut = left(output, output.writtenAtCut.toInt())
    assertTrue("nothing written after the cut", afterCut.isNotEmpty())
    assertTrue("the outgoing tune was mixed under the next one: ${afterCut.distinct()}", afterCut.all { it == 3000 })
  }

  @Test
  fun `a transition that is not a cut never cuts the track`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate * 2, 8000))
    pump()
    advance(200)
    val output = host.current!!
    feed.beginTransition(1, 2, 4.01)
    feed.openSession(2, settings)
    feed.takeTail(1, 3, 9, 4.01)
    feed.release(1, 4)
    feed.adoptTail(2, 1, 9, 0.01)
    feed.enqueue(2, 2, segment(rate / 10, 3000))
    advance(300)
    assertEquals(0, output.cuts)
  }

  private fun left(output: FakeOutput, from: Int = 0) = output.samples().filterIndexed { i, _ -> i % 2 == 0 }.drop(from).map { it.toInt() }

  /** The next tune's level: negative, so no step of the outgoing tune's declick can be mistaken for it. */
  private val NEXT = -3000

  /**
   * A tune whose songlength is 2.5 s, rendered on past it (8000 up to the songlength, 9000 after), 1 s
   * played, then a play-out transition for the rest: returns the output and where the transition began.
   */
  private fun playOutFromOneSecondIn(): Pair<FakeOutput, Int> {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate * 5 / 2, 8000))
    feed.enqueue(1, 2, segment(rate * 2, 9000))
    pump()
    advance(1000)
    val output = host.current!!
    val remaining = 2.5 - feed.stats(1)!!.playedFrames.toDouble() / rate
    val before = output.samples().size / 2
    feed.beginTransition(1, 3, remaining, 0.01)
    pump()
    return output to before
  }

  @Test
  fun `crossfade Off at a tune's end plays it to its songlength, then the next tune, with no gap and no audio past it`() {
    val (output, before) = playOutFromOneSecondIn()
    feed.openSession(2, settings)
    advance(300)
    feed.takeTail(1, 4, 9, 4.01)
    feed.release(1, 5)
    feed.adoptTail(2, 1, 9, 0.01)
    feed.enqueue(2, 2, segment(rate, NEXT))
    advance(3000)
    val heard = left(output, before)
    val firstOfNext = heard.indexOf(NEXT)
    assertEquals("the outgoing tune played on to its songlength", rate * 3 / 2, firstOfNext)
    assertTrue("audio past the songlength was played", heard.none { it == 9000 })
    assertTrue("the outgoing tune was cut before its end", heard.take(firstOfNext - rate / 100).all { it == 8000 })
    val declick = heard.subList(firstOfNext - rate / 100, firstOfNext)
    assertTrue("the end ramps down: ${declick.first()}..${declick.last()}", declick.first() > 7000 && declick.last() < 100)
    assertTrue("the end only falls", declick.zipWithNext().all { (a, b) -> b <= a })
    assertEquals("the next tune follows whole", rate, heard.drop(firstOfNext).count { it == NEXT })
  }

  @Test
  fun `crossfade Off at a tune's end - the next tune's clock starts with its own audio, not with the play-out`() {
    playOutFromOneSecondIn()
    feed.openSession(2, settings)
    feed.takeTail(1, 4, 9, 4.01)
    feed.release(1, 5)
    feed.adoptTail(2, 1, 9, 0.01)
    feed.enqueue(2, 2, segment(rate, NEXT))
    advance(1000)
    assertEquals("the play-out is not the next tune's audio", 0L, feed.stats(2)!!.playedFrames)
    advance(3000)
    assertEquals(rate.toLong(), feed.stats(2)!!.playedFrames)
  }

  @Test
  fun `crossfade Off at a tune's end - a next tune that is late finds the outgoing one ended on its declick`() {
    val (output, before) = playOutFromOneSecondIn()
    feed.openSession(2, settings)
    advance(2000)
    val heard = left(output, before)
    assertEquals("the outgoing tune played on to its songlength", rate * 3 / 2, heard.size)
    assertTrue("it ends at silence, not on a step: ${heard.last()}", heard.last() < 100)
    feed.takeTail(1, 4, 9, 4.01)
    feed.release(1, 5)
    feed.adoptTail(2, 1, 9, 0.01)
    feed.enqueue(2, 2, segment(rate / 10, NEXT))
    advance(500)
    assertEquals("nothing past the songlength, then the next tune", List(rate / 10) { NEXT }, left(output, before + heard.size))
  }

  @Test
  fun `crossfade Off at a tune's end counts what the track still holds as played out already`() {
    host.trackMs = 200.0
    val (output, before) = playOutFromOneSecondIn()
    advance(2000)
    val written = left(output, before)
    assertEquals("the track's 200 ms plus what was written after it", rate * 3 / 2 - rate / 5, written.size)
  }

  @Test
  fun `a seek in the next tune drops what is left of the previous tune's play-out`() {
    playOutFromOneSecondIn()
    feed.openSession(2, settings)
    feed.takeTail(1, 4, 9, 4.01)
    feed.release(1, 5)
    feed.adoptTail(2, 1, 9, 0.01)
    feed.enqueue(2, 2, segment(rate, NEXT))
    advance(200)
    val output = host.current!!
    val atSeek = output.samples().size / 2
    feed.flush(2, 3)
    feed.enqueue(2, 4, segment(rate / 10, 4000))
    advance(1000)
    assertEquals("only the new position after the seek", List(rate / 10) { 4000 }, left(output, atSeek))
  }

  @Test
  fun `crossfade - clamps rather than wraps when both tunes peak together`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate, 30000))
    pump()
    feed.beginTransition(1, 2, 2.0)
    feed.openSession(2, settings)
    feed.takeTail(1, 3, 1, 2.0)
    feed.release(1, 4)
    feed.adoptTail(2, 1, 1, 1.0)
    feed.enqueue(2, 2, segment(rate / 10, 30000))
    advance(400)
    assertTrue(host.current!!.samples().all { it.toInt() >= 0 })
    assertTrue(host.current!!.samples().any { it.toInt() == 32767 })
  }

  @Test
  fun `crossfade - a spent tail writes no silence of its own`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate / 10, 5000))
    pump()
    feed.beginTransition(1, 2, 1.0)
    feed.openSession(2, settings)
    feed.takeTail(1, 3, 1, 1.0)
    feed.release(1, 4)
    feed.adoptTail(2, 1, 1, 1.0)
    advance(2000)
    val samples = host.current!!.samples()
    assertTrue(samples.takeLast(20).all { it.toInt() == 5000 })
  }

  @Test
  fun `judges silence by what has reached the speaker, not by what is still queued`() {
    feed.openSession(1, settings)
    var seq = 1L
    feed.fade(1, seq++, 0.0, 0)
    repeat(26) { feed.enqueue(1, seq++, audible(rate / 2)) }
    pump()
    assertTrue(feed.stats(1)!!.silentSeconds >= 12.0)
    assertFalse(feed.stats(1)!!.silentFault)
    advance(13_000, step = 50)
    assertTrue(feed.stats(1)!!.silentFault)
    feed.resetSilence(1)
    pump()
    assertEquals(0.0, feed.stats(1)!!.silentSeconds, 1e-9)
  }

  @Test
  fun `a tune that is itself silent for a long stretch is not a fault`() {
    feed.openSession(1, settings)
    var seq = 1L
    feed.enqueue(1, seq++, audible(rate))
    repeat(40) { feed.enqueue(1, seq++, segment(rate / 2, 0)) }
    pump()
    advance(25_000, step = 50)
    assertTrue(feed.stats(1)!!.silentSeconds >= 12.0)
    assertFalse(feed.stats(1)!!.silentFault)
  }

  @Test
  fun `re-opens a track that stops consuming, and says so through the stats`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate * 2, 100))
    pump()
    host.current!!.pause()
    advance(7000, step = 100)
    assertEquals(1, feed.stats(1)!!.reopens)
    assertTrue(logged.any { it.contains("stopped consuming") })
  }

  @Test
  fun `leaves an idle track alone while the pipeline keeps it full of silence`() {
    // With nothing left to play the pipeline conceals silence into the track, so the track's depth
    // holds steady; read as "not draining" it closed a healthy track during every long seek.
    host.trackMs = 80.0
    host.concealing = true
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(100, 100))
    pump()
    advance(7000, step = 100)
    assertEquals(0, feed.stats(1)!!.reopens)
  }

  @Test
  fun `crossfade - recovers only what the ring holds, so the track's own buffer is not played twice`() {
    host.trackMs = 100.0
    feed.openSession(1, settings)
    var seq = 1L
    for (i in 0 until 20) feed.enqueue(1, seq++, segment(rate / 10, 100 + i))
    pump()
    advance(1000)
    val played = feed.stats(1)!!.playedFrames
    feed.beginTransition(1, seq++, 4.0)
    pump()
    val output = host.current!!
    val firstRecovered = output.samples()[rate * 2 * 2].toInt()
    val expected = 100 + ((played + rate / 10) / (rate / 10)).toInt()
    assertEquals("recovery has to begin after the 100 ms the track still plays", expected, firstRecovered)
  }

  @Test
  fun `closing a session that never wrote leaves its predecessor's track alone`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate, 100))
    pump()
    feed.openSession(2, settings)
    feed.close(2)
    pump()
    assertTrue(host.closed.isEmpty())
    assertTrue(feed.stats(1)!!.active)
  }

  @Test
  fun `a pause that arrives before the track opens holds once it does`() {
    feed.openSession(1, settings)
    feed.pause(1)
    feed.enqueue(1, 1, segment(rate, 100))
    pump()
    assertTrue(host.current!!.paused)
  }

  @Test
  fun `crossfade - a tail shorter than its fade ramps to silence over what is left`() {
    feed.openSession(1, settings)
    // One second of the outgoing tune, a two-second fade, and the incoming tune silent for the first
    // 300 ms: the tail plays on at full level meanwhile, leaving well under the fade it was given.
    feed.enqueue(1, 1, segment(rate, 8000))
    pump()
    feed.beginTransition(1, 2, 4.0)
    feed.openSession(2, settings)
    feed.takeTail(1, 3, 7, 4.0)
    feed.release(1, 4)
    feed.adoptTail(2, 1, 7, 2.0)
    advance(300)
    val output = host.current!!
    val before = output.samples().size
    feed.enqueue(2, 2, segment(rate, 0))
    advance(1000)
    val mixed = output.samples().drop(before).filterIndexed { i, _ -> i % 2 == 0 }.map { it.toInt() }
    val tailLeft = mixed.indexOfFirst { it == 0 }
    assertTrue("the tail ran on for ${tailLeft} frames", tailLeft in rate / 5..rate * 3 / 4)
    assertTrue("the tail was cut at ${mixed[tailLeft - 1]}, not faded out", mixed[tailLeft - 1] < 300)
  }

  @Test
  fun `a gap that opens after an earlier one was filled still gets its full wait`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(100, 1))
    feed.enqueue(1, 3, segment(100, 3))
    feed.enqueue(1, 6, segment(100, 6))
    pump()
    advance(1500)
    feed.enqueue(1, 2, segment(100, 2))
    pump()
    advance(800)
    feed.enqueue(1, 4, segment(100, 4))
    feed.enqueue(1, 5, segment(100, 5))
    advance(200)
    assertEquals(0, feed.stats(1)!!.missingSegments)
    assertEquals(listOf(1, 2, 3, 4, 5, 6), host.current!!.samples().map { it.toInt() }.distinct())
  }

  @Test
  fun `a tail that never comes holds the incoming tune back only for the gap timeout`() {
    feed.openSession(2, settings)
    feed.adoptTail(2, 1, 99, 1.0)
    feed.enqueue(2, 2, segment(100, 5))
    advance(1000)
    assertTrue(host.current == null || host.current!!.samples().isEmpty())
    advance(1500)
    assertTrue(host.current!!.samples().any { it.toInt() == 5 })
    assertTrue(logged.any { it.contains("adopt tail") })
  }

  @Test
  fun `leaves a draining track alone`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(rate * 8, 100))
    pump()
    advance(7000, step = 100)
    assertEquals(0, feed.stats(1)!!.reopens)
  }

  @Test
  fun `tries the open again after a failure rather than staying silent`() {
    host.failNextOpens = 1
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(100, 1))
    pump()
    assertTrue(host.opened.isEmpty())
    assertEquals(1, feed.stats(1)!!.openFailures)
    advance(300)
    assertEquals(100L, host.current!!.writtenFrames)
  }

  @Test
  fun `stops writing into a track another player has taken over`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(1000, 1))
    pump()
    val ours = host.current!!
    host.current = FakeOutput(clock, rate)
    feed.enqueue(1, 2, segment(1000, 2))
    pump()
    assertEquals(1000L, ours.writtenFrames)
    assertEquals(0L, host.current!!.writtenFrames)
    feed.openSession(2, settings)
    feed.enqueue(2, 1, segment(1000, 3))
    pump()
    assertEquals(2, host.opened.size)
  }

  @Test
  fun `reads native buffers in place, from any start frame`() {
    val store = PcmStore()
    val buffer = store.create(rate, retained = true, blockFrames = 64)
    buffer.appendBytes(pcm(200, 7), 0, 800)
    feed.openSession(1, settings)
    feed.enqueue(1, 1, Segment(LocalAudioFeed.bufferSource(buffer), 150, 50))
    pump()
    assertEquals(50L, host.current!!.writtenFrames)
  }

  @Test
  fun `reset forgets every session`() {
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(100, 1))
    pump()
    feed.reset()
    feed.openSession(1, settings)
    feed.enqueue(1, 1, segment(100, 2))
    pump()
    assertEquals(2, host.opened.size)
    assertEquals(100L, host.current!!.writtenFrames)
  }

  @Test
  fun `a running feed thread drains its inbox and stops cleanly`() {
    val realHost = FakeHost(clock, rate)
    val threaded = LocalAudioFeed(realHost)
    threaded.start()
    threaded.openSession(1, settings)
    threaded.enqueue(1, 1, segment(100, 1))
    val deadline = System.currentTimeMillis() + 5000
    while (realHost.current?.writtenFrames != 100L && System.currentTimeMillis() < deadline) Thread.sleep(5)
    threaded.stop()
    assertEquals(100L, realHost.current!!.writtenFrames)
  }
}
