/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ForegroundPresenceTest {
  @After fun reset() = ForegroundPresence.reset()

  @Test
  fun `an app that was never resumed was not in front`() {
    assertFalse(ForegroundPresence.wasInFront(nowMs = 10_000))
  }

  @Test
  fun `a resumed app is in front`() {
    ForegroundPresence.onResumed()
    assertTrue(ForegroundPresence.wasInFront(nowMs = 10_000))
  }

  @Test
  fun `an app paused within the recent window still counts as in front`() {
    ForegroundPresence.onResumed()
    ForegroundPresence.onPaused(nowMs = 10_000)
    assertTrue(ForegroundPresence.wasInFront(nowMs = 10_000 + ForegroundPresence.RECENT_MS))
  }

  @Test
  fun `an app paused longer ago was not in front`() {
    ForegroundPresence.onResumed()
    ForegroundPresence.onPaused(nowMs = 10_000)
    assertFalse(ForegroundPresence.wasInFront(nowMs = 10_001 + ForegroundPresence.RECENT_MS))
  }

  @Test
  fun `a companion command answered in front keeps the next press of a burst in front`() {
    ForegroundPresence.onResumed()
    ForegroundPresence.onPaused(nowMs = 10_000)
    val window = ForegroundPresence.RECENT_MS

    assertTrue(ForegroundPresence.answerCompanionCommand(nowMs = 10_000 + window))
    assertTrue(ForegroundPresence.answerCompanionCommand(nowMs = 10_000 + 2 * window))
    assertFalse(ForegroundPresence.answerCompanionCommand(nowMs = 10_001 + 3 * window))
  }

  @Test
  fun `a companion command from elsewhere does not open the window`() {
    assertFalse(ForegroundPresence.answerCompanionCommand(nowMs = 10_000))
    assertFalse(ForegroundPresence.wasInFront(nowMs = 10_001))
  }
}
