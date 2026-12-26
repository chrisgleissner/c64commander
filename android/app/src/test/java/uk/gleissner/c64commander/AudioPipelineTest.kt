/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.media.AudioTrack
import android.os.Build
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyInt
import org.mockito.Mockito.doThrow
import org.mockito.Mockito.mock
import org.mockito.Mockito.times
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.robolectric.RobolectricTestRunner

/**
 * The crackling gate.
 *
 * "Does it crackle" is not a judgement to leave to a listener, so it is expressed here as a number:
 * the **milliseconds of audio per second that the listener did not hear as sent** — silence the
 * pipeline had to invent because nothing had arrived, plus PCM it had to throw away because it could
 * not be played in time. On a Pixel 4 against a c64u the shipped pipeline scored roughly 40 ms/s
 * concealed and 30 ms/s discarded, which is what the user hears.
 *
 * The input is not invented. `StreamArrivalMonitor` on the phone measured the mirror's audio arriving
 * with a mean gap of 4.05 ms but a **maximum of 118.7 ms**, in clumps of up to **29 packets**, while
 * the identical stream sampled on the wire from a wired host arrived every 4.00 ms (p99 4.14 ms) with
 * no clumping and no loss. So the burst pattern replayed below is the real Wi-Fi delivery pattern,
 * and a pipeline that survives it survives the rig.
 *
 * The speaker is modelled as what an `AudioTrack` actually is: a bounded buffer drained at exactly
 * the sample rate, whose blocking write returns only as the DAC makes room. That is what paces the
 * pipeline in production, so it has to be what paces it here.
 */
@RunWith(RobolectricTestRunner::class)
class AudioPipelineTest {
  private val sampleRate = 47983

  /**
   * Speaker silence tolerated per second, against the wall clock. A loaded host can deschedule the
   * player thread for a few milliseconds; a pipeline that cannot keep up dries the speaker for tens of
   * milliseconds every second (a feed 10% slower than the speaker drains: about 90 ms/s).
   */
  private val STARVED_MS_PER_S = 10.0

  /** [CushionDrift.STARTUP_DRAIN_DRIFT] plus the converter's slew: the depth a stream started with. */
  private val STARTUP_BOUND = 1.0021

  private val bytesPerFrame = 4

  private val TONE_AMPLITUDE = 12000

  /** One mirror datagram's worth of PCM: 192 stereo frames = 4.00 ms. */
  private val packetFrames = 192
  private val packet = ByteArray(packetFrames * bytesPerFrame) { (it % 251).toByte() }

  /**
   * A stand-in for the speaker: a buffer of [capacityFrames] drained at the sample rate.
   *
   * `write` blocks while the buffer is full, exactly as `WRITE_BLOCKING` does, which is what gives
   * the pipeline its pacing. Nothing here models the *content* — the pipeline's job is to keep the
   * speaker fed, and whether it managed that is the only thing under test.
   */
  private class FakeSpeaker(
      private val sampleRate: Int,
      /** Keep what was played, so a test can ask what the listener actually heard. */
      private val record: Boolean = false,
      /** The DAC's time source; a [VirtualClock] shared with the pipeline makes a run independent of host load. */
      private val clock: PipelineClock = PipelineClock.SYSTEM,
  ) {
    /**
     * Set from the buffer size the pipeline actually asks for.
     *
     * It used to be passed in independently, and the mismatch mattered: the pipeline primed its ring
     * for the buffer it believed the speaker had, the fake then swallowed three times that, and the
     * cushion started life empty. A speaker model that does not hold what it was asked to hold tests
     * a pipeline nobody ships.
     */
    @Volatile private var capacityFrames = 1
    val track: AudioTrack = mock(AudioTrack::class.java)
    val played = java.io.ByteArrayOutputStream()
    @Volatile private var startedAtNanos = 0L
    @Volatile private var framesWritten = 0L
    @Volatile var underruns = 0
      private set

    /**
     * How long the DAC played silence because the buffer was empty, in total.
     *
     * A duration, not a count: a host that deschedules the player thread for a millisecond dries the
     * speaker once, which a count reports exactly like a pipeline that cannot keep up. Real starvation
     * costs tens of milliseconds per second; a scheduling hiccup costs a few.
     */
    @Volatile private var starvedFrames = 0L
    val starvedMs: Double
      get() = starvedFrames * 1000.0 / sampleRate

    /** Frozen while the track is paused, exactly as a real AudioTrack's head position is. */
    @Volatile private var pausedAtFrames = -1L

    @Volatile var flushes = 0
      private set

    /** Flushed and not yet refilled to its start threshold, as AudioFlinger holds such a track. */
    @Volatile private var filling = false
    @Volatile private var startThresholdFrames: Int? = null
    /** When a flushed track began playing again. */
    @Volatile var restartedAtNanos = 0L
      private set

    /** Frames handed to the track and not yet played: what the listener still has to sit through. */
    val queuedFrames: Long
      get() = framesWritten - framesPlayed()

    /** How much was queued ahead of the first non-silent write: how long until that audio is heard. */
    @Volatile var queuedAheadOfFirstSound = -1L
      private set

    private fun framesPlayed(): Long {
      if (startedAtNanos == 0L) return 0
      if (pausedAtFrames >= 0) return minOf(pausedAtFrames, framesWritten)
      val elapsed = clock.nanoTime() - startedAtNanos
      val played = elapsed * sampleRate / 1_000_000_000L
      return minOf(played, framesWritten)
    }

    /** Hand this to the pipeline: it records the requested buffer size and returns the mock track. */
    val factory: (Int, Int) -> AudioTrack = { _, bufferBytes ->
      capacityFrames = maxOf(1, bufferBytes / 4)
      track
    }

    init {
      `when`(track.bufferSizeInFrames).thenAnswer { capacityFrames }
      `when`(track.sampleRate).thenReturn(sampleRate)
      `when`(track.channelCount).thenReturn(2)
      `when`(track.play()).thenAnswer {
        if (filling) {
          pausedAtFrames = -1
          startedAtNanos = 0L
          return@thenAnswer null
        }
        // A resume continues from the head position the pause froze; only a first start is from zero.
        startedAtNanos =
            if (pausedAtFrames >= 0) clock.nanoTime() - pausedAtFrames * 1_000_000_000L / sampleRate
            else clock.nanoTime()
        pausedAtFrames = -1
        null
      }
      `when`(track.pause()).thenAnswer {
        pausedAtFrames = framesPlayed()
        null
      }
      `when`(track.flush()).thenAnswer {
        // Only a stopped or paused track flushes; the queue goes and the head position returns to zero.
        // AudioFlinger then holds it silent until it is filled to its start threshold again.
        if (pausedAtFrames >= 0) {
          flushes++
          framesWritten = 0
          pausedAtFrames = 0
          filling = true
        }
        null
      }
      `when`(track.setStartThresholdInFrames(anyInt())).thenAnswer { call ->
        startThresholdFrames = call.getArgument<Int>(0)
        startThresholdFrames
      }
      `when`(track.playbackHeadPosition).thenAnswer { framesPlayed().toInt() }
      `when`(track.underrunCount).thenAnswer { underruns }
      `when`(track.write(any(ByteArray::class.java), anyInt(), anyInt(), anyInt())).thenAnswer { call ->
        val data = call.getArgument<ByteArray>(0)
        val offset = call.getArgument<Int>(1)
        val length = call.getArgument<Int>(2)
        val frames = length / 4
        while (startedAtNanos != 0L && framesWritten - framesPlayed() + frames > capacityFrames) {
          clock.park(1_000_000L)
        }
        // The buffer ran dry before this write arrived: the DAC pulled silence, which is precisely
        // what AudioTrack reports as an underrun. Playback resumes from here, as a real track's does,
        // so the silence is counted once rather than on every write that follows it.
        if (startedAtNanos != 0L && pausedAtFrames < 0 && framesWritten <= framesPlayed()) {
          underruns++
          val dryFrames = (clock.nanoTime() - startedAtNanos) * sampleRate / 1_000_000_000L - framesWritten
          if (dryFrames > 0) {
            starvedFrames += dryFrames
            startedAtNanos += dryFrames * 1_000_000_000L / sampleRate
          }
        }
        if (filling && framesWritten + frames >= (startThresholdFrames ?: capacityFrames)) {
          filling = false
          startedAtNanos = clock.nanoTime() - framesWritten * 1_000_000_000L / sampleRate
          restartedAtNanos = clock.nanoTime()
        }
        if (queuedAheadOfFirstSound < 0 && (offset until offset + length).any { data[it] != 0.toByte() }) {
          queuedAheadOfFirstSound = framesWritten - framesPlayed()
        }
        framesWritten += frames
        if (record) synchronized(played) { played.write(data, offset, length) }
        length
      }
    }
  }

