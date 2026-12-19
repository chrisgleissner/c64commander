/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import org.junit.Assert.assertEquals
import org.junit.Test

class VicFrameDeltaTest {
  private val bytesPerLine = 4
  private val lines = 6

  private fun frame(vararg changedLines: Int, value: Byte = 7): ByteArray {
    val frame = ByteArray(bytesPerLine * lines)
    for (line in changedLines) frame.fill(value, line * bytesPerLine, (line + 1) * bytesPerLine)
    return frame
  }

  @Test
  fun `the first frame is sent whole`() {
    val delta = VicFrameDelta(bytesPerLine, bytesPerLine * lines)
    assertEquals(VicFrameDelta.Span(0, VicFrameDelta.WHOLE_FRAME), delta.next(frame(), lines))
  }

  @Test
  fun `an identical frame sends no lines`() {
    val delta = VicFrameDelta(bytesPerLine, bytesPerLine * lines)
    delta.next(frame(2), lines)
    assertEquals(VicFrameDelta.Span(0, 0), delta.next(frame(2), lines))
  }

  @Test
  fun `the span runs from the first to the last changed line`() {
    val delta = VicFrameDelta(bytesPerLine, bytesPerLine * lines)
    delta.next(frame(), lines)
    assertEquals(VicFrameDelta.Span(1, 4), delta.next(frame(1, 4), lines))
  }

  @Test
  fun `a single changed byte at the end of a line counts as that line`() {
    val delta = VicFrameDelta(bytesPerLine, bytesPerLine * lines)
    delta.next(frame(), lines)
    val next = frame()
    next[(3 + 1) * bytesPerLine - 1] = 1
    assertEquals(VicFrameDelta.Span(3, 1), delta.next(next, lines))
  }

  @Test
  fun `each span is measured against the frame sent before it`() {
    val delta = VicFrameDelta(bytesPerLine, bytesPerLine * lines)
    delta.next(frame(), lines)
    delta.next(frame(5), lines)
    assertEquals(VicFrameDelta.Span(0, 0), delta.next(frame(5), lines))
    assertEquals(VicFrameDelta.Span(5, 1), delta.next(frame(), lines))
  }

  @Test
  fun `a height change sends the whole frame again`() {
    val delta = VicFrameDelta(bytesPerLine, bytesPerLine * lines)
    delta.next(frame(), lines)
    assertEquals(VicFrameDelta.Span(0, VicFrameDelta.WHOLE_FRAME), delta.next(frame(), lines - 1))
    assertEquals(VicFrameDelta.Span(0, 0), delta.next(frame(), lines - 1))
  }

  @Test
  fun `a still screen is sent whole again at the keyframe interval`() {
    val delta = VicFrameDelta(bytesPerLine, bytesPerLine * lines, keyframeInterval = 3)
    assertEquals(VicFrameDelta.Span(0, VicFrameDelta.WHOLE_FRAME), delta.next(frame(), lines))
    assertEquals(VicFrameDelta.Span(0, 0), delta.next(frame(), lines))
    assertEquals(VicFrameDelta.Span(2, 1), delta.next(frame(2), lines))
    assertEquals(VicFrameDelta.Span(0, VicFrameDelta.WHOLE_FRAME), delta.next(frame(2), lines))
    assertEquals(VicFrameDelta.Span(0, 0), delta.next(frame(2), lines))
  }

  @Test
  fun `lines beyond the frame height are ignored`() {
    val delta = VicFrameDelta(bytesPerLine, bytesPerLine * lines)
    delta.next(frame(), lines - 1)
    assertEquals(VicFrameDelta.Span(0, 0), delta.next(frame(lines - 1), lines - 1))
  }

  @Test
  fun `a span covers the bytes of its lines`() {
    assertEquals(0 until 24, VicFrameDelta.Span(0, VicFrameDelta.WHOLE_FRAME).bytes(bytesPerLine, 24))
    assertEquals(8 until 16, VicFrameDelta.Span(2, 2).bytes(bytesPerLine, 24))
    assertEquals(true, VicFrameDelta.Span(0, 0).bytes(bytesPerLine, 24).isEmpty())
  }
}
