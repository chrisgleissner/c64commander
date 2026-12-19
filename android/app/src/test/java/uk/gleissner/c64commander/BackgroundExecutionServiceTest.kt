/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

package uk.gleissner.c64commander

import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.os.ResultReceiver
import android.support.v4.media.session.MediaSessionCompat
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.shadows.ShadowLog
import org.robolectric.shadows.ShadowLooper
import org.robolectric.shadows.ShadowService
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import java.util.concurrent.TimeUnit

/**
 * Robolectric's own MediaSession shadow only stubs the constructor, and the framework class keeps
 * no field holding the metadata it was given, so the only way to see what the service published is
 * to record the call. Everything else about the session still runs the real framework code.
 */
@Implements(MediaSession::class)
class RecordingMediaSessionShadow {
    companion object {
        @JvmStatic var lastMetadata: MediaMetadata? = null
        @JvmStatic var lastSessionActivity: android.app.PendingIntent? = null
        @JvmStatic var sessionActivityCalls = 0
    }

    @Implementation
    protected fun setSessionActivity(intent: android.app.PendingIntent?) {
        lastSessionActivity = intent
        sessionActivityCalls++
    }

    @Implementation
    protected fun __constructor__(context: Context, tag: String) {
        // The real constructor talks to the media session service, which Robolectric does not run.
    }

    @Implementation
    protected fun setMetadata(metadata: MediaMetadata?) {
        lastMetadata = metadata
    }
}

/** What Android 12+ does when a service calls startForeground() while its app is in the background. */
@Implements(Service::class)
class ForegroundStartRefusedShadow : ShadowService() {
    @Implementation
    override fun startForeground(id: Int, notification: Notification) {
        throw ForegroundServiceStartNotAllowedException("startForeground() not allowed from the background")
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [Build.VERSION_CODES.TIRAMISU], shadows = [RecordingMediaSessionShadow::class])
class BackgroundExecutionServiceTest {

    private lateinit var controller: ServiceController<BackgroundExecutionService>
    private lateinit var service: BackgroundExecutionService

    @Before
    fun setUp() {
        RecordingMediaSessionShadow.lastMetadata = null
        RecordingMediaSessionShadow.lastSessionActivity = null
        RecordingMediaSessionShadow.sessionActivityCalls = 0
        setIsRunning(false)
        setRunningInstance(null)
        setCompanionField("commandGeneration", 0L)
        setCompanionField("startPendingGeneration", null)
        controller = Robolectric.buildService(BackgroundExecutionService::class.java)
        service = controller.get()
    }

    @After
    fun tearDown() {
        try {
            controller.destroy()
        } catch (_: Exception) {
            // Service may already be destroyed
        }
        setIsRunning(false)
        setRunningInstance(null)
        setCompanionField("commandGeneration", 0L)
        setCompanionField("startPendingGeneration", null)
    }

    // Helper to set the static isRunning field via reflection for testing
    private fun setIsRunning(value: Boolean) {
        val field = BackgroundExecutionService::class.java.getDeclaredField("isRunning")
        field.isAccessible = true
        field.set(null, value)
    }

    private fun setRunningInstance(value: BackgroundExecutionService?) {
        val field = BackgroundExecutionService::class.java.getDeclaredField("runningInstance")
        field.isAccessible = true
        field.set(null, value)
    }

    private fun setCompanionField(name: String, value: Any?) {
        val field = BackgroundExecutionService::class.java.getDeclaredField(name)
        field.isAccessible = true
        field.set(null, value)
    }

    private fun getPrivateField(name: String): Any? {
        val field = BackgroundExecutionService::class.java.getDeclaredField(name)
        field.isAccessible = true
        return field.get(service)
    }

    private fun frameworkSession(): MediaSession? =
            when (val session = getPrivateField("mediaSession")) {
                is MediaSessionCompat -> session.mediaSession as MediaSession
                else -> session as MediaSession?
            }

    private fun startService(startId: Int = 0) {
        service.onStartCommand(Intent(service, BackgroundExecutionService::class.java), 0, startId)
    }

    private fun setPlaybackState(paused: Boolean, startId: Int = 1) {
        val intent = Intent(BackgroundExecutionService.ACTION_SET_PLAYBACK_STATE)
        intent.putExtra(BackgroundExecutionService.EXTRA_PAUSED, paused)
        service.onStartCommand(intent, 0, startId)
    }

    private fun heldWakeLock(): android.os.PowerManager.WakeLock? {
        val wakeLock = getPrivateField("wakeLock") as? android.os.PowerManager.WakeLock
        return if (wakeLock?.isHeld == true) wakeLock else null
    }

    // Same reflection route as `the media session is given a callback`: Robolectric's MediaController is not
    // wired to the session, so the state the service published is only visible on the field.
    private fun playbackStateOf(session: MediaSession?): Int {
        val field = MediaSession::class.java.getDeclaredField("mPlaybackState")
        field.isAccessible = true
        val state = field.get(session) as android.media.session.PlaybackState?
        assertNotNull("Expected the session to advertise a playback state", state)
        return state!!.state
    }

    private fun playbackStateActionsOf(session: MediaSession?): Long {
        val field = MediaSession::class.java.getDeclaredField("mPlaybackState")
        field.isAccessible = true
        val state = field.get(session) as android.media.session.PlaybackState?
        assertNotNull("Expected the session to advertise a playback state", state)
        return state!!.actions
    }

    private fun notificationId(): Int {
        val field = BackgroundExecutionService::class.java.getDeclaredField("NOTIFICATION_ID")
        field.isAccessible = true
        return field.getInt(null)
    }

    private fun flushNotificationCoalesceWindow() {
        ShadowLooper.shadowMainLooper()
                .idleFor(BackgroundExecutionService.NOTIFICATION_COALESCE_MS, TimeUnit.MILLISECONDS)
    }

    private fun currentNotificationText(): String? {
        flushNotificationCoalesceWindow()
        val manager = service.getSystemService(android.app.NotificationManager::class.java)
        val notification =
                Shadows.shadowOf(manager).getNotification(notificationId())
                        ?: Shadows.shadowOf(service).lastForegroundNotification
        return notification?.extras?.getCharSequence(android.app.Notification.EXTRA_TEXT)?.toString()
    }

    @Test
    fun serviceStartsSetsIsRunning() {
        controller.create()
        startService()
        assertTrue("Service should be running after start", BackgroundExecutionService.isRunning)
    }