  /**
   * Replay a bursty arrival pattern and report the defect rate over the settled tail of the run.
   *
   * The tail is what matters: any pipeline concedes something while it is priming, and judging it on
   * the first second would grade the startup transient instead of the steady state the listener
   * actually spends the tune in.
   */
  private fun runBurstyFeed(
      targetLatencyMs: Int,
      seconds: Int,
      stallEveryMs: Int,
      stallMs: Int,
  ): Defects {
    val speaker = FakeSpeaker(sampleRate)
    val pipeline = AudioPipeline(sampleRate, targetLatencyMs, trackFactory = speaker.factory)
    try {
      pipeline.start()
      val settleAt = System.nanoTime() + 2_000_000_000L
      val endAt = System.nanoTime() + seconds * 1_000_000_000L
      var baseline: AudioPipelineStats? = null
      var baselineAtNanos = 0L
      var starvedAtBaseline = 0.0
      var owedNanos = 0L
      var sinceStallNanos = 0L
      var nextPacketAtNanos = System.nanoTime()

      while (System.nanoTime() < endAt) {
        if (baseline == null && System.nanoTime() >= settleAt) {
          baseline = pipeline.stats()
          baselineAtNanos = System.nanoTime()
          starvedAtBaseline = speaker.starvedMs
        }
        val now = System.nanoTime()
        if (now < nextPacketAtNanos) {
          Thread.sleep(1)
          continue
        }
        // The stall: nothing for `stallMs`, then everything that was owed, back to back. Wi-Fi
        // power-save holds multicast at the access point and releases it in one clump like this.
        if (sinceStallNanos >= stallEveryMs * 1_000_000L) {
          sinceStallNanos = 0
          Thread.sleep(stallMs.toLong())
          owedNanos += stallMs * 1_000_000L
          val owedPackets = (owedNanos / (packetFrames * 1_000_000_000L / sampleRate)).toInt()
          repeat(owedPackets) { pipeline.offer(packet, 0, packet.size) }
          owedNanos = 0
          nextPacketAtNanos = System.nanoTime()
          continue
        }
        pipeline.offer(packet, 0, packet.size)
        val step = packetFrames * 1_000_000_000L / sampleRate
        nextPacketAtNanos += step
        sinceStallNanos += step
      }

      val start = baseline ?: pipeline.stats()
      val end = pipeline.stats()
      val elapsedS = (System.nanoTime() - maxOf(baselineAtNanos, 1L)) / 1_000_000_000.0
      return Defects(
          concealedMsPerSecond = (end.concealedMs - start.concealedMs) / elapsedS,
          starvedMsPerSecond = (speaker.starvedMs - starvedAtBaseline) / elapsedS,
          droppedMsPerSecond =
              ((end.droppedBytes - start.droppedBytes) / bytesPerFrame.toDouble() / sampleRate * 1000.0) / elapsedS,
          bufferedMs = end.bufferedMs,
          driftCorrection = end.driftCorrection,
      )
    } finally {
      pipeline.close()
    }
  }

  /** Feed one packet every 4 ms with a periodic stall-then-clump, as Wi-Fi actually delivers it. */
  private fun feedBursty(pipeline: AudioPipeline, seconds: Int, stallEveryMs: Int, stallMs: Int) {
    val endAt = System.nanoTime() + seconds * 1_000_000_000L
    val stepNanos = packetFrames * 1_000_000_000L / sampleRate
    var next = System.nanoTime()
    var sinceStall = 0L
    while (System.nanoTime() < endAt) {
      if (System.nanoTime() < next) {
        Thread.sleep(1)
        continue
      }
      if (sinceStall >= stallEveryMs * 1_000_000L) {
        sinceStall = 0
        Thread.sleep(stallMs.toLong())
        repeat((stallMs * 1_000_000L / stepNanos).toInt()) { pipeline.offer(packet, 0, packet.size) }
        next = System.nanoTime()
        continue
      }
      pipeline.offer(packet, 0, packet.size)
      next += stepNanos
      sinceStall += stepNanos
    }
  }

  /** Feed evenly, optionally at a rate that does not match what the speaker drains. */
  private fun feedEven(pipeline: AudioPipeline, seconds: Int, rateMultiplier: Double) {
    val endAt = System.nanoTime() + seconds * 1_000_000_000L
    val stepNanos = (packetFrames * 1_000_000_000L / sampleRate / rateMultiplier).toLong()
    var next = System.nanoTime()
    while (System.nanoTime() < endAt) {
      if (System.nanoTime() < next) {
        Thread.sleep(1)
        continue
      }
      pipeline.offer(packet, 0, packet.size)
      next += stepNanos
    }
  }

