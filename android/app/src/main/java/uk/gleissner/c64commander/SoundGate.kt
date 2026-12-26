/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import java.net.InetAddress
import kotlin.math.abs

/**
 * What a socket takes: the packets of one link, in the format of that link. Two links of a C64 have two addresses, so
 * [sender] keeps out what the other link still sends. It is null for firmware that cannot name it, which has Ethernet
 * streams only.
 */
internal class StreamSource(val sender: InetAddress?, val wifiSound: WifiSoundReceiver?, val isWifi: Boolean) {
  val wiredSound = NumberedPackets()
}

/** Gets the packets of a stream one by one. */
internal fun interface PacketTaker {
  fun take(data: ByteArray, offset: Int, length: Int, arrivalNanos: Long)
}

/**
 * Holds packets back until their numbers prove that they are a stream, and then gives them out in order. A packet with
 * any other number is not taken for a part of the stream. `soundGate.ts` has the TypeScript twin.
 */
internal class NumberedPackets(private val blocksOfTwo: Boolean = false) {
  private class Packet(val data: ByteArray, val arrivalNanos: Long)

  private val waiting = ArrayList<Packet>(PACKETS_IN_A_ROW)
  private var last = -1
  private var newest = -1

  fun admit(
      data: ByteArray,
      offset: Int,
      length: Int,
      arrivalNanos: Long,
      taker: PacketTaker,
  ) {
    val number = VicFormat.u16(data, offset)
    if (last >= 0) {
      val step = (number - last).toShort().toInt()
      if (abs(step) <= NEAR_NUMBERS) {
        if (step > 0) last = number
        waiting.clear()
        taker.take(data, offset, length, arrivalNanos)
        return
      }
    }
    val step = (number - newest) and 0xFFFF
    if (step != 1 && !(blocksOfTwo && step == 0)) waiting.clear()
    newest = number
    waiting.add(Packet(data.copyOfRange(offset, offset + length), arrivalNanos))
    if (waiting.size < PACKETS_IN_A_ROW) return
    last = number
    for (packet in waiting) taker.take(packet.data, 0, packet.data.size, packet.arrivalNanos)
    waiting.clear()
  }

  private companion object {
    /** How far the number of a packet may be from the last one, which is 128 ms of sound over Ethernet. */
    const val NEAR_NUMBERS = 32
    const val PACKETS_IN_A_ROW = 3
  }
}

/**
 * The last check before sound reaches the speaker. Data that is read as sound although it is none is noise at full
 * volume, which can damage the hearing. The address of the sender and the format keep it away; this is for the case
 * that they fail. `soundGate.ts` has the TypeScript twin.
 */
internal object SoundCheck {
  /** Packed or random data has this level and more when it is read as samples. Loud music seldom does. */
  private const val LOUD_POWER = 12_000.0 * 12_000.0

  /** Samples of sound resemble the sample before them, or the other channel. Those of data resemble neither. */
  private const val RESEMBLANCE = 0.35

  /** Whether interleaved 16-bit samples look like data that is no sound: loud, and each value unrelated to the others. */
  fun looksLikeData(pcm: ByteArray, offset: Int, length: Int): Boolean {
    val pairs = length / AudioPipeline.BYTES_PER_FRAME
    var power = 0L
    var withPrevious = 0L
    var withOther = 0L
    var previousLeft = 0L
    var previousRight = 0L
    for (pair in 0 until pairs) {
      val left = PcmS16.read(pcm, offset + 4 * pair).toLong()
      val right = PcmS16.read(pcm, offset + 4 * pair + 2).toLong()
      power += left * left + right * right
      withPrevious += left * previousLeft + right * previousRight
      withOther += 2 * left * right
      previousLeft = left
      previousRight = right
    }
    return power > 2 * pairs * LOUD_POWER &&
        abs(withPrevious) < RESEMBLANCE * power &&
        abs(withOther) < RESEMBLANCE * power
  }
}