    @Test
    fun serviceStopClearsIsRunning() {
        controller.create()
        startService()
        assertTrue(BackgroundExecutionService.isRunning)

        controller.destroy()
        assertFalse("Service should not be running after destroy", BackgroundExecutionService.isRunning)
    }

    @Test
    fun startCommandIsIdempotent() {
        controller.create()
        startService()
        assertTrue(BackgroundExecutionService.isRunning)

        // Second start command should not fail
        startService(1)
        assertTrue("Service should still be running after second startCommand", BackgroundExecutionService.isRunning)
    }

    @Test
    fun updateDueAtAcceptsPositiveValue() {
        controller.create()
        startService()

        val intent = Intent(BackgroundExecutionService.ACTION_UPDATE_DUE_AT)
        intent.putExtra(BackgroundExecutionService.EXTRA_DUE_AT_MS, System.currentTimeMillis() + 30_000L)
        service.onStartCommand(intent, 0, 1)

        // Service should still be running (no crash, no immediate stop)
        assertTrue(BackgroundExecutionService.isRunning)
    }

    @Test
    fun updateDueAtClearsOnNegativeValue() {
        controller.create()
        startService()

        val intent = Intent(BackgroundExecutionService.ACTION_UPDATE_DUE_AT)
        intent.putExtra(BackgroundExecutionService.EXTRA_DUE_AT_MS, -1L)
        service.onStartCommand(intent, 0, 1)

        assertTrue("Service should remain running after clearing dueAt", BackgroundExecutionService.isRunning)
    }

    @Test
    fun updateDueAtClearsOnMissingExtra() {
        controller.create()
        startService()

        val intent = Intent(BackgroundExecutionService.ACTION_UPDATE_DUE_AT)
        // No EXTRA_DUE_AT_MS set — should clear
        service.onStartCommand(intent, 0, 1)

        assertTrue("Service should remain running after clearing dueAt (no extra)", BackgroundExecutionService.isRunning)
    }

    @Test
    fun `companion start sends fresh intent even when already running`() {
        // HARD20-007: the old `if (isRunning) return` fast path swallowed a
        // start racing asynchronous stop destruction. start() now always
        // sends a fresh-generation intent; onStartCommand's staleness check
        // makes the genuinely-already-running case safe.
        setIsRunning(true)
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.start(appContext)

        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        val startIntent = shadowApp.nextStartedService
        assertNotNull(
            "HARD20-007: start() must send a fresh intent even when isRunning is true",
            startIntent,
        )
        assertEquals(BackgroundExecutionService::class.java.name, startIntent?.component?.className)
        val generation = startIntent?.getLongExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 0L) ?: 0L
        assertTrue("HARD20-007: racing start must carry a fresh generation", generation > 0L)
        assertTrue(BackgroundExecutionService.isRunning)
    }

    @Test
    fun `companion stop ignores when not running`() {
        setIsRunning(false)
        // Should not throw or crash
        BackgroundExecutionService.stop(service)
        assertFalse(BackgroundExecutionService.isRunning)
    }

    @Test
    fun destroyReleasesResources() {
        controller.create()
        startService()
        assertTrue(BackgroundExecutionService.isRunning)

        controller.destroy()
        assertFalse("isRunning should be false after destroy", BackgroundExecutionService.isRunning)
    }

    @Test
    fun `the service does not auto-stop without dueAt`() {
        controller.create()
        startService()

        ShadowLooper.shadowMainLooper().idleFor(2, TimeUnit.MINUTES)

        assertTrue("Service should remain running without dueAt until explicit stop", BackgroundExecutionService.isRunning)
    }

    @Test
    fun `a sticky restart without a command does not leave an orphan service running`() {
        controller.create()

        val result = service.onStartCommand(null, 0, 1)

        assertEquals(
            "Null sticky restart should not keep a foreground service alive without JS re-registration",
            android.app.Service.START_NOT_STICKY,
            result,
        )
        assertFalse("Null sticky restart should not mark service running", BackgroundExecutionService.isRunning)
    }

    @Test
    fun `a null intent sticky restart stops without calling startForeground`() {
        controller.create()

        val result = service.onStartCommand(null, 0, 1)

        val shadowService = Shadows.shadowOf(service)
        assertEquals(android.app.Service.START_NOT_STICKY, result)
        assertEquals(
            "A sticky restart from the background must not call startForeground",
            0,
            shadowService.lastForegroundNotificationId,
        )
        assertTrue("A sticky restart must stop the service", shadowService.isStoppedBySelf)
    }

    @Test
    @Config(shadows = [ForegroundStartRefusedShadow::class])
    fun `null intent sticky restart survives a platform that refuses foreground starts`() {
        controller.create()

        val result = service.onStartCommand(null, 0, 1)

        assertEquals(android.app.Service.START_NOT_STICKY, result)
        assertTrue(Shadows.shadowOf(service).isStoppedBySelf)
    }

    @Test
    @Config(shadows = [ForegroundStartRefusedShadow::class])
    fun `a stale generation intent logs a refused foreground start and still stops`() {
        controller.create()
        setCompanionField("commandGeneration", 5L)
        ShadowLog.clear()

        val staleIntent = Intent(service, BackgroundExecutionService::class.java)
        staleIntent.putExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 3L)
        val result = service.onStartCommand(staleIntent, 0, 7)

