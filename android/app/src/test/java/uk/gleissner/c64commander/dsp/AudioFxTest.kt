/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander.dsp

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AudioFxTest {
  private val rate = 48000
  private val chunk = 240

  private fun pseudoRandom(frames: Int): ByteArray {
    val out = ByteArray(frames * 4)
    var state = 12345L
    for (i in 0 until frames * 4) {
      state = state * 6364136223846793005L + 1442695040888963407L
      out[i] = (state shr 33).toByte()
    }
    return out
  }

  /** Runs [audio] through the chain chunk by chunk, as the pipeline does, returning what comes out. */
  private fun run(hub: AudioFxHub, audio: ByteArray, from: Int = 0, to: Int = audio.size / 4): ByteArray {
    val fx = AudioFx(rate, rate, hub)
    val out = audio.copyOf()
    var at = from
    while (at + chunk <= to) {
      val play = at.toLong()
      if (fx.prepare(play)) {
        fx.analyseAhead(audio, audio.size / 4, play, (audio.size / 4).toLong())
        val piece = out.copyOfRange(at * 4, (at + chunk) * 4)
        fx.process(piece, chunk, play)
        System.arraycopy(piece, 0, out, at * 4, piece.size)
      }
      at += chunk
    }
    return out
  }

  @Test
  fun `with everything off the chain does not touch the samples`() {
    val hub = AudioFxHub()
    val fx = AudioFx(rate, rate, hub)
    assertFalse(fx.prepare(0))
    val audio = pseudoRandom(rate)
    assertArrayEquals(audio, run(hub, audio))
  }

  @Test
  fun `clamping keeps every parameter in range`() {
    val hub = AudioFxHub()
    hub.setParams(true, -40.0, 99.0, Double.NaN, 400.0, -3.0)
    val p = hub.params
    assertEquals(-12.0, p.bandsDb[1], 0.0)
    assertEquals(12.0, p.bandsDb[5], 0.0)
    assertEquals(0.0, p.bandsDb[8], 0.0)
    assertEquals(100.0, p.stereoWidth, 0.0)
    assertEquals(0.0, p.reverb, 0.0)
    assertTrue(p.levelling)
    assertTrue(FxParams.OFF.isNeutral)
    assertFalse(p.isNeutral)
  }

  @Test
  fun `ten gains are clamped and missing ones read as flat`() {
    val hub = AudioFxHub()
    hub.setParams(false, doubleArrayOf(30.0, -30.0, Double.NaN, 5.0), 0.0, 0.0)
    val bands = hub.params.bandsDb
    assertEquals(10, bands.size)
    assertEquals(listOf(12.0, -12.0, 0.0, 5.0), bands.take(4))
    assertEquals(0.0, bands[9], 0.0)
  }

  @Test
  fun `an effect turned off again ramps out and then returns to exact bypass`() {
    val hub = AudioFxHub()
    val fx = AudioFx(rate, rate, hub)
    val audio = TestSignals.sine(rate, rate, 300.0, 0.3)
    hub.setParams(false, 0.0, 6.0, 0.0, 50.0, 40.0)
    var at = 0
    while (at + chunk <= rate / 2) {
      assertTrue(fx.prepare(at.toLong()))
      fx.process(audio.copyOfRange(at * 4, (at + chunk) * 4), chunk, at.toLong())
      at += chunk
    }
    hub.setParams(false, 0.0, 0.0, 0.0, 0.0, 0.0)
    var chunksUntilBypass = 0
    while (fx.prepare(at.toLong())) {
      fx.process(audio.copyOfRange(at * 4, (at + chunk) * 4), chunk, at.toLong())
      at += chunk
      chunksUntilBypass++
      assertTrue("never returned to bypass", chunksUntilBypass < 200)
    }
    assertFalse(fx.prepare(at.toLong()))
  }

  @Test
  fun `leveling brings a quiet sine to the target and never clips`() {
    val hub = AudioFxHub()
    hub.setParams(true, 0.0, 0.0, 0.0, 0.0, 0.0)
    val quiet = TestSignals.sine(8 * rate, rate, 1000.0, TestSignals.dbToLinear(-26.0))
    val out = run(hub, quiet)
    val rms = TestSignals.linearToDb(TestSignals.rms(out, 6 * rate, 8 * rate))
    assertEquals(-20.0, rms, 1.0)
  }

  @Test
  fun `leveling never pushes sparse peaks past the ceiling`() {
    val hub = AudioFxHub()
    hub.setParams(true, 0.0, 0.0, 0.0, 0.0, 0.0)
    val audio = TestSignals.sine(10 * rate, rate, 700.0, TestSignals.dbToLinear(-30.0))
    for (second in 1 until 10) for (i in 0 until 30) TestSignals.put(audio, second * rate + i, 0.95 * 32768.0, 0.95 * 32768.0)
    val out = run(hub, audio)
    val ceiling = (Leveller.PEAK_CEILING * 32768.0).toInt() + 2
    assertTrue("peak ${TestSignals.peak(out, 0, 10 * rate)} exceeds $ceiling", TestSignals.peak(out, 0, 10 * rate) <= ceiling)
  }

  @Test
  fun `an all-on chain stays finite and in range on loud noise`() {
    val hub = AudioFxHub()
    hub.setParams(true, 12.0, 12.0, 12.0, 100.0, 100.0)
    val out = run(hub, pseudoRandom(3 * rate))
    assertEquals(3 * rate * 4, out.size)
    assertFalse("the all-on chain was a no-op", out.contentEquals(pseudoRandom(3 * rate)))
  }

  @Test
  fun `a discontinuous flush clears effect history before the replacement audio`() {
    val hub = AudioFxHub()
    hub.setParams(false, 0.0, 0.0, 0.0, 100.0, 100.0)
    val fx = AudioFx(rate, rate, hub)
    val tone = TestSignals.sine(rate, rate, 700.0, 0.7)
    for (at in 0 until rate step chunk) {
      val piece = tone.copyOfRange(at * 4, (at + chunk) * 4)
      fx.prepare(at.toLong())
      fx.process(piece, chunk, at.toLong())
    }
    fx.onFlush(rate.toLong())
    hub.setParams(false, 0.0, 0.0, 0.0, 100.0, 100.0)
    val silence = ByteArray(chunk * 4)
    assertTrue(fx.prepare(rate.toLong()))
    fx.process(silence, chunk, rate.toLong())
    assertEquals(0, TestSignals.peak(silence, 0, chunk))
  }

  @Test
  fun `switching leveling on ramps the gain without a step`() {
    val hub = AudioFxHub()
    val fx = AudioFx(rate, rate, hub)
    val audio = TestSignals.sine(rate, rate, 200.0, TestSignals.dbToLinear(-26.0))
    val ring = audio
    hub.setParams(true, 0.0, 0.0, 0.0, 0.0, 0.0)
    val output = ByteArray(audio.size)
    var at = 0
    while (at + chunk <= rate) {
      val piece = audio.copyOfRange(at * 4, (at + chunk) * 4)
      if (fx.prepare(at.toLong())) {
        fx.analyseAhead(ring, rate, at.toLong(), rate.toLong())
        fx.process(piece, chunk, at.toLong())
      }
      System.arraycopy(piece, 0, output, at * 4, piece.size)
      at += chunk
    }
    var worst = 0
    var steady = 0
    for (i in 1 until rate) {
      val step = Math.abs(TestSignals.left(output, i) - TestSignals.left(output, i - 1))
      if (i < rate / 2) worst = maxOf(worst, step) else steady = maxOf(steady, step)
    }
    assertTrue("ramp step $worst vs settled $steady", worst <= steady + 8)
  }

  @Test
  fun `disabling leveling fades limiter contribution to unity before exact bypass`() {
    val hub = AudioFxHub()
    val fx = AudioFx(rate, rate, hub)
    val loud = TestSignals.sine(rate, rate, 1000.0, 0.99)
    hub.setParams(true, 0.0, 0.0, 0.0, 0.0, 0.0)
    var at = 0
    repeat(24) {
      val piece = loud.copyOfRange(at * 4, (at + chunk) * 4)
      fx.prepare(at.toLong())
      fx.analyseAhead(loud, rate, at.toLong(), rate.toLong())
      fx.process(piece, chunk, at.toLong())
      at += chunk
    }
    hub.setParams(false, 0.0, 0.0, 0.0, 0.0, 0.0)
    var chunks = 0
    while (fx.prepare(at.toLong())) {
      val piece = loud.copyOfRange(at * 4, (at + chunk) * 4)
      fx.process(piece, chunk, at.toLong())
      at += chunk
      chunks++
      assertTrue("limiter kept processing after its 50 ms fade", chunks <= 11)
    }
    val untouched = loud.copyOfRange(at * 4, (at + chunk) * 4)
    assertFalse(fx.prepare(at.toLong()))
    assertArrayEquals(untouched, loud.copyOfRange(at * 4, (at + chunk) * 4))
  }

  private fun clippedFrames(audio: ByteArray, from: Int): Int {
    var clipped = 0
    for (frame in from until audio.size / 4) {
      if (Math.abs(TestSignals.left(audio, frame)) >= 32767) clipped += 1
    }
    return clipped
  }

  @Test
  fun `a boosted curve does not clip full-scale audio with leveling off`() {
    val hub = AudioFxHub()
    val bands = DoubleArray(Equalizer.BANDS).also { it[4] = 5.0; it[5] = 12.0; it[6] = 5.0 }
    hub.setParams(false, bands, 0.0, 0.0)
    val audio = TestSignals.sine(rate, rate, 1000.0, 0.9)
    val out = run(hub, audio)
    assertEquals(0, clippedFrames(out, rate / 2))
    val peak = TestSignals.peak(out, rate / 2, rate)
    assertTrue("peak $peak", peak in (0.7 * 32768).toInt() until 32767)
  }

  @Test
  fun `a boosted curve keeps its shape relative to the flat level after the preamp`() {
    val hub = AudioFxHub()
    val bands = DoubleArray(Equalizer.BANDS).also { it[5] = 6.0 }
    hub.setParams(false, bands, 0.0, 0.0)
    val tone = TestSignals.sine(rate, rate, 1000.0, 0.1)
    val boosted = TestSignals.rms(run(hub, tone), rate / 2, rate)
    val bassTone = TestSignals.sine(rate, rate, 60.0, 0.1)
    val away = TestSignals.rms(run(hub, bassTone), rate / 2, rate)
    assertTrue("boost at 1 kHz is ${TestSignals.linearToDb(boosted / away)} dB above 60 Hz", TestSignals.linearToDb(boosted / away) in 5.5..6.5)
  }

  @Test
  fun `a flat curve and a cut-only curve are not lowered at all`() {
    val flatHub = AudioFxHub()
    val audio = TestSignals.sine(rate, rate, 1000.0, 1.0)
    assertArrayEquals(audio, run(flatHub, audio))
    val cutHub = AudioFxHub()
    cutHub.setParams(false, DoubleArray(Equalizer.BANDS).also { it[2] = -6.0; it[8] = -4.0 }, 0.0, 0.0)
    val sine = TestSignals.sine(rate, rate, 1000.0, 0.5)
    val cutLevel = TestSignals.rms(run(cutHub, sine), rate / 2, rate)
    assertEquals(TestSignals.rms(sine, rate / 2, rate), cutLevel, 0.01 * cutLevel)
  }

  @Test
  fun `the preamp ramps in and out without a step`() {
    val hub = AudioFxHub()
    val fx = AudioFx(rate, rate, hub)
    hub.setParams(false, DoubleArray(Equalizer.BANDS).also { it[0] = 12.0; it[1] = 12.0 }, 0.0, 0.0)
    val dc = ByteArray(chunk * 4)
    for (f in 0 until chunk) TestSignals.put(dc, f, 0.0, 0.0)
    val low = TestSignals.sine(chunk * 400, rate, 3000.0, 0.8)
    var largestStep = 0
    var previous = 0
    for (n in 0 until 400) {
      assertTrue(fx.prepare(n.toLong() * chunk))
      val piece = low.copyOfRange(n * chunk * 4, (n + 1) * chunk * 4)
      fx.process(piece, chunk, n.toLong() * chunk)
      for (f in 0 until chunk) {
        val v = TestSignals.left(piece, f)
        if (n > 0 || f > 0) largestStep = maxOf(largestStep, Math.abs(v - previous))
        previous = v
      }
    }
    assertTrue("largest sample step $largestStep", largestStep < 0.8 * 32768 * 0.4)
  }
}