  /** Feed a continuous stereo sine at the source rate, in real time. */
  private fun feedTone(pipeline: AudioPipeline, hz: Double, seconds: Int) {
    val endAt = System.nanoTime() + seconds * 1_000_000_000L
    val stepNanos = packetFrames * 1_000_000_000L / sampleRate
    val buf = ByteArray(packetFrames * bytesPerFrame)
    var phase = 0.0
    val advance = 2 * Math.PI * hz / sampleRate
    var next = System.nanoTime()
    while (System.nanoTime() < endAt) {
      if (System.nanoTime() < next) {
        Thread.sleep(1)
        continue
      }
      for (f in 0 until packetFrames) {
        val v = (Math.sin(phase) * TONE_AMPLITUDE).toInt()
        val o = f * bytesPerFrame
        buf[o] = (v and 0xFF).toByte()
        buf[o + 1] = ((v shr 8) and 0xFF).toByte()
        buf[o + 2] = buf[o]
        buf[o + 3] = buf[o + 1]
        phase += advance
        if (phase > 2 * Math.PI) phase -= 2 * Math.PI
      }
      pipeline.offer(buf, 0, buf.size)
      next += stepNanos
    }
  }

  /** De-interleave one channel of S16LE stereo, skipping the priming silence at the start. */
  private fun channel(pcm: ByteArray, index: Int): DoubleArray {
    val frames = pcm.size / bytesPerFrame
    val skip = frames / 4 // the first quarter can contain the pipeline's prime + startup transient
    val out = DoubleArray(frames - skip)
    for (f in skip until frames) {
      val o = f * bytesPerFrame + index * 2
      out[f - skip] = ((pcm[o].toInt() and 0xFF) or (pcm[o + 1].toInt() shl 8)).toShort().toDouble()
    }
    return out
  }

  private fun rms(samples: DoubleArray): Double {
    var sum = 0.0
    for (s in samples) sum += s * s
    return Math.sqrt(sum / samples.size)
  }

  /**
   * The strongest single frequency in the signal, found by scanning a Goertzel filter around the
   * expected tone. Cheap, needs no FFT dependency, and it is the measurement that catches a resampler
   * running at the wrong ratio — which sounds like the whole tune being slightly out of tune.
   */
  private fun dominantFrequency(samples: DoubleArray, rate: Int, near: Double): Double {
    var bestHz = 0.0
    var bestPower = -1.0
    var hz = near - 30.0
    while (hz <= near + 30.0) {
      val power = goertzel(samples, rate, hz)
      if (power > bestPower) {
        bestPower = power
        bestHz = hz
      }
      hz += 0.25
    }
    return bestHz
  }

  private fun goertzel(samples: DoubleArray, rate: Int, hz: Double): Double {
    val w = 2.0 * Math.PI * hz / rate
    val coeff = 2.0 * Math.cos(w)
    var s1 = 0.0
    var s2 = 0.0
    for (x in samples) {
      val s0 = x + coeff * s1 - s2
      s2 = s1
      s1 = s0
    }
    return s1 * s1 + s2 * s2 - coeff * s1 * s2
  }

  private data class Defects(
      val concealedMsPerSecond: Double,
      val starvedMsPerSecond: Double,
      val droppedMsPerSecond: Double,
      val bufferedMs: Double,
      val driftCorrection: Double,
  ) {
    /** Milliseconds of audio per second the listener did not hear as sent. */
    val defectMsPerSecond: Double
      get() = concealedMsPerSecond + droppedMsPerSecond
  }