        assertEquals(android.app.Service.START_NOT_STICKY, result)
        assertTrue(Shadows.shadowOf(service).isStoppedBySelf)
        val logged = ShadowLog.getLogsForTag("BgExecService").single { it.type == android.util.Log.ERROR }
        assertTrue(logged.msg.contains("startId=7"))
        assertTrue(logged.throwable is ForegroundServiceStartNotAllowedException)
    }

    @Test
    fun `a stale generation intent satisfies the foreground contract before stopping`() {
        controller.create()
        setCompanionField("commandGeneration", 5L)

        val staleIntent = Intent(service, BackgroundExecutionService::class.java)
        staleIntent.putExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 3L)
        val result = service.onStartCommand(staleIntent, 0, 1)

        assertEquals(android.app.Service.START_NOT_STICKY, result)
        val shadowService = Shadows.shadowOf(service)
        assertTrue(
            "Stale-generation dispatch must call startForeground before stopping (HARD9-042)",
            shadowService.lastForegroundNotificationId > 0,
        )
        assertTrue("Foreground must be torn back down immediately", shadowService.isForegroundStopped)
        assertFalse(BackgroundExecutionService.isRunning)
    }

    @Test
    fun `a stale generation intent while already running does not tear down the active notification`() {
        controller.create()
        startService()
        assertTrue(BackgroundExecutionService.isRunning)

        val shadowService = Shadows.shadowOf(service)
        assertNotNull("Expected the running service to already show a notification", shadowService.lastForegroundNotification)
        assertFalse("Should not have stopped foreground yet", shadowService.isForegroundStopped)

        setCompanionField("commandGeneration", 5L)
        val staleIntent = Intent(service, BackgroundExecutionService::class.java)
        staleIntent.putExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 3L)
        service.onStartCommand(staleIntent, 0, 2)

        // A stale intent for an ALREADY-running service must not tear down the active
        // notification out from under it - the foreground contract is already satisfied.
        assertFalse(
            "A stale intent for an already-running service must not stop the active foreground notification",
            shadowService.isForegroundStopped,
        )
        assertTrue("Service should remain running", BackgroundExecutionService.isRunning)
    }

    @Test
    fun serviceStartInitializesMediaSession() {
        controller.create()
        startService()

        assertNotNull("MediaSession should be initialized when service starts", getPrivateField("mediaSession"))
    }

    @Test
    fun serviceDestroyReleasesMediaSession() {
        controller.create()
        startService()

        controller.destroy()

        assertNull("MediaSession should be released on destroy", getPrivateField("mediaSession"))
    }

    @Test
    fun `the service does not own audio focus`() {
        // HARD27-006: this service asked for audio focus although it starts for a tune on the Play
        // page and not for the A/V mirror, and abandoned it on its own lifecycle rather than the
        // speaker's. StreamUdpPlugin holds focus around the sink both sources play through. Two
        // requests from one app are also not free: the second takes focus off the first, so our own
        // service would receive the loss meant for another app.
        val audio =
                ApplicationProvider.getApplicationContext<android.content.Context>()
                        .getSystemService(android.content.Context.AUDIO_SERVICE) as AudioManager
        val shadow = Shadows.shadowOf(audio)

        controller.create()
        startService()

        assertNull("the background service must not request audio focus", shadow.lastAudioFocusRequest)
    }

    @Test
    fun `the notification title uses the app name resource instead of hardcoded branding`() {
        controller.create()
        startService()

        val shadowService = Shadows.shadowOf(service)
        val notification = shadowService.lastForegroundNotification
        assertNotNull("Expected an active foreground notification", notification)
        val title = notification?.extras?.getCharSequence(android.app.Notification.EXTRA_TITLE)?.toString()
        assertEquals(
            "Notification title must use the app_name resource so C64U Remote is not mis-branded as C64 Commander (HARD11-005)",
            service.getString(R.string.app_name),
            title,
        )
    }

    @Test
    fun onBindReturnsNull() {
        controller.create()
        assertNull("onBind should return null for a started service", service.onBind(null))
    }

    @Test
    @Config(sdk = [Build.VERSION_CODES.N])
    fun `the companion start uses startService on pre-O`() {
        setIsRunning(false)
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.start(appContext)

        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        val started = shadowApp.nextStartedService
        assertNotNull("Expected startService intent on pre-O", started)
        assertEquals(BackgroundExecutionService::class.java.name, started?.component?.className)
    }

    @Test
    @Config(sdk = [Build.VERSION_CODES.N])
    fun `updateDueAt uses startService on pre-O when a start is pending`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        // A non-null dueAt update only forwards while a start() is genuinely
        // pending (HARD9-041) — mirrors `updateDueAt null during a pending start queues a clear intent`.
        BackgroundExecutionService.start(appContext)
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        assertNotNull("Expected initial start intent", shadowApp.nextStartedService)

        BackgroundExecutionService.updateDueAt(appContext, System.currentTimeMillis() + 10_000L)

        val started = shadowApp.nextStartedService
        assertNotNull("Expected updateDueAt to forward via startService on pre-O while a start is pending", started)
        assertEquals(
            BackgroundExecutionService.ACTION_UPDATE_DUE_AT,
            started?.action,
        )
    }

    @Test
    fun `updateDueAt null does not start a stopped service`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.updateDueAt(appContext, null)

        assertFalse("Stopped service should remain stopped after clearing dueAt", BackgroundExecutionService.isRunning)
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        assertNull("Expected no service start for a stopped-service dueAt clear", shadowApp.nextStartedService)
    }

    @Test
    fun `updateDueAt non-null does not start a stopped service`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.updateDueAt(appContext, System.currentTimeMillis() + 10_000L)

        assertFalse("Stopped service should remain stopped after a dueAt update (HARD9-041)", BackgroundExecutionService.isRunning)
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        assertNull("Expected no service start for a stopped-service dueAt update", shadowApp.nextStartedService)
    }

    @Test
    fun `updateDueAt null during a pending start queues a clear intent`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.start(appContext)
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        assertNotNull("Expected initial start intent", shadowApp.nextStartedService)

        BackgroundExecutionService.updateDueAt(appContext, null)

        val clearIntent = shadowApp.nextStartedService
        assertNotNull("Expected dueAt clear intent while start is pending", clearIntent)
        assertEquals(BackgroundExecutionService.ACTION_UPDATE_DUE_AT, clearIntent?.action)
    }

    @Test
    fun `a stale queued start after a stop does not start the service`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.start(appContext)
        val startIntent = Shadows.shadowOf(appContext as android.app.Application).nextStartedService
        assertNotNull("Expected initial start intent", startIntent)

        BackgroundExecutionService.stop(appContext)
        controller.create()
        service.onStartCommand(startIntent, 0, 1)

        assertFalse("Stale start intent should not leave service running", BackgroundExecutionService.isRunning)
    }

    @Test
    fun `a start racing a stop destruction restores the running service with its wake lock`() {
        // HARD20-007: stop() resolves before onDestroy flips isRunning=false,
        // so a start() issued in that window used to see isRunning=true and
        // return early (the old `if (isRunning) return` fast path). The
        // subsequent destroy then left the session with no foreground service
        // and no wake lock. The fix always sends a fresh-generation start
        // intent; this test reproduces the race and verifies the service ends
        // up RUNNING with a wake lock held.
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        // Bring the service up under a real start intent.
        BackgroundExecutionService.start(appContext)
        val initialStart = Shadows.shadowOf(appContext as android.app.Application).nextStartedService
        assertNotNull("Expected initial start intent", initialStart)
        controller.create()
        service.onStartCommand(initialStart, 0, 1)
        assertTrue("Service should be running after initial start", BackgroundExecutionService.isRunning)

        // stop() queues onDestroy; start() races it BEFORE the looper runs the
        // destroy. Both companion calls resolve synchronously, but onDestroy
        // only fires when we drive controller.destroy() below.
        BackgroundExecutionService.stop(appContext)
        BackgroundExecutionService.start(appContext)
        val racingStart = Shadows.shadowOf(appContext as android.app.Application).nextStartedService
        assertNotNull(
            "HARD20-007: start() racing stop destruction must send a fresh intent",
            racingStart,
        )
        val racingGeneration = racingStart?.getLongExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 0L) ?: 0L
        assertTrue(
            "HARD20-007: racing start must carry a fresh generation",
            racingGeneration > 0L,
        )

        // Now the async destroy processes. The old code would leave isRunning
        // false here with no intent to bring the service back (the racing
        // start was swallowed by the isRunning fast path).
        controller.destroy()
        assertFalse("Destroy should have torn down the old service", BackgroundExecutionService.isRunning)

        // The racing start intent must restart the service and acquire a fresh
        // wake lock — the exact invariant the race used to lose.
        controller = Robolectric.buildService(BackgroundExecutionService::class.java)
        service = controller.get()
        controller.create()
        service.onStartCommand(racingStart, 0, 2)
        assertTrue(
            "HARD20-007: racing start must leave the service running after destroy processes",
            BackgroundExecutionService.isRunning,
        )

        val wakeLockField = BackgroundExecutionService::class.java.getDeclaredField("wakeLock")
        wakeLockField.isAccessible = true
        val wakeLock = wakeLockField.get(service) as? android.os.PowerManager.WakeLock
        assertNotNull(
            "HARD20-007: racing start must acquire a wake lock",
            wakeLock,
        )
        assertTrue(
            "HARD20-007: racing start's wake lock must be held",
            wakeLock?.isHeld == true,
        )
    }

    @Test
    fun `updateDueAt non-null after a stop does not resurrect the service`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        // Start and let the service actually come up.
        BackgroundExecutionService.start(appContext)
        val startIntent = Shadows.shadowOf(appContext as android.app.Application).nextStartedService
        assertNotNull("Expected initial start intent", startIntent)
        controller.create()
        service.onStartCommand(startIntent, 0, 1)
        assertTrue(BackgroundExecutionService.isRunning)

        // Stop bumps commandGeneration and clears the pending-start generation.
        BackgroundExecutionService.stop(appContext)
        controller.destroy()
        assertFalse(BackgroundExecutionService.isRunning)

        // A queued auto-advance due update (JS's async latest-intent lane) flushes
        // late, after the app already believes background execution is off.
        BackgroundExecutionService.updateDueAt(appContext, System.currentTimeMillis() + 30_000L)

        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        assertNull(
            "A non-null dueAt update after stop must not resurrect the foreground service (HARD9-041)",
            shadowApp.nextStartedService,
        )
        assertFalse(BackgroundExecutionService.isRunning)
    }

    @Test
    fun `updateDueAt updates a running service without restarting the foreground service`() {
        controller.create()
        startService()
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        val dueAtMs = System.currentTimeMillis() + 10_000L

        BackgroundExecutionService.updateDueAt(appContext, dueAtMs)
        ShadowLooper.shadowMainLooper().idle()

        assertEquals(dueAtMs, getPrivateField("dueAtMs"))
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        assertNull("Expected no new started service intent when service is already running", shadowApp.nextStartedService)
    }

    @Test
    fun `repeated due-at clears log the clear only once`() {
        controller.create()
        startService()
        val set = Intent(BackgroundExecutionService.ACTION_UPDATE_DUE_AT)
        set.putExtra(BackgroundExecutionService.EXTRA_DUE_AT_MS, System.currentTimeMillis() + 30_000L)
        service.onStartCommand(set, 0, 1)
        ShadowLooper.shadowMainLooper().idle()
        ShadowLog.clear()

        repeat(3) { service.onStartCommand(Intent(BackgroundExecutionService.ACTION_UPDATE_DUE_AT), 0, 1) }
        ShadowLooper.shadowMainLooper().idle()

        val cleared = ShadowLog.getLogs().count { it.msg.contains("Cleared dueAtMs watchdog") }
        assertEquals("Only the set-to-cleared transition may be logged", 1, cleared)
    }

    @Test
    fun `updateDueAtInternal fires the broadcast when due is in the past`() {
        controller.create()
        startService()

        val update = Intent(BackgroundExecutionService.ACTION_UPDATE_DUE_AT)
        update.putExtra(BackgroundExecutionService.EXTRA_DUE_AT_MS, System.currentTimeMillis() - 10L)
        service.onStartCommand(update, 0, 1)

        ShadowLooper.shadowMainLooper().idleFor(50, TimeUnit.MILLISECONDS)

        val broadcasts = Shadows.shadowOf(service.application as android.app.Application).broadcastIntents
        val autoSkip = broadcasts.lastOrNull { it.action == BackgroundExecutionService.ACTION_AUTO_SKIP_DUE }
        assertNotNull("Expected auto-skip broadcast for past due value", autoSkip)
        assertTrue((autoSkip?.getLongExtra(BackgroundExecutionService.EXTRA_DUE_AT_MS, -1L) ?: -1L) > 0L)
        assertTrue((autoSkip?.getLongExtra(BackgroundExecutionService.EXTRA_FIRED_AT_MS, -1L) ?: -1L) > 0L)
    }

    @Test
    fun `the auto-skip broadcast is addressed to this package`() {
        controller.create()
        startService()

        val update = Intent(BackgroundExecutionService.ACTION_UPDATE_DUE_AT)
        update.putExtra(BackgroundExecutionService.EXTRA_DUE_AT_MS, System.currentTimeMillis() - 10L)
        service.onStartCommand(update, 0, 1)

        ShadowLooper.shadowMainLooper().idleFor(50, TimeUnit.MILLISECONDS)

        val broadcasts = Shadows.shadowOf(service.application as android.app.Application).broadcastIntents
        val autoSkip = broadcasts.lastOrNull { it.action == BackgroundExecutionService.ACTION_AUTO_SKIP_DUE }
        assertNotNull("Expected auto-skip broadcast for past due value", autoSkip)
        // An implicit broadcast is enqueued and then dropped without ever being
        // dispatched to the plugin's runtime receiver, so the auto-skip is lost.
        assertEquals(
                "Auto-skip broadcast must name this package so it is not implicit",
                service.packageName,
                autoSkip?.getPackage()
        )
    }

    @Test
    fun `the media session answers the compat controller's binder request so system bridges see its state`() {
        controller.create()
        startService()

        var reply: Bundle? = null
        frameworkCallbackOf(frameworkSession())
                .onCommand(
                        "android.support.v4.media.session.command.GET_EXTRA_BINDER",
                        null,
                        object : ResultReceiver(null) {
                            override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
                                reply = resultData
                            }
                        },
                )

        assertNotNull(
                "A MediaControllerCompat built from this session's token must receive the extra binder",
                reply?.getBinder("android.support.v4.media.session.EXTRA_BINDER"),
        )
    }

    private fun frameworkCallbackOf(session: MediaSession?): MediaSession.Callback {
        val handler = MediaSession::class.java.getDeclaredField("mCallback").apply { isAccessible = true }.get(session)
        val callback = handler.javaClass.getDeclaredField("mCallback").apply { isAccessible = true }.get(handler)
        return callback as MediaSession.Callback
    }

    @Test
    fun `the media session is given a callback`() {
        controller.create()
        startService()

        val session = frameworkSession()
        assertNotNull("Expected a MediaSession once the service is running", session)
        // Without a callback the platform never makes this the media-button session, so a headset
        // or lock-screen press reaches nothing. MediaSession keeps the callback in mCallback;
        // a null one means setCallback() was never called.
        val callbackField = MediaSession::class.java.getDeclaredField("mCallback")
        callbackField.isAccessible = true
        assertNotNull("MediaSession must have a callback to receive media buttons", callbackField.get(session))
    }

    @Test
    fun `the media session callback broadcasts each transport command`() {
        controller.create()
        startService()
        val shadowApp = Shadows.shadowOf(service.application as android.app.Application)

        service.mediaSessionCallback.onPlay()
        service.mediaSessionCallback.onPause()
        service.mediaSessionCallback.onStop()

        val commands =
                shadowApp.broadcastIntents
                        .filter { it.action == BackgroundExecutionService.ACTION_TRANSPORT_COMMAND }
        assertEquals(
                listOf(
                        BackgroundExecutionService.TRANSPORT_COMMAND_PLAY,
                        BackgroundExecutionService.TRANSPORT_COMMAND_PLAY_PAUSE,
                        BackgroundExecutionService.TRANSPORT_COMMAND_STOP,
                ),
                commands.map { it.getStringExtra(BackgroundExecutionService.EXTRA_TRANSPORT_COMMAND) },
        )
        assertTrue(
                "Transport broadcasts must name this package so they are not implicit",
                commands.all { it.getPackage() == service.packageName },
        )
    }

    @Test
    fun `stop while the web layer is silent still tells it to stop`() {
        controller.create()
        startService()
        setPlaybackState(paused = false, startId = 2)
        ShadowLooper.shadowMainLooper().idleFor(PlaybackLiveness.HEARTBEAT_TIMEOUT_MS * 2, TimeUnit.MILLISECONDS)
        val shadowApp = Shadows.shadowOf(service.application as android.app.Application)
        shadowApp.clearBroadcastIntents()

        service.mediaSessionCallback.onStop()

        val commands =
                shadowApp.broadcastIntents
                        .filter { it.action == BackgroundExecutionService.ACTION_TRANSPORT_COMMAND }
                        .map { it.getStringExtra(BackgroundExecutionService.EXTRA_TRANSPORT_COMMAND) }
        assertEquals(listOf(BackgroundExecutionService.TRANSPORT_COMMAND_STOP), commands)
        assertTrue(Shadows.shadowOf(service).isStoppedBySelf)
    }

    @Test
    fun `pause keeps the media session alive so headset play still reaches the web layer`() {
        // HARD27-007: pausing used to stop the service, which released the MediaSession. The
        // headset or lock-screen Play that followed reached nothing and the user had to unlock the
        // phone and press Play in the app.
        controller.create()
        startService()
        val shadowApp = Shadows.shadowOf(service.application as android.app.Application)

        setPlaybackState(paused = true)

        assertTrue("A paused session must keep its service", BackgroundExecutionService.isRunning)
        val session = frameworkSession()
        assertNotNull("A paused session must keep its MediaSession", session)
        assertEquals(
                "A paused session must advertise STATE_PAUSED",
                android.media.session.PlaybackState.STATE_PAUSED,
                playbackStateOf(session),
        )

        service.mediaSessionCallback.onPlay()

        val commands =
                shadowApp.broadcastIntents
                        .filter { it.action == BackgroundExecutionService.ACTION_TRANSPORT_COMMAND }
        assertEquals(
                "Headset Play after a pause must still reach the web layer",
                listOf(BackgroundExecutionService.TRANSPORT_COMMAND_PLAY),
                commands.map { it.getStringExtra(BackgroundExecutionService.EXTRA_TRANSPORT_COMMAND) },
        )
    }

    @Test
    fun `pause releases the wake lock and resume reacquires it`() {
        // The wake lock is the resource a pause must give back; the notification and session are
        // what it must keep.
        controller.create()
        startService()
        assertNotNull("Expected a held wake lock while playing", heldWakeLock())

        setPlaybackState(paused = true)
        assertNull("A paused session must not hold a wake lock", heldWakeLock())
        assertTrue("A paused session must keep its service", BackgroundExecutionService.isRunning)

        setPlaybackState(paused = false, startId = 2)
        assertNotNull("Resuming must re-acquire the wake lock", heldWakeLock())
        val session = frameworkSession()
        assertEquals(
                android.media.session.PlaybackState.STATE_PLAYING,
                playbackStateOf(session),
        )
    }

    @Test
    fun `the paused notification says paused and says playing again on resume`() {
        controller.create()
        startService()

        setPlaybackState(paused = true)
        assertEquals("Playback paused", currentNotificationText())

        setPlaybackState(paused = false, startId = 2)
        assertEquals("Playback active", currentNotificationText())
    }

    @Test
    fun `a paused session stops itself once the grace period elapses`() {
        // The grace period bounds the notification: a session paused and forgotten must not keep a
        // foreground service alive indefinitely.
        controller.create()
        startService()
        setPlaybackState(paused = true)

        ShadowLooper.shadowMainLooper()
                .idleFor(BackgroundExecutionService.PAUSED_GRACE_PERIOD_MS - 1_000L, TimeUnit.MILLISECONDS)
        assertFalse(
                "A session paused inside the grace period must not have stopped itself",
                Shadows.shadowOf(service).isStoppedBySelf,
        )

        ShadowLooper.shadowMainLooper().idleFor(2_000L, TimeUnit.MILLISECONDS)
        assertTrue(
                "A paused session must stop itself once the grace period elapses",
                Shadows.shadowOf(service).isStoppedBySelf,
        )
    }

    @Test
    fun `resuming inside the grace period cancels the expiry`() {
        controller.create()
        startService()
        setPlaybackState(paused = true)

        setPlaybackState(paused = false, startId = 2)
        // A playing session is only kept alive by its web layer's heartbeats (issue 504).
        val step = PlaybackLiveness.HEARTBEAT_TIMEOUT_MS / 3
        repeat((BackgroundExecutionService.PAUSED_GRACE_PERIOD_MS * 2 / step).toInt()) {
            ShadowLooper.shadowMainLooper().idleFor(step, TimeUnit.MILLISECONDS)
            BackgroundExecutionService.noteHeartbeat()
        }

        assertFalse(
                "A resumed session must not be stopped by the pause it already left",
                Shadows.shadowOf(service).isStoppedBySelf,
        )
        assertTrue(BackgroundExecutionService.isRunning)
    }

    @Test
    fun `recovering from a stale session clears the resume activity from the media session`() {
        controller.create()
        startService()
        setPlaybackState(paused = false, startId = 2)
        ShadowLooper.shadowMainLooper().idleFor(PlaybackLiveness.HEARTBEAT_TIMEOUT_MS * 2, TimeUnit.MILLISECONDS)
        assertNotNull(
                "A silent web layer must leave the resume activity on the session",
                RecordingMediaSessionShadow.lastSessionActivity,
        )

        setPlaybackState(paused = false, startId = 3)

        assertNull(
                "A returning web layer must take the resume request off the session",
                RecordingMediaSessionShadow.lastSessionActivity,
        )
    }

    @Test
    fun `a stale session offers neither previous nor next on the session and relays no previous`() {
        controller.create()
        startService()
        setPlaybackState(paused = false, startId = 2)
        ShadowLooper.shadowMainLooper().idleFor(PlaybackLiveness.HEARTBEAT_TIMEOUT_MS * 2, TimeUnit.MILLISECONDS)
        val session = frameworkSession()

        assertEquals(android.media.session.PlaybackState.ACTION_STOP, playbackStateActionsOf(session))
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        shadowApp.clearBroadcastIntents()

        service.mediaSessionCallback.onSkipToPrevious()

        assertTrue(
                "Previous has no web layer to reach while the session is stale",
                shadowApp.broadcastIntents.none { it.action == BackgroundExecutionService.ACTION_TRANSPORT_COMMAND },
        )
    }

    @Test
    fun `the companion pause updates the running service without restarting it`() {
        controller.create()
        startService()
        setRunningInstance(service)
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.setPlaybackState(appContext, true)
        ShadowLooper.shadowMainLooper().idle()

        assertNull(
                "A pause for an already-running service must not send a service intent",
                Shadows.shadowOf(appContext as android.app.Application).nextStartedService,
        )
        assertNull("The running service must have released its wake lock", heldWakeLock())
    }

    @Test
    fun `the companion pause does not start a stopped service`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.setPlaybackState(appContext, true)

        assertFalse(BackgroundExecutionService.isRunning)
        assertNull(
                "A pause with no session has nothing to keep alive",
                Shadows.shadowOf(appContext as android.app.Application).nextStartedService,
        )
    }

    @Test
    fun `the companion resume after the grace period starts a fresh service`() {
        // The service stopped itself when the grace period elapsed, but the web layer still owns
        // the session, so a resume has to bring the service back rather than play with no wake lock.
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()

        BackgroundExecutionService.setPlaybackState(appContext, false)

        val started = Shadows.shadowOf(appContext as android.app.Application).nextStartedService
        assertNotNull("Resuming with no running service must start one", started)
        assertEquals(BackgroundExecutionService::class.java.name, started?.component?.className)
    }

    @Test
    fun `a pause during a pending start is forwarded with that start's generation`() {
        // Mirrors updateDueAt: a pause issued while start() is still in flight must reach the
        // service that is coming up, not be dropped, or it would come up holding a wake lock.
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        BackgroundExecutionService.start(appContext)
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        val startIntent = shadowApp.nextStartedService
        assertNotNull("Expected initial start intent", startIntent)
        val startGeneration = startIntent?.getLongExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 0L)

        BackgroundExecutionService.setPlaybackState(appContext, true)

        val pauseIntent = shadowApp.nextStartedService
        assertNotNull("Expected the pause to be forwarded while a start is pending", pauseIntent)
        assertEquals(BackgroundExecutionService.ACTION_SET_PLAYBACK_STATE, pauseIntent?.action)
        assertTrue(pauseIntent?.getBooleanExtra(BackgroundExecutionService.EXTRA_PAUSED, false) == true)
        assertEquals(
                startGeneration,
                pauseIntent?.getLongExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 0L),
        )
    }

    private fun setNowPlaying(
            title: String?,
            artist: String?,
            durationMs: Long?,
            startId: Int = 1,
    ) {
        val intent = Intent(BackgroundExecutionService.ACTION_SET_NOW_PLAYING)
        intent.putExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_TITLE, title)
        intent.putExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_ARTIST, artist)
        if (durationMs != null) {
            intent.putExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_DURATION_MS, durationMs)
        }
        service.onStartCommand(intent, 0, startId)
    }

    private fun setPlaybackPosition(positionMs: Long, playing: Boolean, seekable: Boolean, startId: Int = 1) {
        val intent = Intent(BackgroundExecutionService.ACTION_SET_PLAYBACK_POSITION)
        intent.putExtra(BackgroundExecutionService.EXTRA_POSITION_MS, positionMs)
        intent.putExtra(BackgroundExecutionService.EXTRA_POSITION_PLAYING, playing)
        intent.putExtra(BackgroundExecutionService.EXTRA_POSITION_SEEKABLE, seekable)
        service.onStartCommand(intent, 0, startId)
    }

    private fun publishedPlaybackState(session: MediaSession?): android.media.session.PlaybackState {
        val field = MediaSession::class.java.getDeclaredField("mPlaybackState")
        field.isAccessible = true
        return field.get(session) as android.media.session.PlaybackState
    }

    private fun currentNotification(flushCoalesceWindow: Boolean = true): android.app.Notification? {
        if (flushCoalesceWindow) flushNotificationCoalesceWindow()
        val manager = service.getSystemService(android.app.NotificationManager::class.java)
        return Shadows.shadowOf(manager).getNotification(notificationId())
                ?: Shadows.shadowOf(service).lastForegroundNotification
    }

    private fun transportCommandsOfNotificationActions(): List<String?> {
        val notification = currentNotification()
        assertNotNull("Expected an active foreground notification", notification)
        val actions = notification?.actions ?: emptyArray()
        return actions.map { action ->
            val shadow = Shadows.shadowOf(action.actionIntent)
            shadow.savedIntent?.getStringExtra(
                    BackgroundExecutionService.EXTRA_TRANSPORT_COMMAND
            )
        }
    }

    @Test
    fun `now-playing metadata reaches the media session`() {
        // HARD27-040: the session carried no metadata at all, so the lock-screen media control the
        // platform builds from it had no title, artist or duration to show.
        controller.create()
        startService()

        setNowPlaying("Nightshift", "Jeroen Tel", 195_000L)

        val metadata = RecordingMediaSessionShadow.lastMetadata
        assertNotNull("Expected the session to be given now-playing metadata", metadata)
        assertEquals("Nightshift", metadata?.getString(MediaMetadata.METADATA_KEY_TITLE))
        assertEquals("Jeroen Tel", metadata?.getString(MediaMetadata.METADATA_KEY_ARTIST))
        assertEquals(195_000L, metadata?.getLong(MediaMetadata.METADATA_KEY_DURATION))
    }

    @Test
    fun `now-playing title and artist reach the notification`() {
        controller.create()
        startService()

        setNowPlaying("Nightshift", "Jeroen Tel", 195_000L)

        val notification = currentNotification()
        assertEquals(
                "Nightshift",
                notification?.extras?.getCharSequence(android.app.Notification.EXTRA_TITLE)
                        ?.toString(),
        )
        assertEquals(
                "Jeroen Tel",
                notification?.extras?.getCharSequence(android.app.Notification.EXTRA_TEXT)
                        ?.toString(),
        )
    }

    @Test
    fun `a burst of track changes posts only the latest notification after the coalesce window`() {
        // Skipping quickly posted one notification per track; Android sheds updates above about
        // five per second, so the notification could end up naming an earlier tune.
        controller.create()
        startService()
        flushNotificationCoalesceWindow()
        setNowPlaying("Tune 0", "Artist", 100_000L)
        flushNotificationCoalesceWindow()

        for (index in 1..10) {
            setNowPlaying("Tune $index", "Artist", 100_000L)
        }

        assertEquals(
                "No update is posted inside the coalesce window",
                "Tune 0",
                currentNotification(flushCoalesceWindow = false)?.extras?.getCharSequence(android.app.Notification.EXTRA_TITLE)?.toString(),
        )
        flushNotificationCoalesceWindow()
        assertEquals(
                "Tune 10",
                currentNotification()?.extras?.getCharSequence(android.app.Notification.EXTRA_TITLE)?.toString(),
        )
        assertEquals(
                "The session metadata is not delayed",
                "Tune 10",
                RecordingMediaSessionShadow.lastMetadata?.getString(MediaMetadata.METADATA_KEY_TITLE),
        )
    }

    @Test
    fun `a tune without metadata still names the app on the lock screen`() {
        // A blank title must not produce an empty media control: the session falls back to the app
        // name, which is also what the notification has always shown.
        controller.create()
        startService()

        setNowPlaying("   ", null, 0L)

        assertEquals(
                service.getString(R.string.app_name),
                RecordingMediaSessionShadow.lastMetadata?.getString(MediaMetadata.METADATA_KEY_TITLE),
        )
    }

    @Test
    fun `the notification offers previous, pause, next and stop`() {
        // HARD27-040: the notification had no actions, so the only way to stop a playing session
        // was to unlock the phone and open the app.
        controller.create()
        startService()

        assertEquals(
                listOf(
                        BackgroundExecutionService.TRANSPORT_COMMAND_PREVIOUS,
                        BackgroundExecutionService.TRANSPORT_COMMAND_PLAY_PAUSE,
                        BackgroundExecutionService.TRANSPORT_COMMAND_NEXT,
                        BackgroundExecutionService.TRANSPORT_COMMAND_STOP,
                ),
                transportCommandsOfNotificationActions(),
        )
    }

    @Test
    fun `the compact notification shows previous, play, pause and next but not stop`() {
        controller.create()
        startService()

        val compact =
                currentNotification()?.extras?.getIntArray(android.app.Notification.EXTRA_COMPACT_ACTIONS)

        assertArrayEquals(intArrayOf(0, 1, 2), compact)
    }

    @Test
    fun `every notification action has its own request code`() {
        controller.create()
        startService()

        val requestCodes =
                currentNotification()!!.actions.map { Shadows.shadowOf(it.actionIntent).requestCode }

        assertEquals("Colliding request codes make two buttons one PendingIntent", requestCodes.size, requestCodes.toSet().size)
    }

    @Test
    fun `a paused notification offers play instead of pause`() {
        controller.create()
        startService()

        setPlaybackState(paused = true)

        assertEquals(
                listOf(
                        BackgroundExecutionService.TRANSPORT_COMMAND_PREVIOUS,
                        BackgroundExecutionService.TRANSPORT_COMMAND_PLAY,
                        BackgroundExecutionService.TRANSPORT_COMMAND_NEXT,
                        BackgroundExecutionService.TRANSPORT_COMMAND_STOP,
                ),
                transportCommandsOfNotificationActions(),
        )
    }

    @Test
    fun `the session advertises skip to next and relays it`() {
        controller.create()
        startService()

        val session = frameworkSession()
        val actions = playbackStateActionsOf(session)
        assertTrue(
                "The lock-screen control cannot offer Next unless the state advertises it",
                actions and android.media.session.PlaybackState.ACTION_SKIP_TO_NEXT != 0L,
        )

        service.mediaSessionCallback.onSkipToNext()

        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        val broadcasts = Shadows.shadowOf(appContext as android.app.Application).broadcastIntents
        val relayed =
                broadcasts.lastOrNull {
                    it.action == BackgroundExecutionService.ACTION_TRANSPORT_COMMAND
                }
        assertEquals(
                BackgroundExecutionService.TRANSPORT_COMMAND_NEXT,
                relayed?.getStringExtra(BackgroundExecutionService.EXTRA_TRANSPORT_COMMAND),
        )
    }

    @Test
    fun `now-playing during a pending start is forwarded with that start's generation`() {
        // The page names the tune in the commit that starts playback, so the update regularly
        // reaches the companion before the service is up.
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        BackgroundExecutionService.start(appContext)
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        val startIntent = shadowApp.nextStartedService
        val startGeneration = startIntent?.getLongExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 0L)

        BackgroundExecutionService.setNowPlaying(appContext, "Nightshift", "Jeroen Tel", 195_000L)

        val queued = shadowApp.nextStartedService
        assertNotNull("Expected the now-playing update to be forwarded while a start is pending", queued)
        assertEquals(BackgroundExecutionService.ACTION_SET_NOW_PLAYING, queued?.action)
        assertEquals(
                "Nightshift",
                queued?.getStringExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_TITLE),
        )
        assertEquals(
                startGeneration,
                queued?.getLongExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 0L),
        )
    }

    @Test
    fun `now-playing without a session is dropped rather than starting one`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        shadowApp.clearStartedServices()

        BackgroundExecutionService.setNowPlaying(appContext, "Nightshift", "Jeroen Tel", 195_000L)

        assertNull(
                "Metadata must never start a foreground service the web layer did not ask for",
                shadowApp.nextStartedService,
        )
    }

    @Test
    fun `a position report reaches the session and enables seeking`() {
        controller.create()
        startService()
        val session = frameworkSession()

        setPlaybackPosition(61_000L, playing = true, seekable = true)

        val state = publishedPlaybackState(session)
        assertEquals(61_000L, state.position)
        assertEquals(1.0f, state.playbackSpeed)
        assertEquals(
                android.media.session.PlaybackState.ACTION_SEEK_TO,
                state.actions and android.media.session.PlaybackState.ACTION_SEEK_TO,
        )
    }

    @Test
    fun `pausing freezes the position the web layer last reported`() {
        controller.create()
        startService()
        val session = frameworkSession()
        setPlaybackPosition(61_000L, playing = true, seekable = true)

        setPlaybackState(paused = true, startId = 2)

        val state = publishedPlaybackState(session)
        assertEquals(android.media.session.PlaybackState.STATE_PAUSED, state.state)
        assertEquals(0.0f, state.playbackSpeed)
        assertTrue("Frozen at or just after the reported position", state.position in 61_000L..62_000L)
    }

    @Test
    fun `a seek from the lock screen is broadcast with its position`() {
        controller.create()
        startService()
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        shadowApp.clearBroadcastIntents()

        service.mediaSessionCallback.onSeekTo(93_000L)

        val relayed = shadowApp.broadcastIntents.lastOrNull { it.action == BackgroundExecutionService.ACTION_SEEK_REQUEST }
        assertNotNull("Expected the seek to be relayed to the web layer", relayed)
        assertEquals(93_000L, relayed?.getLongExtra(BackgroundExecutionService.EXTRA_SEEK_POSITION_MS, -1L))
        assertEquals(appContext.packageName, relayed?.`package`)
    }

    @Test
    fun `a seek while the session is stale is not broadcast`() {
        controller.create()
        startService()
        setPlaybackState(paused = false, startId = 2)
        ShadowLooper.shadowMainLooper().idleFor(PlaybackLiveness.HEARTBEAT_TIMEOUT_MS * 2, TimeUnit.MILLISECONDS)
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        shadowApp.clearBroadcastIntents()

        service.mediaSessionCallback.onSeekTo(93_000L)

        assertTrue(shadowApp.broadcastIntents.none { it.action == BackgroundExecutionService.ACTION_SEEK_REQUEST })
    }

    @Test
    fun `an album reaches the session metadata`() {
        controller.create()
        startService()
        val intent = Intent(BackgroundExecutionService.ACTION_SET_NOW_PLAYING)
        intent.putExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_TITLE, "Nightshift")
        intent.putExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_ALBUM, "Tune 3 of 19")

        service.onStartCommand(intent, 0, 1)

        assertEquals(
                "Tune 3 of 19",
                RecordingMediaSessionShadow.lastMetadata?.getString(MediaMetadata.METADATA_KEY_ALBUM),
        )
    }

    @Test
    fun `a position during a pending start is forwarded with that start's generation`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        BackgroundExecutionService.start(appContext)
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        val startGeneration =
                shadowApp.nextStartedService?.getLongExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 0L)

        BackgroundExecutionService.setPlaybackPosition(appContext, 61_000L, playing = true, seekable = true)

        val queued = shadowApp.nextStartedService
        assertNotNull("Expected the position to be forwarded while a start is pending", queued)
        assertEquals(BackgroundExecutionService.ACTION_SET_PLAYBACK_POSITION, queued?.action)
        assertEquals(61_000L, queued?.getLongExtra(BackgroundExecutionService.EXTRA_POSITION_MS, -1L))
        assertTrue(queued?.getBooleanExtra(BackgroundExecutionService.EXTRA_POSITION_PLAYING, false) == true)
        assertTrue(queued?.getBooleanExtra(BackgroundExecutionService.EXTRA_POSITION_SEEKABLE, false) == true)
        assertEquals(
                startGeneration,
                queued?.getLongExtra(BackgroundExecutionService.EXTRA_COMMAND_GENERATION, 0L),
        )
    }

    @Test
    fun `an album during a pending start is forwarded`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        BackgroundExecutionService.start(appContext)
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        shadowApp.nextStartedService

        BackgroundExecutionService.setNowPlaying(appContext, "Nightshift", null, null, "Tune 3 of 19")

        assertEquals(
                "Tune 3 of 19",
                shadowApp.nextStartedService?.getStringExtra(BackgroundExecutionService.EXTRA_NOW_PLAYING_ALBUM),
        )
    }

    @Test
    fun `a position without a session is dropped rather than starting one`() {
        val appContext = ApplicationProvider.getApplicationContext<android.content.Context>()
        val shadowApp = Shadows.shadowOf(appContext as android.app.Application)
        shadowApp.clearStartedServices()

        BackgroundExecutionService.setPlaybackPosition(appContext, 61_000L, playing = true, seekable = true)

        assertNull(shadowApp.nextStartedService)
    }
}
