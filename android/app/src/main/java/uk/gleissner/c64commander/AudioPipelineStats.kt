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

internal data class AudioPipelineStats(
    /** PCM queued ahead of the speaker (ring + track), i.e. the current output latency. */
    val bufferedMs: Double,
    /** Times the `AudioTrack` itself ran dry — the mixer pulled silence. */
    val underruns: Int,
    /** PCM the pipeline could not play: refused by a full ring, or trimmed to hold latency down. */
    val droppedBytes: Long,
    /** Silence written because the ring was empty when the speaker needed audio. */
    val concealedMs: Double,
    val trackSampleRate: Int,
    val trackChannels: Int,
    val trackBufferFrames: Int,
    /** Ring depth alone (ms) — the jitter cushion, separately from the track's own buffer. */
    val jitterBufferMs: Double,
    /** The cushion the pipeline is currently aiming to hold (ms); grows to fit a bursty link. */
    val targetJitterMs: Double,
    /** Current resampling ratio as a fraction of nominal — the drift correction being applied. */
    val driftCorrection: Double,
) {
  companion object {
    val ZERO = AudioPipelineStats(0.0, 0, 0L, 0.0, 0, 0, 0, 0.0, 0.0, 1.0)
  }
}

/**
 * Everything a caller can learn about the audio path, in one shape for both entry points.
 *
 * It deliberately reports the two failures separately. Audio the pipeline could not accept
 * (`droppedBytes`) and sound it had to invent (`concealedMs`) are opposite faults: arriving too fast,
 * and not arriving at all.
 */
internal fun audioStatsPayload(
  stats: AudioPipelineStats,
  arrivals: StreamArrivalMonitor.Snapshot,
  senders: Set<String>?,
  senderFilter: StreamSenderFilter,
): JSObject {
  val result = JSObject()
  result.put("bufferedMs", stats.bufferedMs)
  result.put("underruns", stats.underruns)
  result.put("droppedBytes", stats.droppedBytes)
  result.put("concealedMs", stats.concealedMs)
  result.put("jitterBufferMs", stats.jitterBufferMs)
  // The cushion the pipeline decided this link needs, and how hard the converter is working to
  // hold it. Reported because "how deep is the buffer" alone cannot tell a healthy stream from one
  // that is only staying afloat by playing everything fractionally fast.
  result.put("targetJitterMs", stats.targetJitterMs)
  result.put("driftCorrection", stats.driftCorrection)
  // What the track is ACTUALLY doing, not what was requested. A track running at a different rate
  // or channel count than the stream plays it at the wrong speed and pitch while quietly
  // overflowing its buffer, and nothing else in the stats would show it.
  result.put("trackSampleRate", stats.trackSampleRate)
  result.put("trackChannels", stats.trackChannels)
  result.put("trackBufferFrames", stats.trackBufferFrames)
  val arrival = JSObject()
  arrival.put("packets", arrivals.packets)
  arrival.put("meanGapMs", arrivals.meanGapMs)
  arrival.put("maxGapMs", arrivals.maxGapMs)
  arrival.put("gapsOver20ms", arrivals.gapsOver20ms)
  arrival.put("gapsOver50ms", arrivals.gapsOver50ms)
  arrival.put("maxClump", arrivals.maxClump)
  arrival.put("lostPackets", arrivals.lostPackets)
  result.put("arrival", arrival)
  val senderList = JSArray()
  senders?.forEach { senderList.put(it) }
  result.put("senders", senderList)
  // What the sender filter refused, beside what it let through. A stream can look perfectly dead
  // here while the socket is busy; these two say which of the two it is.
  result.put("rejectedPackets", senderFilter.rejectedPackets("audio"))
  result.put("lastRejectedSource", senderFilter.lastRejectedSource("audio")?.hostAddress)
  return result
}