  @Test
  fun `a pause stops the speaker without draining what is queued`() {
    // On-device playback pauses by holding the track, not by flushing it. Flushing discarded the
    // ring, and the JS sink then rebased its write counter onto the played position while its
    // scheduler still counted that audio as in flight — a render gate that never reopened, measured
    // on a Pixel 4 as a transport clock that froze on resume and never moved again.
    val speaker = FakeSpeaker(sampleRate, record = true)
    val pipeline = AudioPipeline(sampleRate, 200, trackFactory = speaker.factory)
    pipeline.start()
    try {
      feedEven(pipeline, 1, 1.0)
      val playedBeforePause = synchronized(speaker.played) { speaker.played.size() }
      assertTrue("nothing played before the pause", playedBeforePause > 0)

      pipeline.pause()
      Thread.sleep(300)
      val playedWhilePaused = synchronized(speaker.played) { speaker.played.size() }
      // Feeding continues while paused, as the sink's queue does; none of it may reach the speaker.
      feedEven(pipeline, 1, 1.0)
      assertEquals(playedWhilePaused, synchronized(speaker.played) { speaker.played.size() })

      pipeline.resume()
      Thread.sleep(300)
      assertTrue(
          "the speaker did not continue after the resume",
          synchronized(speaker.played) { speaker.played.size() } > playedWhilePaused,
      )
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `a short wait after a flush is covered by the track rather than concealed as silence`() {
    // On-device playback's configuration, as a track change leaves it: the ring flushed, the track full,
    // and the next audio 25 ms away. Concealing after 8 ms wrote silence behind real audio.
    val rate = 48000
    val speaker = FakeSpeaker(rate)
    val pipeline =
        AudioPipeline(rate, 15000, rate, 192, speaker.factory, maxRingMs = 20000, trackBursts = 16, primeMs = 600, correctDrift = false)
    pipeline.start()
    try {
      val second = ByteArray(rate * bytesPerFrame)
      pipeline.offer(second, 0, second.size)
      Thread.sleep(800)
      val concealedBefore = pipeline.stats().concealedMs
      pipeline.flushRing()
      Thread.sleep(25)
      pipeline.offer(second, 0, second.size)
      Thread.sleep(200)
      assertEquals("silence was written while the track still held audio", concealedBefore, pipeline.stats().concealedMs, 0.0)
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `silence that filled a dry spell is measured until the next sound and made up sound is counted`() {
    // The converter leaves one or two frames in the ring, depending on the length of the sound.
    for (frames in 4800 until 4808) {
      val clock = VirtualClock()
      val speaker = FakeSpeaker(48000, clock = clock)
      val pipeline = AudioPipeline(48000, 60, 48000, 192, speaker.factory, clock = clock)
      val sound = ByteArray(frames * bytesPerFrame)
      pipeline.offer(sound, 0, sound.size)
      while (clock.elapsedNanos < 20_000_000L) pipeline.step()
      assertEquals(0L, pipeline.silentPairs)
      while (clock.elapsedNanos < 500_000_000L) pipeline.step()
      val silentMs = pipeline.silentPairs / 48.0
      assertTrue("silent for $silentMs ms after $frames frames", silentMs in 380.0..480.0)
      pipeline.offer(sound, 0, 768)
      assertEquals(0L, pipeline.silentPairs)

      val before = pipeline.stats().concealedMs
      pipeline.noteFilled(480)
      assertEquals(10.0, pipeline.stats().concealedMs - before, 1e-9)
    }
  }

  @Test
  fun `a cut drops what the track holds so the next tune is heard at once`() {
    // A listener's skip. Flushing only the ring left the track's own buffer, ~2 s on the phone, of the
    // old tune to play out before the next one could be heard.
    val rate = 48000
    val speaker = FakeSpeaker(rate)
    val pipeline =
        AudioPipeline(rate, 15000, rate, 1920, speaker.factory, maxRingMs = 20000, trackBursts = 48, primeMs = 200, correctDrift = false)
    pipeline.start()
    try {
      val oldTune = ByteArray(4 * rate * bytesPerFrame)
      pipeline.offer(oldTune, 0, oldTune.size)
      Thread.sleep(800)
      assertTrue("the track never filled: ${speaker.queuedFrames}", speaker.queuedFrames > rate)
      pipeline.cutTrack()
      val nextTune = ByteArray(rate * bytesPerFrame) { 0x22 }
      pipeline.offer(nextTune, 0, nextTune.size)
      Thread.sleep(300)
      assertEquals("the track was not flushed", 1, speaker.flushes)
      val aheadMs = speaker.queuedAheadOfFirstSound * 1000 / rate
      assertTrue("the next tune queued behind $aheadMs ms of the old one", aheadMs in 0..20)
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `a cut track plays again as soon as the next tune arrives rather than once its buffer is full`() {
    // AudioFlinger holds a flushed track silent until it is full again. The next tune arrives a fraction
    // of a second at a time, so the listener heard ~300 ms of silence between the tunes on the phone.
    val rate = 48000
    val speaker = FakeSpeaker(rate)
    val pipeline =
        AudioPipeline(
            rate, 15000, rate, 1920, speaker.factory, maxRingMs = 20000, trackBursts = 48, primeMs = 200,
            correctDrift = false, sdkInt = Build.VERSION_CODES.S,
        )
    pipeline.start()
    try {
      val oldTune = ByteArray(4 * rate * bytesPerFrame)
      pipeline.offer(oldTune, 0, oldTune.size)
      Thread.sleep(800)
      pipeline.cutTrack()
      val cutAt = System.nanoTime()
      val nextTune = ByteArray(rate / 5 * bytesPerFrame) { 0x22 }
      pipeline.offer(nextTune, 0, nextTune.size)
      Thread.sleep(300)
      assertTrue("the cut track never played again", speaker.restartedAtNanos != 0L)
      val silentMs = (speaker.restartedAtNanos - cutAt) / 1_000_000
      assertTrue("the next tune waited $silentMs ms for the track to refill", silentMs < 150)
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `a pause during the cut ramp keeps the track paused`() {
    val clock = VirtualClock()
    val speaker = FakeSpeaker(sampleRate, clock = clock)
    val pipeline = AudioPipeline(sampleRate, 200, trackFactory = speaker.factory, clock = clock)
    try {
      val audio = ByteArray(sampleRate * bytesPerFrame)
      pipeline.offer(audio, 0, audio.size)
      pipeline.step()
      pipeline.cutTrack()
      clock.at(clock.elapsedNanos + 1_000_000L) { pipeline.pause() }

      pipeline.step()

      assertEquals(1, speaker.flushes)
      verify(speaker.track, times(1)).play()
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `a failed cut still restarts the track`() {
    val track = mock(AudioTrack::class.java)
    doThrow(IllegalStateException("flush failed")).`when`(track).flush()

    cutAudioTrack(track, VirtualClock(), packetFrames, Build.VERSION_CODES.S) { true }

    verify(track).pause()
    verify(track).play()
  }

  @Test
  fun `a cut before the track started only empties the ring`() {
    val speaker = FakeSpeaker(sampleRate)
    val pipeline = AudioPipeline(sampleRate, 200, trackFactory = speaker.factory)
    val frames = 4800
    pipeline.offer(ByteArray(frames * bytesPerFrame), 0, frames * bytesPerFrame)
    pipeline.cutTrack()
    assertEquals(0.0, pipeline.stats().jitterBufferMs, 0.0)
    assertEquals(0, speaker.flushes)
    pipeline.close()
  }

  @Test
  fun `flushRing empties the ring and reports what it held`() {
    val speaker = FakeSpeaker(sampleRate)
    val pipeline = AudioPipeline(sampleRate, 200, trackFactory = speaker.factory)
    val frames = 4800
    pipeline.offer(ByteArray(frames * bytesPerFrame), 0, frames * bytesPerFrame)
    assertEquals(frames.toLong(), pipeline.flushRing())
    assertEquals(0.0, pipeline.stats().jitterBufferMs, 0.0)
    assertEquals(0L, pipeline.flushRing())
    pipeline.close()
  }

  @Test
  fun `one capture records what each successive pipeline handed the track`() {
    // A hard cut between local tunes closes the pipeline and opens a new one. A capture owned by the
    // pipeline went with the first and read back empty, so the cut itself could never be graded.
    val capture = OutputCapture()
    capture.arm(4, sampleRate)
    for (round in 0 until 2) {
      val speaker = FakeSpeaker(sampleRate, record = true)
      val pipeline = AudioPipeline(sampleRate, 200, trackFactory = speaker.factory)
      pipeline.outputCapture = capture
      pipeline.start()
      try {
        feedEven(pipeline, 1, 1.0)
        Thread.sleep(300)
      } finally {
        pipeline.close()
      }
    }
    val captured = capture.take()
    assertTrue("the capture missed the second pipeline: ${captured.size} bytes", captured.size > sampleRate * bytesPerFrame)
    assertEquals("a capture is read once", 0, capture.take().size)
  }

  @Test
  fun `an even stream plays without defects`() {
    // The control. With no burstiness there is nothing to absorb, so any defect here would mean the
    // pipeline itself is broken rather than the link.
    val defects = runBurstyFeed(targetLatencyMs = 60, seconds = 5, stallEveryMs = 100_000, stallMs = 0)
    assertTrue("even stream should not conceal or drop, got $defects", defects.defectMsPerSecond < 1.0)
    // Starvation is judged by the pipeline's own concealment, which only grows when the ring is
    // empty. The fake speaker's underrun count is wall-clock based and also moves when a loaded host
    // deschedules the player thread while the ring is full, which made this test fail on load alone.
    assertEquals("even stream ran the ring dry, got $defects", 0.0, defects.concealedMsPerSecond, 0.0)
    assertTrue("even stream starved the speaker, got $defects", defects.starvedMsPerSecond < STARVED_MS_PER_S)
    // And it must play at true speed while it is doing so. The wide recovery authority exists for
    // getting back to target; a stream that is already there must not be detuned at all, which is
    // what the deadband is for.
    assertEquals("a settled stream was played off-speed", 1.0, defects.driftCorrection, 0.0011)
  }

  @Test
  fun `the measured Wi-Fi burst pattern plays cleanly once settled`() {
    // The gate. This is the pattern the Pixel 4 actually receives: ~120 ms of nothing, then the whole
    // clump at once. The shipped pipeline scored ~40 ms/s concealed and ~30 ms/s discarded against it
    // — audible, continuous crackling — because its cushion was a fixed 20 ms and the trim threw away
    // the depth each burst handed it.
    val defects = runBurstyFeed(targetLatencyMs = 60, seconds = 8, stallEveryMs = 500, stallMs = 120)
    assertTrue(
        "bursty stream still breaking up after settling: $defects",
        defects.defectMsPerSecond < 1.0,
    )
  }

  @Test
  fun `latency stays bounded while absorbing bursts`() {
    // Absorbing a burst must not turn into unbounded latency: a pipeline that simply never discarded
    // anything would pass the gate above and drift permanently behind the picture.
    val defects = runBurstyFeed(targetLatencyMs = 60, seconds = 8, stallEveryMs = 500, stallMs = 120)
    assertTrue("output latency ran away: $defects", defects.bufferedMs < 400.0)
  }

  @Test
  fun `the cushion grows to fit a bursty link and stays bounded by the cap`() {
    // The adaptive mechanism itself. A link the app was never told about — this one delivers ~120 ms
    // clumps — has to be discovered from the only evidence available, which is having had to conceal.
    // Without this the cushion would stay at whatever the setting guessed and every burst would cost
    // the listener a hole.
    val speaker = FakeSpeaker(sampleRate)
    val pipeline = AudioPipeline(sampleRate, 60, sampleRate, 0, speaker.factory)
    try {
      pipeline.start()
      val initialTarget = pipeline.stats().targetJitterMs
      feedBursty(pipeline, seconds = 5, stallEveryMs = 400, stallMs = 120)
      val grown = pipeline.stats().targetJitterMs
      assertTrue(
          "cushion did not adapt to a bursty link: $initialTarget -> $grown ms",
          grown > initialTarget + 20.0,
      )
      assertTrue("cushion grew past its cap: $grown ms", grown <= 330.0)
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `the converter gives back latency it does not need, bounded to an inaudible amount`() {
    // The C64's 47983 Hz and the phone's DAC are independent clocks, and a mirror that has just
    // absorbed a burst is holding latency it no longer needs. The converter's job is to bleed both
    // off continuously — a fraction of a percent at a time, so nobody hears it — rather than letting
    // them accumulate until something has to be discarded in one audible lump.
    val speaker = FakeSpeaker(sampleRate)
    val pipeline = AudioPipeline(sampleRate, 60, sampleRate, 0, speaker.factory)
    try {
      // Drive it deep mid-stream, as a burst would: 250 ms more in the ring against a 40 ms target.
      // A backlog in the first second is skipped instead (see the startup tests below).
      pipeline.start()
      feedEven(pipeline, seconds = 2, rateMultiplier = 1.0)
      repeat(62) { pipeline.offer(packet, 0, packet.size) }
      feedEven(pipeline, seconds = 3, rateMultiplier = 1.0)
      val stats = pipeline.stats()
      assertTrue(
          "converter did not speed up while over-buffered: ${stats.driftCorrection}",
          stats.driftCorrection > 1.0,
      )
      // 0.5% is the widest the pipeline may go, and only while it is far from target. Amended from
      // 0.1% deliberately: a whisper cannot hand back the 241 ms that absorbing one Wi-Fi burst cost
      // on hardware — it would have taken twenty-five minutes — and a listener would rather have a
      // few tens of seconds at eight cents flat than a permanent lip-sync error.
      assertTrue(
          "correction exceeded the recovery bound: ${stats.driftCorrection}",
          stats.driftCorrection <= 1.0055,
      )
      assertTrue("a healthy over-buffered stream should not conceal: $stats", stats.concealedMs < 30.0)
    } finally {
      pipeline.close()
    }
  }

  /**
   * Time for a single-threaded run: the pipeline's player loop and the speaker both read it, and
   * waiting on it delivers whatever packets fall due. A run is then the same on any host, however
   * loaded, which the start-up drain tests need: on real threads a descheduled feeder or player makes
   * a burst of its own that the pipeline is right to drain hard.
   */
  private class VirtualClock : PipelineClock {
    private class Event(val atNanos: Long, val order: Long, val action: () -> Unit)

    private val events = java.util.PriorityQueue<Event>(compareBy<Event>({ it.atNanos }, { it.order }))
    private var scheduled = 0L
    val startNanos = 1_000_000_000L
    private var now = startNanos

    val elapsedNanos: Long
      get() = now - startNanos

    override fun nanoTime(): Long = now

    override fun park(nanos: Long) {
      val until = now + nanos
      while (events.isNotEmpty() && events.peek()!!.atNanos <= until) {
        val event = events.poll()!!
        now = maxOf(now, event.atNanos)
        event.action()
      }
      now = until
    }

    fun at(elapsedNanos: Long, action: () -> Unit) {
      events.add(Event(startNanos + elapsedNanos, scheduled++, action))
    }
  }

  private val packetNanos = packetFrames * 1_000_000_000L / sampleRate

  /** Drift corrections a virtual run saw, split at [splitAtMs], and the audio it concealed. */
  private data class VirtualRun(
      val maxCorrectionBefore: Double,
      val maxCorrectionAfter: Double,
      val concealedMs: Double,
      val starvedMs: Double,
      val bufferedMs: Double,
  )

  /**
   * Run the player loop on virtual time for [seconds]. [arrivalNanos] gives packet n's arrival, and
   * packets keep arriving until the run ends; [extra] lists further deliveries as (time, packets).
   * Concealment and starvation are counted from [settleMs], once playback has begun.
   */
  private fun runVirtual(
      seconds: Double,
      preloadPackets: Int = 0,
      extra: List<Pair<Long, Int>> = emptyList(),
      splitAtMs: Long = Long.MAX_VALUE,
      settleMs: Long = 0,
      arrivalNanos: (Long) -> Long = { n -> n * packetNanos },
  ): VirtualRun {
    val clock = VirtualClock()
    val speaker = FakeSpeaker(sampleRate, clock = clock)
    val pipeline = AudioPipeline(sampleRate, 60, sampleRate, 0, speaker.factory, clock = clock)
    val endNanos = (seconds * 1e9).toLong()
    try {
      repeat(preloadPackets) { pipeline.offer(packet, 0, packet.size) }
      fun deliver(n: Long) {
        val at = arrivalNanos(n)
        if (at >= endNanos) return
        clock.at(at) {
          pipeline.offer(packet, 0, packet.size)
          deliver(n + 1)
        }
      }
      deliver(0)
      for ((atMs, packets) in extra) clock.at(atMs * 1_000_000L) { repeat(packets) { pipeline.offer(packet, 0, packet.size) } }
      var before = 1.0
      var after = 1.0
      var concealedAtSettle = -1.0
      var starvedAtSettle = 0.0
      while (clock.elapsedNanos < endNanos) {
        pipeline.step()
        val atMs = clock.elapsedNanos / 1_000_000L
        if (concealedAtSettle < 0 && atMs >= settleMs) {
          concealedAtSettle = pipeline.stats().concealedMs
          starvedAtSettle = speaker.starvedMs
        }
        val correction = pipeline.stats().driftCorrection
        if (atMs < splitAtMs) before = maxOf(before, correction) else after = maxOf(after, correction)
      }
      val stats = pipeline.stats()
      return VirtualRun(
          before,
          after,
          stats.concealedMs - maxOf(concealedAtSettle, 0.0),
          speaker.starvedMs - starvedAtSettle,
          stats.bufferedMs,
      )
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `a backlog present at start is skipped not played out sharp`() {
    // On a Pixel 4 the mirror started with 156 ms in the ring against a 30 ms target, and the
    // converter drained it at its 0.5% recovery rate: the first six seconds of every note were eight
    // cents sharp. A clump that lands while the ring primes has not been heard by anyone, so the
    // pipeline must start at the live edge and play at true speed from the first sound.
    val run = runVirtual(seconds = 3.0, preloadPackets = 62, settleMs = 500)
    // 0.1% is the steady-state authority, about 1.7 cents; the 0.5% recovery rate is what was heard.
    assertTrue("a startup backlog was played out sharp: ${run.maxCorrectionBefore}", run.maxCorrectionBefore <= 1.0011)
    assertTrue("the startup backlog was kept as latency: ${run.bufferedMs} ms", run.bufferedMs < 150.0)
    assertEquals("skipping the backlog emptied the ring", 0.0, run.concealedMs, 0.0)
  }

  @Test
  fun `a clump just after the start is not played out sharp`() {
    // On a Pixel 4 arrivals in the first second after playback began put the ring at 112 ms against
    // a 30 ms target, and the recovery rate ran the stream 8.6 cents sharp until about 1.0 s.
    val run = runVirtual(seconds = 2.0, extra = listOf(300L to 40), splitAtMs = 1000, settleMs = 300)
    assertTrue("a clump after the start was played out sharp: ${run.maxCorrectionBefore}", run.maxCorrectionBefore <= STARTUP_BOUND)
    assertEquals("the clump emptied the ring", 0.0, run.concealedMs, 0.0)
  }

  @Test
  fun `depth just after the start is kept for the gaps that follow`() {
    // Wi-Fi delivers multicast in clumps: about 120 ms of nothing, then everything that was owed. On a
    // Pixel 4 the depth a clump leaves just after the start is the cushion the next gap spends.
    // Skipping it as a surplus emptied the ring in the following gaps: underruns, and a target the
    // adaptation then grew to 320 ms. The start-up depth has to be kept, and drained gently.
    val clumpAt = 300_000_000L
    val period = 360_000_000L
    val delivering = 240_000_000L
    val run =
        runVirtual(seconds = 2.0, extra = listOf(300L to 30), settleMs = 300) { n ->
          // After the clump: 240 ms of even delivery, then 120 ms of nothing, then the backlog at once.
          val due = n * packetNanos
          val phase = (due - clumpAt).mod(period)
          if (due < clumpAt || phase < delivering) due else due - phase + period
        }
    assertEquals("the gaps after the start starved the speaker", 0.0, run.starvedMs, 0.0)
    assertEquals("the gaps after the start emptied the ring", 0.0, run.concealedMs, 0.0)
    assertTrue("the start-up depth was drained sharp: ${run.maxCorrectionBefore}", run.maxCorrectionBefore <= STARTUP_BOUND)
  }

  @Test
  fun `start-up depth on an even feed drains at the start-up rate and never sharper later`() {
    // A clump at the start and then a clean link: nothing ever spends the extra depth. Holding the
    // gentle rate for a fixed two seconds only postponed the defect: the ring was still that deep
    // when the window closed, and the stream then played half a percent sharp for about eight seconds.
    // The depth does drain, at 0.2% (about 3.5 cents, 45 ms in about 22 s) rather than the 0.1%
    // steady-state rate, which would take twice as long to hand it back.
    val run = runVirtual(seconds = 10.5, extra = listOf(300L to 39), settleMs = 300)
    assertTrue("the start-up depth was drained sharp: ${run.maxCorrectionBefore}", run.maxCorrectionBefore <= STARTUP_BOUND)
    assertTrue(
        "the start-up depth drained at less than the start-up rate: ${run.maxCorrectionBefore}",
        run.maxCorrectionBefore >= 1.0019,
    )
    assertEquals("draining the start-up depth emptied the ring", 0.0, run.concealedMs, 0.0)
  }

  @Test
  fun `a burst after the start-up depth still drains at the recovery rate`() {
    // The start-up depth drains gently, but it must not shelter what arrives later: a burst on top of
    // it is latency the stream did not start with, and holding it at a whisper took minutes to hand
    // back. It drains at the recovery rate, in a bounded time, while the start-up depth stays gentle.
    val run = runVirtual(seconds = 7.0, extra = listOf(300L to 39, 4000L to 40), splitAtMs = 4000)
    assertTrue("the start-up depth was drained sharp: ${run.maxCorrectionBefore}", run.maxCorrectionBefore <= STARTUP_BOUND)
    assertTrue("the burst was held, not drained: ${run.maxCorrectionAfter}", run.maxCorrectionAfter >= 1.004)
  }

  @Test
  fun `the converter slows down when the cushion is running thin`() {
    // The other direction, and the one that matters for crackling: when the ring is shallower than the
    // target, playing at exactly nominal rate spends the last of the cushion and the next gap is a
    // hole. Easing off buys the time for the cushion to refill.
    val speaker = FakeSpeaker(sampleRate)
    val pipeline = AudioPipeline(sampleRate, 60, sampleRate, 0, speaker.factory)
    try {
      pipeline.start()
      // Prime just enough to start, then feed slower than the speaker drains so the ring thins out.
      repeat(12) { pipeline.offer(packet, 0, packet.size) }
      feedEven(pipeline, seconds = 3, rateMultiplier = 0.97)
      val stats = pipeline.stats()
      assertTrue(
          "converter did not ease off while running thin: ${stats.driftCorrection}",
          stats.driftCorrection < 1.0,
      )
      assertTrue(
          "correction exceeded the recovery bound: ${stats.driftCorrection}",
          stats.driftCorrection >= 0.9945,
      )
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `resampling to the device rate keeps the pitch and the waveform`() {
    // The track now runs at the DEVICE's rate rather than the stream's, which is what buys back the
    // fast mixer — but it means the pipeline resamples, and a resampler is exactly the kind of thing
    // that can silently detune the music, swap the channels or clip it. A 1 kHz tone in must come out
    // as a 1 kHz tone, at the same level, on both channels.
    val toneHz = 1000.0
    val outputRate = 48000
    val speaker = FakeSpeaker(outputRate, record = true)
    val pipeline = AudioPipeline(sampleRate, 120, outputRate, 240, speaker.factory)
    try {
      pipeline.start()
      feedTone(pipeline, toneHz, seconds = 3)
      val pcm = synchronized(speaker.played) { speaker.played.toByteArray() }
      assertTrue("nothing reached the speaker", pcm.size > outputRate) // > ~0.25 s of stereo
      val left = channel(pcm, 0)
      val right = channel(pcm, 1)
      val measured = dominantFrequency(left, outputRate, toneHz)
      assertEquals("resampled tone changed pitch", toneHz, measured, 2.0)
      val rms = rms(left)
      assertEquals("resampled tone changed level", TONE_AMPLITUDE.toDouble() / Math.sqrt(2.0), rms, 900.0)
      assertEquals("channels diverged through the resampler", rms, rms(right), 200.0)
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `without drift correction at the output rate the speaker gets exactly the samples fed`() {
    // On-device playback runs the source at the device's rate, so the converter's ratio is exactly 1
    // and the samples are copied rather than interpolated. The copy has to be what interpolation at
    // a ratio of 1 produces: the very same samples, channel for channel, across the ring's wrap.
    val rate = 48000
    val speaker = FakeSpeaker(rate, record = true)
    // On-device playback's own configuration: a deep target, a short prime, and no drift correction,
    // which would otherwise slew the ratio off 1 while the ring fills and leave a fractional position
    // behind for good. A burst that does not divide the ring, so chunks straddle its end and the
    // wrapped copy runs.
    val pipeline =
        AudioPipeline(rate, 15000, rate, 241, speaker.factory, maxRingMs = 20000, trackBursts = 16, primeMs = 600, correctDrift = false)
    val random = java.util.Random(64)
    val fed = java.io.ByteArrayOutputStream()
    try {
      pipeline.start()
      val endAt = System.nanoTime() + 3_000_000_000L
      val stepNanos = packetFrames * 1_000_000_000L / rate
      var next = System.nanoTime()
      while (System.nanoTime() < endAt) {
        if (System.nanoTime() < next) {
          Thread.sleep(1)
          continue
        }
        val buf = ByteArray(packetFrames * bytesPerFrame).also { random.nextBytes(it) }
        fed.write(buf)
        pipeline.offer(buf, 0, buf.size)
        next += stepNanos
      }
      assertEquals("the ratio moved off 1", 1.0, pipeline.stats().driftCorrection, 0.0)
    } finally {
      pipeline.close()
    }
    val input = fed.toByteArray()
    val output = synchronized(speaker.played) { speaker.played.toByteArray() }
    val probe = input.copyOfRange(rate * bytesPerFrame / 10, rate * bytesPerFrame / 10 + 256)
    val at = (0..output.size - probe.size).firstOrNull { o -> (probe.indices).all { output[o + it] == probe[it] } }
    assertTrue("the fed samples never reached the speaker unchanged", at != null)
    val inputAt = rate * bytesPerFrame / 10
    val overlap = minOf(input.size - inputAt, output.size - at!!)
    assertTrue("too little audio to compare", overlap > rate * bytesPerFrame)
    for (i in 0 until overlap) {
      if (output[at + i] != input[inputAt + i]) {
        throw AssertionError("byte ${i} after the match differs: fed ${input[inputAt + i]}, played ${output[at + i]}")
      }
    }
  }

  @Test
  fun `ducking attenuates the output and unducking restores it`() {
    // HARD27-006: a navigation prompt or any other transient focus holder should hear the tune drop
    // under it, not stop. Ducking is separate from the volume gain so neither can wipe the other,
    // which is what this measures: the same tone, at the same requested gain, ducked and not.
    val outputRate = 48000
    fun rmsWithDuck(ducked: Boolean): Double {
      val speaker = FakeSpeaker(outputRate, record = true)
      val pipeline = AudioPipeline(sampleRate, 120, outputRate, 240, speaker.factory)
      try {
        pipeline.setGain(1.0)
        pipeline.setDucked(ducked)
        pipeline.start()
        feedTone(pipeline, 1000.0, seconds = 2)
        val pcm = synchronized(speaker.played) { speaker.played.toByteArray() }
        assertTrue("nothing reached the speaker", pcm.size > outputRate)
        // Skip the first quarter second: the gain ramp is deliberately gradual.
        val tail = pcm.copyOfRange(outputRate, pcm.size)
        return rms(channel(tail, 0))
      } finally {
        pipeline.close()
      }
    }

    val open = rmsWithDuck(false)
    val ducked = rmsWithDuck(true)
    assertEquals("un-ducked output changed level", TONE_AMPLITUDE.toDouble() / Math.sqrt(2.0), open, 900.0)
    assertEquals("ducked output is not attenuated by the duck gain", open * 0.2, ducked, open * 0.05)
  }

  @Test
  fun `a concealed packet does not leave a click`() {
    assertNoClick(440.0)
  }

  private fun assertNoClick(hz: Double) {
    // Wi-Fi multicast is unacknowledged, so ~2% of the mirror's audio simply never arrives and the
    // only question is what replaces it. A click is a step in the waveform, so that is what this
    // measures: the largest sample-to-sample jump in what reached the speaker, against the largest
    // jump the tone itself contains. Splicing across a hole in a 440 Hz sine leaves a step many times
    // the signal's own slope, and that step is the tick a listener hears.
    val outputRate = sampleRate
    val speaker = FakeSpeaker(outputRate, record = true)
    val pipeline = AudioPipeline(sampleRate, 120, outputRate, 0, speaker.factory)
    try {
      pipeline.start()
      var phase = 0.0
      val advance = 2 * Math.PI * hz / sampleRate
      val buf = ByteArray(packetFrames * bytesPerFrame)
      fun fillPacket() {
        for (f in 0 until packetFrames) {
          val v = (Math.sin(phase) * TONE_AMPLITUDE).toInt()
          val o = f * bytesPerFrame
          buf[o] = (v and 0xFF).toByte()
          buf[o + 1] = ((v shr 8) and 0xFF).toByte()
          buf[o + 2] = buf[o]
          buf[o + 3] = buf[o + 1]
          phase += advance
        }
      }
      val stepNanos = packetFrames * 1_000_000_000L / sampleRate
      var next = System.nanoTime()
      val endAt = System.nanoTime() + 4_000_000_000L
      var index = 0
      while (System.nanoTime() < endAt) {
        if (System.nanoTime() < next) {
          Thread.sleep(1)
          continue
        }
        fillPacket()
        // Every 25th packet never arrives: the phase advances (the C64 kept playing) but the audio
        // does not, which is exactly what a dropped datagram looks like.
        if (index % 25 == 24) {
          pipeline.concealLostPackets(packetFrames)
        } else {
          pipeline.offer(buf, 0, buf.size)
        }
        index++
        next += stepNanos
      }
      val pcm = synchronized(speaker.played) { speaker.played.toByteArray() }
      val left = channel(pcm, 0)
      assertTrue("nothing reached the speaker", left.size > sampleRate / 2)
      var worstStep = 0.0
      for (i in 1 until left.size) {
        val step = Math.abs(left[i] - left[i - 1])
        if (step > worstStep) worstStep = step
      }
      // The tone's own steepest slope, i.e. the largest step that is legitimately part of the signal.
      val signalSlope = TONE_AMPLITUDE * advance
      // Tightened from 4x once the period estimate was refined to a single frame. A step of a few
      // times the signal's own slope is still a transient a listener can pick out on a held tone;
      // the bar is what the waveform itself does, not merely better than the splice it replaced.
      assertTrue(
          "concealment left a step of $worstStep against a signal slope of $signalSlope — that is a click",
          worstStep < signalSlope * 2,
      )
    } finally {
      pipeline.close()
    }
  }

  @Test
  fun `a burst loss keeps the timeline`() {
    // Wi-Fi does not lose multicast one packet at a time; it loses it in clumps. A gap that is left
    // unfilled does not merely omit itself — it pulls everything after it earlier, so a note the C64
    // held for 160 ms arrives as 78 ms and every later onset is wrong too. A probe of fixed-length
    // tones caught exactly that on hardware. So the pipeline must account for a burst loss in full:
    // what it plays there is a judgement call, but HOW LONG it plays is not.
    val speaker = FakeSpeaker(sampleRate)
    val pipeline = AudioPipeline(sampleRate, 120, sampleRate, 0, speaker.factory)
    try {
      repeat(40) { pipeline.offer(packet, 0, packet.size) }
      val before = pipeline.stats().jitterBufferMs
      // 25 packets lost at once — 100 ms, far more than a single-packet drop.
      pipeline.concealLostPackets(25 * packetFrames)
      val after = pipeline.stats().jitterBufferMs
      val added = after - before
      val expected = 25 * packetFrames * 1000.0 / sampleRate
      assertEquals("a burst loss must be accounted for in full", expected, added, 2.0)
    } finally {
      pipeline.close()
    }
  }

  /** The delay in ms once every 2.4 s, of a stream with nine gaps of [lostBlocks] blocks of 8 ms in its first 24 s. */
  private fun delaysWithNineGaps(lostBlocks: Int, wifi: Boolean): List<Double> {
    val clock = VirtualClock()
    val speaker = FakeSpeaker(48000, clock = clock)
    val pipeline = AudioPipeline(48000, 60, 48000, 192, speaker.factory, clock = clock)
    val receiver = WifiSoundReceiver(StreamArrivalMonitor(), { pipeline }) { _, _ -> }
    val delays = mutableListOf<Double>()
    val sound = ByteArray(WifiStreamTestData.BLOCK * bytesPerFrame)
    for (block in 0 until 25000) {
      val sinceGap = if (block in 300 until 3000) block % 300 - 50 else -1
      if (sinceGap in 0 until lostBlocks) continue
      clock.at((block + 1) * 8_000_000L) {
        if (wifi) {
          val data = WifiStreamTestData.toneBlock(block)
          receiver.ingest(data, 0, data.size, clock.nanoTime(), false)
        } else {
          // The plugin fills up to 50 lost Ethernet packets, which are 25 blocks.
          if (sinceGap == lostBlocks && lostBlocks <= 25) pipeline.concealLostPackets(lostBlocks * WifiStreamTestData.BLOCK)
          pipeline.offer(sound, 0, sound.size)
        }
        if (block % 300 == 299) delays += pipeline.stats().bufferedMs
      }
    }
    while (clock.elapsedNanos < 200_000_000_000L) pipeline.step()
    pipeline.close()
    return delays
  }

  @Test
  fun `long gaps do not add to the delay`() {
    for (wifi in listOf(true, false)) {
      val undisturbed = delaysWithNineGaps(0, wifi).max()
      for (lostBlocks in listOf(3, 17, 125)) {
        val delays = delaysWithNineGaps(lostBlocks, wifi)
        val text = "Wi-Fi $wifi, nine gaps of ${8 * lostBlocks} ms: $delays against $undisturbed"
        // The deeper buffer after a gap is there for the next gap. It is not the length of the gaps, and it is given back.
        assertTrue(text, delays.max() < undisturbed + 60)
        assertTrue(text, delays.last() < undisturbed + 20)
      }
    }
  }

  @Test
  fun `a concealed high tone does not leave a click`() {
    // The same click gate as below, but on a tone whose period is short. At 1350 Hz one period is 35
    // frames, so the period search's four-frame stride is a fifth of a period — an error that is
    // negligible at 440 Hz and a clearly audible step up here. This is the case that makes refining
    // the estimate to a single frame worth doing.
    assertNoClick(1350.0)
  }

  @Test
  fun `sound that is not heard is reported and fills no gap`() {
    val clock = VirtualClock()
    val speaker = FakeSpeaker(48000, record = true, clock = clock)
    val pipeline = AudioPipeline(48000, 60, 48000, 192, speaker.factory, clock = clock)
    val sound = ByteArray(768) { if (it % 2 == 1) 20 else 0 }
    repeat(8) { assertTrue(pipeline.offer(sound, 0, sound.size)) }
    pipeline.setGain(0.0)
    pipeline.concealLostPackets(2 * 192)
    pipeline.setGain(1.0)
    repeat(8) { assertTrue(pipeline.offer(sound, 0, sound.size)) }
    while (clock.elapsedNanos < 200_000_000L) pipeline.step()
    val heard = synchronized(speaker.played) { speaker.played.toByteArray() }
    val audible = (0 until heard.size step 4).filter { heard[it + 1].toInt() != 0 }
    val longestGap = audible.zipWithNext { one, next -> (next - one) / 4 }.maxOrNull() ?: 0
    assertTrue("the gap has $longestGap pairs of silence", longestGap in 2 * 192 - 20..2 * 192 + 100)

    pipeline.setGain(0.0)
    assertFalse("muted", pipeline.offer(sound, 0, sound.size))
    pipeline.setGain(1.0)
    var refused = false
    repeat(4000) { refused = !pipeline.offer(sound, 0, sound.size) || refused }
    assertTrue("a full ring", refused)
  }

  @Test
  fun `a full ring counts what it refuses rather than losing it silently`() {
    // No player is started, so nothing drains: every offer past capacity must show up as dropped.
    // Audio that vanishes without being counted is why a breaking-up stream could report itself
    // healthy.
    val speaker = FakeSpeaker(sampleRate)
    val pipeline = AudioPipeline(sampleRate, 60, sampleRate, 0, speaker.factory)
    try {
      repeat(2000) { pipeline.offer(packet, 0, packet.size) }
      val stats = pipeline.stats()
      assertTrue("expected refused audio to be counted, got $stats", stats.droppedBytes > 0)
      assertTrue("ring should have filled, got $stats", stats.jitterBufferMs > 0)
    } finally {
      pipeline.close()
    }
  }
}
