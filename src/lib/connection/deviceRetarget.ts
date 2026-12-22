/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import { hasActiveInputRelease, releaseActiveRemoteInput } from "@/lib/remoteInput/activeInputRelease";
import { drainKernalFallbackInjectionQueue } from "@/lib/remoteInput/kernalFallbackInjector";
import { clearToastsOnDeviceSwitch } from "@/lib/uiErrors";
import { setHealthCheckStateSnapshot } from "@/lib/diagnostics/healthCheckState";
import { resetMachineExecution } from "@/lib/deviceInteraction/machineExecutionStore";
import { isBackgroundExecutionActive, stopBackgroundExecution } from "@/lib/native/backgroundExecutionManager";
import { BackgroundExecution } from "@/lib/native/backgroundExecution";
import { getSavedDeviceById } from "@/lib/savedDevices/store";
import { getRegisteredQueryClient } from "@/lib/query/queryClientRegistry";
import { invalidateForSavedDeviceSwitch } from "@/lib/query/c64QueryInvalidation";
import { toast } from "@/hooks/use-toast";
import { avMirrorSession } from "@/lib/streams/avMirrorSession";
import type { identifiedDeviceStreams } from "@/lib/deviceCapabilities";
import { hasActivePlaybackToStop, stopActivePlaybackBeforeDeviceSwitch } from "@/lib/playback/activePlaybackSession";

/** What the A/V mirror was doing before a retarget, so the caller can follow it to the new device. */
export interface AvMirrorRetargetState {
  videoWasLive: boolean;
  audioWasLive: boolean;
}

/** A dead old device must never hold a retarget open, so the stop is raced against this bound. */
const AV_MIRROR_STOP_TIMEOUT_MS = 1500;

/**
 * What the mirror is doing right now. Synchronous like `hasActivePlaybackToStop`, so a switch path
 * can skip the stop — and the microtask it costs — when Live View is off.
 */
export function readAvMirrorRetargetState(): AvMirrorRetargetState {
  return { videoWasLive: avMirrorSession.videoLive, audioWasLive: avMirrorSession.audioLive };
}

/** True when `stopAvMirrorForDeviceRetarget` has work to do. */
export function hasLiveAvMirror(state: AvMirrorRetargetState): boolean {
  return state.videoWasLive || state.audioWasLive;
}

/** True when a retarget must stop the mirror: a live feed, or a failed one the device may still be sending. */
export function avMirrorNeedsStop(state: AvMirrorRetargetState): boolean {
  return hasLiveAvMirror(state) || avMirrorSession.anyFeedFailed;
}

/**
 * Stop the A/V mirror while `getC64API()` still targets the OLD device.
 *
 * Both Ultimates stream to the SAME multicast group, so the old one has to be told to stop before
 * the retarget; otherwise the receiver interleaves frames from both, and its expected source stays
 * bound to the old host so nothing the new device sends is accepted.
 */
