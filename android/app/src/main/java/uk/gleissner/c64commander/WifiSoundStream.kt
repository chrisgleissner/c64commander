/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

import uk.gleissner.c64commander.WifiSoundPacket.Companion.BLOCK_PAIRS

/**
 * Unpacks the audio stream over Wi-Fi into the 48 kHz stereo PCM of the Ethernet stream.
 *
 * A Wi-Fi packet holds up to 8 ms of sound, packed without loss, mono or stereo, at 48 or 24 kHz. A lost packet leaves
 * a gap of known length, which is filled with the method that docs/c64/c64u-stream-spec.md gives for lost sound. The
 * gap keeps its length, so sound and picture stay together. `wifiSoundStream.ts` is the TypeScript twin.
 */
internal class WifiSoundStream(
    /**
     * For how many pairs the output has been silent because this stream did not deliver. That part of a gap has been
     * heard as silence, so only the rest is filled and the next sound is on time.
     */
    private val silentPairs: () -> Long = { 0L },
) {
  /** Lost sound in units of 4 ms, the length of an Ethernet packet. */
  var lostPackets = 0L
    private set

  /** Pairs at 48 kHz that were made up to fill gaps. */
  var filledPairs = 0L
    private set

  /** Packets that do not follow the format. */
  var ignored = 0
    private set

  /** The number of a sound format that this app cannot decode, or null. */
  @Volatile
  var unknownFormat: Int? = null
    private set

  /** Whether the newest block is mono, or null before the first one. */
  var mono: Boolean? = null
    private set

  private var block = -1

  /** All positions within a block count in pairs at 48 kHz, whatever the rate of the packet. */
  private var received = 0
  private var lostPairs = 0L
  private var afterUnknown = false
  private val upsampler = HalfbandUpsampler()
  private val filler = LostSoundFiller()

  /** The sound to play after this packet, with the gap before it filled, or null when the packet adds nothing. */
  fun ingest(data: ByteArray, offset: Int, length: Int): ShortArray? {
    if (length < WifiSoundPacket.HEADER_BYTES) {
      ignored++
      return null
    }
    val number = VicFormat.u16(data, offset)
    val format = (data[offset + 2].toInt() and 0xFF) shr 4
    val packet = if (format == 0) WifiSoundPacket.decode(data, offset, length) else null
    if (format == 0 && packet == null) {
      ignored++
      return null
    }
    val scale = packet?.scale ?: 1
    val first = (packet?.first ?: 0) * scale
    var missing = 0
    var continues = !afterUnknown
    if (block >= 0) {
      val step = (number - block) and 0xFFFF
      when {
        step == 0 -> {
          if (first == 0 || first < received) return null
          missing = first - received
        }
        step > 0xFFFF - BLOCKS_BEHIND -> return null
        step <= BLOCKS_AHEAD -> missing = BLOCK_PAIRS - received + (step - 1) * BLOCK_PAIRS + first
        else -> continues = false
      }
    }
    block = number
    if (packet == null) {
      unknownFormat = format
      afterUnknown = true
      mono = null
      received = BLOCK_PAIRS
      return output(missing, ShortArray(2 * BLOCK_PAIRS), false)
    }
    unknownFormat = null
    afterUnknown = false
    mono = packet.mono
    if (missing > 0 || !continues || scale == 1) upsampler.reset()
    val samples = if (scale == 2) upsampler.process(packet.samples) else packet.samples
    received = first + samples.size / 2
    return output(missing, samples, continues)
  }

  /** The last sound was not played, so nothing of it may fill the next gap. */
  fun forgetSound() = filler.reset()

  private fun output(missing: Int, next: ShortArray, continues: Boolean): ShortArray {
    if (missing == 0) return if (continues) filler.append(next) else filler.join(next)
    lostPairs += missing
    lostPackets = (lostPairs + PAIRS_PER_LOSS - 1) / PAIRS_PER_LOSS
    // Whole packets only, so that the sound after the gap keeps its place in the packets that are made of it.
    val heard = silentPairs() / PAIRS_PER_LOSS * PAIRS_PER_LOSS
    val skip = heard.coerceIn(0L, missing.toLong()).toInt()
    filledPairs += missing - skip
    return filler.fill(missing, next, skip)
  }

  private companion object {
    const val BLOCKS_AHEAD = 250
    const val BLOCKS_BEHIND = 16

    /** Pairs in one packet of the Ethernet stream, the unit in which the app counts lost sound. */
    const val PAIRS_PER_LOSS = 192
  }
}
