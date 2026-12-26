/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */
package uk.gleissner.c64commander

/** Where the sound of a stream goes. [AudioPipeline] is the one of the speaker. */
internal interface SoundSink {
  /** Pairs at the rate of the source for which the speaker has been silent since the last [offer]. */
  val silentPairs: Long

  /** Returns false when nothing of the sound will be heard. */
  fun offer(data: ByteArray, offset: Int, length: Int): Boolean

  /** Counts [frames] of the sound offered next as made up to fill a gap. */
  fun noteFilled(frames: Long)
}

/**
 * Receives the sound stream over Wi-Fi on the receive thread, and hands it on in the form of the Ethernet stream:
 * plain stereo sound to the speaker, and numbered packets of 4 ms to the web layer while that listens.
 */
internal class WifiSoundReceiver(
    private val arrivals: StreamArrivalMonitor,
    private val sink: () -> SoundSink?,
    private val emitPacket: (packet: ByteArray, arrivalNanos: Long) -> Unit,
) {
  private val stream = WifiSoundStream { sink()?.silentPairs ?: 0L }
  private val packet = ByteArray(SEQ_BYTES + PACKET_BYTES)
  private var filled = 0
  private var seq = 0
  private val blocks = NumberedPackets(blocksOfTwo = true)
  private var webListens = false
  private val takeBlock = PacketTaker(::unpack)

  val unknownFormat: Int?
    get() = stream.unknownFormat

  fun ingest(data: ByteArray, offset: Int, length: Int, arrivalNanos: Long, webListens: Boolean) {
    if (length == EthernetPacket.SOUND_BYTES || length !in WifiSoundPacket.HEADER_BYTES..WifiSoundPacket.MAX_PACKET_BYTES) return
    this.webListens = webListens
    blocks.admit(data, offset, length, arrivalNanos, takeBlock)
  }

  private fun unpack(data: ByteArray, offset: Int, length: Int, arrivalNanos: Long) {
    val lostBefore = stream.lostPackets
    val filledBefore = stream.filledPairs
    val samples = stream.ingest(data, offset, length)
    arrivals.record(arrivalNanos, NO_SEQUENCE)
    arrivals.noteLost(stream.lostPackets - lostBefore)
    if (samples == null) return
    val pcm = toBytes(samples)
    // The speaker comes first: a call into the web layer takes long enough to be heard.
    sink()?.let { speaker ->
      speaker.noteFilled(stream.filledPairs - filledBefore)
      // In small pieces, so that a ring that is almost full takes what fits.
      var heard = true
      for (at in pcm.indices step PACKET_BYTES) {
        heard = speaker.offer(pcm, at, minOf(PACKET_BYTES, pcm.size - at)) && heard
      }
      // A gap is filled from what was heard only.
      if (!heard) stream.forgetSound()
    }
    if (webListens) emitPackets(pcm, arrivalNanos) else filled = 0
  }

  private fun emitPackets(pcm: ByteArray, arrivalNanos: Long) {
    // The sound of this packet ended when it arrived, so the parts before its end are older.
    var older = (filled + pcm.size) / PACKET_BYTES - 1
    var at = 0
    while (at < pcm.size) {
      val take = minOf(PACKET_BYTES - filled, pcm.size - at)
      System.arraycopy(pcm, at, packet, SEQ_BYTES + filled, take)
      filled += take
      at += take
      if (filled < PACKET_BYTES) return
      packet[0] = seq.toByte()
      packet[1] = (seq shr 8).toByte()
      emitPacket(packet, arrivalNanos - older * PACKET_NANOS)
      older--
      seq = (seq + 1) and 0xFFFF
      filled = 0
    }
  }

  private fun toBytes(samples: ShortArray): ByteArray {
    val bytes = ByteArray(2 * samples.size)
    for (index in samples.indices) PcmS16.write(bytes, 2 * index, samples[index].toDouble())
    return bytes
  }

  private companion object {
    const val NO_SEQUENCE = -1
    const val SEQ_BYTES = 2
    const val PACKET_BYTES = 192 * AudioPipeline.BYTES_PER_FRAME
    const val PACKET_NANOS = 4_000_000L
  }
}