export async function stopAvMirrorForDeviceRetarget(fromDeviceId: string | null): Promise<void> {
  await Promise.race([
    avMirrorSession.stopAll(),
    new Promise((resolve) => setTimeout(resolve, AV_MIRROR_STOP_TIMEOUT_MS)),
  ]).catch((error) => {
    addLog("warn", "Live View: failed to stop the A/V mirror before device retarget", {
      fromDeviceId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

/**
 * Follow the mirror to the newly-verified device. Fire-and-forget so a slow `streams:start` cannot
 * delay the retarget resolving; each start binds a fresh receiver on the new host.
 */
export function restartAvMirrorAfterDeviceRetarget(
  state: AvMirrorRetargetState,
  toDeviceId: string,
  deviceInfo?: Parameters<typeof identifiedDeviceStreams>[0],
): void {
  if (!hasLiveAvMirror(state)) return;
  if (!deviceInfo) {
    startAvMirrorStreams(state, toDeviceId);
    return;
  }
  // Loaded here rather than with the startup bundle, which the capability model pushed over its budget.
  void import("@/lib/deviceCapabilities/lazyDeviceStreams").then(({ identifiedDeviceStreams }) => {
    // An Ultimate II+L has no /v1/streams: following Live View to it answered both starts with 404 errors.
    if (identifiedDeviceStreams(deviceInfo)) {
      startAvMirrorStreams(state, toDeviceId);
      return;
    }
    addLog("info", "Live View: the device switched to does not stream, so Live View stays off", { toDeviceId });
  });
}

function startAvMirrorStreams(state: AvMirrorRetargetState, toDeviceId: string): void {
  if (state.videoWasLive) {
    void avMirrorSession.startVideo().catch((error) => {
      addLog("warn", "Live View: failed to restart video on the new device after retarget", {
        toDeviceId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  if (state.audioWasLive) {
    void avMirrorSession.startAudio().catch((error) => {
      addLog("warn", "Live View: failed to restart audio on the new device after retarget", {
        toDeviceId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
}

/**
 * Cross-device hygiene for any path that retargets the app from one device to
 * another. Extracted from `executeSavedDeviceSwitch` so a second switch path
 * cannot silently miss an accumulated fix (HARD19-012): the reachable-saved-device
 * fallback previously bypassed remote-input release, toast clearing, health-result
 * clearing, machine-execution reset, orphaned background-execution stop, and
 * device-scoped query invalidation.
 *
 * Ordering note: `executeSavedDeviceSwitch` deliberately keeps its own bespoke
 * sequencing because its steps are split around a fallible password resolve and
 * the API-retarget/verification boundary (HARD12-003, HARD16-009, HARD12-011), so
 * it does NOT route through this helper — its hygiene is the reference this helper
 * mirrors. The two steps that were previously duplicated and drifted apart, the
 * playback stop and the A/V mirror stop, now live in shared helpers both paths
 * call (HARD27-010). Any future addition here (e.g. the HARD19-017
 * injection-queue drain) must also be reflected in `executeSavedDeviceSwitch`.
 *
 * Safe to call pre-UI (during startup): every step tolerates uninitialized
 * singletons, and query invalidation is skipped when no client is registered yet.
 *
 * @param fromDeviceId the previously-selected device id (may be null on cold start)
 * @param toDeviceId   the device being retargeted to
 * @param options.sameDevice both entries are one machine at two addresses, so what runs on it stays
 * @returns what the A/V mirror was doing, for the caller to restart after verification
 */
export async function prepareForDeviceRetarget(
  fromDeviceId: string | null,
  toDeviceId: string,
  options: { sameDevice: boolean } = { sameDevice: false },
): Promise<AvMirrorRetargetState> {
  const { sameDevice } = options;
  if (sameDevice) {
    addLog("info", "Switching to another address of the same device; playback, input and pause state stay", {
      fromDeviceId,
      toDeviceId,
    });
  }
  // 1. Release any Remote Input held on the OLD device FIRST, while the runtime
  //    API still targets it. Internally time-bounded and caught, so a dead old
  //    device cannot stall the retarget.
  if (!sameDevice && hasActiveInputRelease()) {
    await releaseActiveRemoteInput();
  }

  // 1b. HARD19-017: cancel any queued/in-flight kernal-fallback keyboard-buffer
  //     injections so remaining PETSCII writes do not land on the new device.
  if (!sameDevice) drainKernalFallbackInjectionQueue();

  // 1c. HARD27-010: silence the tune and stop the mirror while the runtime API still targets the
  //     old device, exactly as the canonical switch does. Skip the await when nothing is playing.
  if (!sameDevice && hasActivePlaybackToStop()) {
    await stopActivePlaybackBeforeDeviceSwitch();
  }
  const mirrorState = readAvMirrorRetargetState();
  if (avMirrorNeedsStop(mirrorState)) {
    await stopAvMirrorForDeviceRetarget(fromDeviceId);
  }

  const fromDevice = fromDeviceId && fromDeviceId !== toDeviceId ? getSavedDeviceById(fromDeviceId) : null;

  if (fromDevice) {
    // 2. Stale error toasts attributed to the old device must not survive (ERROR_POLICY §6).
    clearToastsOnDeviceSwitch(fromDevice.host);
    // 3. BUG-036: the comprehensive health-check result is a single global slot
    //    with no target identity; clear it so the old device's verdict is not
    //    re-attributed to the new target.
    setHealthCheckStateSnapshot({ latestResult: null });
  }

  // 4. HARD12-020: clear the shared machine pause/resume state so device A's
  //    "paused" state does not render for device B.
  if (!sameDevice) resetMachineExecution();

  // 5. HARD18-011: stop any orphaned foreground background-execution service and
  //    clear the native auto-skip watchdog, so device A's watchdog cannot fire an
  //    auto-advance launch on device B.
  if (fromDevice && !sameDevice && isBackgroundExecutionActive()) {
    try {
      await stopBackgroundExecution({ source: "device-retarget", reason: "device-retarget" });
    } catch (error) {
      addLog("warn", "Failed to stop orphaned background execution during device retarget", {
        toDeviceId,
        error: error instanceof Error ? error.message : String(error ?? "Unknown stop failure"),
      });
    }
    try {
      await BackgroundExecution.setDueAtMs({ dueAtMs: null });
    } catch (error) {
      addLog("warn", "Failed to clear native auto-skip due-time during device retarget", {
        toDeviceId,
        error: error instanceof Error ? error.message : String(error ?? "Unknown due-time clear failure"),
      });
    }
    toast({
      title: "Playback controls detached",
      description: "Background playback was stopped because the device changed.",
    });
  }

  // 6. HARD16-009: invalidate every device-scoped query so the new device's cards
  //    do not render device A's cached payloads. Skipped when no client is
  //    registered yet (very early startup, before any device query exists).
  const queryClient = getRegisteredQueryClient();
  if (queryClient) {
    invalidateForSavedDeviceSwitch(queryClient);
  }

  return mirrorState;
}
