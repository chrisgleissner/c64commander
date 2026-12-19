/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback } from "react";
import { useCurrentPathReader } from "@/hooks/useStableNavigate";
import { useQueryClient } from "@tanstack/react-query";
import { boundedStep } from "@/lib/connection/boundedStep";
import { claimConnection, type ConnectionClaim } from "@/lib/connection/connectionClaim";
import { applyC64APIRuntimeConfig, buildBaseUrlFromDeviceHost, type DeviceInfo } from "@/lib/c64api";
import { buildDeviceHostWithHttpPort } from "@/lib/c64api/hostConfig";
import {
  getConnectionSnapshot,
  setSavedDeviceSwitchProbeWindow,
  verifyCurrentConnectionTarget,
} from "@/lib/connection/connectionManager";
import { resetInteractionState } from "@/lib/deviceInteraction/deviceInteractionManager";
import { resetMachineExecution } from "@/lib/deviceInteraction/machineExecutionStore";
import { setStoredFtpPort } from "@/lib/ftp/ftpConfig";
import { addLog } from "@/lib/logging";
import { getSavedDeviceSwitchPrefixes, invalidateForSavedDeviceSwitch } from "@/lib/query/c64QueryInvalidation";
import { getPasswordForDevice } from "@/lib/secureStorage";
import { setTraceDeviceAttributionContext } from "@/lib/tracing/traceContext";
import {
  beginSavedDeviceSwitchAttempt,
  completeSavedDeviceSwitchAttempt,
  markSavedDeviceSwitchSelectionApplied,
  markSavedDeviceSwitchVerificationStarted,
} from "@/lib/savedDevices/savedDeviceSwitchMetrics";
import {
  buildSavedDeviceDiagnosticsAttribution,
  completeSavedDeviceVerification,
  failSavedDeviceVerification,
  getSavedDeviceById,
  getSavedDevicesSnapshot,
  selectSavedDevice,
  startSavedDeviceVerification,
} from "@/lib/savedDevices/store";
import { setStoredTelnetPort } from "@/lib/telnet/telnetConfig";
import { clearToastsOnDeviceSwitch } from "@/lib/uiErrors";
import { setHealthCheckStateSnapshot } from "@/lib/diagnostics/healthCheckState";
import { hasActiveInputRelease, releaseActiveRemoteInput } from "@/lib/remoteInput/activeInputRelease";
import { drainKernalFallbackInjectionQueue } from "@/lib/remoteInput/kernalFallbackInjector";
import { isBackgroundExecutionActive, stopBackgroundExecution } from "@/lib/native/backgroundExecutionManager";
import { BackgroundExecution } from "@/lib/native/backgroundExecution";
import {
  avMirrorNeedsStop,
  readAvMirrorRetargetState,
  restartAvMirrorAfterDeviceRetarget,
  stopAvMirrorForDeviceRetarget,
} from "@/lib/connection/deviceRetarget";
import { toast } from "@/hooks/use-toast";
import { hasActivePlaybackToStop, stopActivePlaybackBeforeDeviceSwitch } from "@/lib/playback/activePlaybackSession";
import { areSavedEntriesSameDevice } from "@/lib/savedDevices/sameDevice";
import {
  SAVED_DEVICE_SWITCH_CANCELED,
  SAVED_DEVICE_SWITCH_SUPERSEDED,
} from "@/lib/savedDevices/savedDeviceSwitchOutcome";

let activeSavedDeviceSwitch: {
  deviceId: string;
  isCurrent: (() => boolean) | undefined;
  password: string | undefined;
  promise: Promise<unknown>;
} | null = null;
// The switch waiting behind the active one. A newer request retargets it rather than queueing
// behind it, so rapid picks never run every intermediate switch in turn. Callers waiting for the
// retargeted-away device are resolved as superseded, never with another device's result.
type SavedDeviceSwitchOptions = { isCurrent?: () => boolean; password?: string; claim?: ConnectionClaim };
type QueuedSavedDeviceSwitch = {
  deviceId: string;
  isCurrent: (() => boolean) | undefined;
  claim: ConnectionClaim;
  password: string | undefined;
  supersedeWaiters: Array<() => void>;
};
let queuedSavedDeviceSwitchTarget: QueuedSavedDeviceSwitch | null = null;

const awaitQueuedSavedDeviceSwitch = (target: QueuedSavedDeviceSwitch, queuedPromise: Promise<unknown>) =>
  new Promise<unknown>((resolve, reject) => {
    target.supersedeWaiters.push(() => resolve(SAVED_DEVICE_SWITCH_SUPERSEDED));
    queuedPromise.then(resolve, reject);
  });

export function useSavedDeviceSwitching() {
  const queryClient = useQueryClient();
  const currentPath = useCurrentPathReader();

  const executeSavedDeviceSwitch = useCallback(
    async (
      deviceId: string,
      callerIsCurrent: (() => boolean) | undefined,
      claim: ConnectionClaim,
      givenPassword?: string,
    ) => {
      const ownerIsCurrent = () => claim.isCurrent() && (callerIsCurrent?.() ?? true);
      if (!ownerIsCurrent()) return SAVED_DEVICE_SWITCH_CANCELED;
      const fromDeviceId = getSavedDevicesSnapshot().selectedDeviceId;
      const device = getSavedDeviceById(deviceId);
      if (!device) {
        throw new Error(`Unknown saved device: ${deviceId}`);
      }
      const isCurrent = () => ownerIsCurrent() && getSavedDeviceById(deviceId) !== null;
      // One machine saved under two addresses: what runs on it is still the app's to control.
      const sameDevice = areSavedEntriesSameDevice(fromDeviceId, deviceId);
      if (sameDevice) {
        addLog("info", "Switching to another address of the same device; playback, input and pause state stay", {
          fromDeviceId,
          toDeviceId: deviceId,
        });
      }

      // HARD13-001 residual (E1): release any Remote Input held on the OLD
      // device FIRST, while `getC64API()` still targets it - otherwise the
      // eventual release-all fires against the NEW device and the old one
      // keeps the input pressed. Internally caught and time-bounded (see
      // activeInputRelease.ts), so a dead old device cannot stall the switch;
      // this is the one deliberately fail-safe step allowed ahead of the
      // HARD12-003 password resolve below. Skip the await entirely when no
      // session is mounted - nothing to release, no reason to suspend.
      if (!sameDevice && hasActiveInputRelease()) {
        await releaseActiveRemoteInput();
        if (!isCurrent()) return SAVED_DEVICE_SWITCH_CANCELED;
      }

      // HARD19-017: cancel any queued/in-flight kernal-fallback keyboard-buffer
      // injections so remaining PETSCII writes cannot land on the new device.
      // (prepareForDeviceRetarget does this for the fallback switch path; the
      // canonical switch keeps its own bespoke ordering, so it drains here too.)
      if (!sameDevice) drainKernalFallbackInjectionQueue();

      // HARD12-003: resolve the password (the only fallible step before the API
      // retarget) BEFORE any selection/port/verification mutation. A native
      // SecureStorage rejection here aborts the switch with nothing half-applied
      // — the saved-device store, ports, and runtime API config all still target
      // the previous device, so the UI and the control plane cannot diverge into
      // the "selected=new / API=old" state.
      const password =
        givenPassword ??
        (device.hasPassword ? await boundedStep("Reading the saved password", getPasswordForDevice(deviceId)) : null);
      if (!isCurrent()) return SAVED_DEVICE_SWITCH_CANCELED;

      // Stop the tune itself while getC64API() still targets the OLD device, so
      // the stop lands on the machine that is actually playing. Without this,
      // switching Ultimates mid-tune left the old one playing with the app no
      // longer pointing at it — and once the new device started its own tune the
      // user heard both at once, with no way to silence the first from the app.
      // Bounded internally so a dead old device cannot stall the switch.
      // Skip the await entirely when nothing is playing — the switch path
      // deliberately does not suspend on work it does not have to do (see
      // hasActiveInputRelease above, same reasoning).
      if (!sameDevice && hasActivePlaybackToStop()) {
        await stopActivePlaybackBeforeDeviceSwitch();
        if (!isCurrent()) return SAVED_DEVICE_SWITCH_CANCELED;
      }

      // Live View clean-transition: stop here while getC64API() still targets the old device, then
      // re-start on the new device after it verifies. Shared with the reachable-saved-device
      // fallback (HARD27-010) so the two switch paths cannot drift apart again.
      const mirrorState = readAvMirrorRetargetState();
      let mirrorStopped = false;
      const giveUpBeforeSelection = () => {
        if (mirrorStopped) {
          restartAvMirrorAfterDeviceRetarget(
            mirrorState,
            fromDeviceId ?? "",
            getConnectionSnapshot().deviceInfo ?? undefined,
          );
        }
        return SAVED_DEVICE_SWITCH_CANCELED;
      };
      if (avMirrorNeedsStop(mirrorState)) {
        await stopAvMirrorForDeviceRetarget(fromDeviceId);
        mirrorStopped = true;
        if (!isCurrent()) return giveUpBeforeSelection();
      }

      const fromDevice = fromDeviceId && fromDeviceId !== deviceId ? getSavedDeviceById(fromDeviceId) : null;
      // HARD18-011: a saved-device switch while Play is unmounted (idle
      // placeholder) left no code path allowed to stop the foreground
      // background-execution service or clear the native auto-advance
      // watchdog — orphaning the wake lock until process death. This is
      // the one choke point that always runs regardless of which page is
      // mounted, mirroring resetMachineExecution. Fixed here in the
      // switch flow, not by relaxing PlayFilesPage's
      // hasObservedActivePlaybackRef guard (BUG-040/025 stay intact).
      if (fromDevice && !sameDevice && isBackgroundExecutionActive()) {
        try {
          await stopBackgroundExecution({ source: "saved-device-switch", reason: "saved-device-switch" });
        } catch (error) {
          addLog("warn", "Failed to stop orphaned background execution during saved-device switch", {
            deviceId,
            error: error instanceof Error ? error.message : String(error ?? "Unknown stop failure"),
          });
        }
        try {
          await BackgroundExecution.setDueAtMs({ dueAtMs: null });
        } catch (error) {
          addLog("warn", "Failed to clear native auto-skip due-time during saved-device switch", {
            deviceId,
            error: error instanceof Error ? error.message : String(error ?? "Unknown due-time clear failure"),
          });
        }
        toast({
          title: "Playback controls detached",
          description: "Background playback was stopped because the device changed.",
        });
      }
      if (!isCurrent()) return giveUpBeforeSelection();

      // Stale error toasts attributed to the device being switched away from
      // must not survive the switch (ERROR_POLICY §6).
      if (fromDevice) {
        clearToastsOnDeviceSwitch(fromDevice.host);
        // BUG-036 — The comprehensive health-check result (latestResult) is a single
        // global slot with no target identity, and useHealthState applies its
        // overallHealth to whatever device is currently selected. Without clearing it
        // here, switching from a Healthy device to a different (e.g. unreachable) one
        // re-attributes the old device's "Healthy/green" to the new target until a
        // fresh comprehensive check runs. Invalidate it on a real device change so the
        // badge/health-card fall back to host-scoped trace-derived health.
        setHealthCheckStateSnapshot({ latestResult: null });
      }

      const attemptId = beginSavedDeviceSwitchAttempt({
        fromDeviceId,
        toDeviceId: deviceId,
        routePath: currentPath(),
      });

      const settleUnfinishedSwitch = (
        verification: { ok: boolean; deviceInfo?: DeviceInfo | null; superseded?: boolean },
        reason: string,
        outcome: typeof SAVED_DEVICE_SWITCH_CANCELED | typeof SAVED_DEVICE_SWITCH_SUPERSEDED,
      ) => {
        if (verification.ok && verification.deviceInfo)
          completeSavedDeviceVerification(deviceId, verification.deviceInfo);
        else failSavedDeviceVerification(deviceId);
        invalidateForSavedDeviceSwitch(queryClient);
        completeSavedDeviceSwitchAttempt(attemptId, { outcome: "error", errorMessage: reason });
        if (outcome === SAVED_DEVICE_SWITCH_CANCELED && verification.ok && !verification.superseded) {
          restartAvMirrorAfterDeviceRetarget(mirrorState, deviceId, verification.deviceInfo ?? undefined);
        }
        return outcome;
      };

      setTraceDeviceAttributionContext(buildSavedDeviceDiagnosticsAttribution(device, null));
      const nextDeviceHost = buildDeviceHostWithHttpPort(device.host, device.httpPort);
      // HARD12-011: open the switch window around selectSavedDevice →
      // applyC64APIRuntimeConfig so a late /v1/info from the previous device
      // cannot restamp the newly selected device's identity while the runtime
      // API config still targets the old host.
      setSavedDeviceSwitchProbeWindow(true);
      try {
        selectSavedDevice(deviceId);
        markSavedDeviceSwitchSelectionApplied(attemptId);
        setStoredFtpPort(device.ftpPort);
        setStoredTelnetPort(device.telnetPort);
        startSavedDeviceVerification(deviceId);
        resetInteractionState("saved-device-switch");
        // HARD12-020: the shared machine pause/resume state (written by both
        // Play and Home) must not carry device A's pause state onto device B
        // — Home may be the only mounted page during a switch, so this is the
        // single choke point that always runs regardless of which page is up.
        if (!sameDevice) resetMachineExecution();

        const savedDeviceSwitchPrefixes = new Set<string>(getSavedDeviceSwitchPrefixes(currentPath()));
        void queryClient
          .cancelQueries({
            predicate: (query) => savedDeviceSwitchPrefixes.has(String(query.queryKey[0] ?? "")),
          })
          .catch((error) => {
            addLog("warn", "Failed to cancel old-device C64 queries during saved-device switch", {
              deviceId,
              error: error instanceof Error ? error.message : String(error ?? "Unknown query cancellation failure"),
            });
          });

        applyC64APIRuntimeConfig(buildBaseUrlFromDeviceHost(nextDeviceHost), password ?? undefined, nextDeviceHost, {
          reason: "saved-device-switch",
        });
      } catch (error) {
        // An attempt left open pauses background health checks until the next switch begins.
        const errorMessage = error instanceof Error ? error.message : String(error ?? "Unknown switch failure");
        addLog("warn", "Saved-device switch failed before verification", { deviceId, error: errorMessage });
        completeSavedDeviceSwitchAttempt(attemptId, { outcome: "error", errorMessage });
        throw error;
      } finally {
        setSavedDeviceSwitchProbeWindow(false);
      }

      markSavedDeviceSwitchVerificationStarted(attemptId);

      try {
        const verification = await verifyCurrentConnectionTarget({
          deviceHost: nextDeviceHost,
          password,
        });
        if (!isCurrent()) {
          return settleUnfinishedSwitch(
            verification,
            "The connection attempt was given up before its verification finished",
            SAVED_DEVICE_SWITCH_CANCELED,
          );
        }
        if (verification.superseded) {
          return settleUnfinishedSwitch(
            verification,
            "Another connection took over before the verification finished",
            SAVED_DEVICE_SWITCH_SUPERSEDED,
          );
        }
        if (verification.ok && verification.deviceInfo) {
          completeSavedDeviceVerification(deviceId, verification.deviceInfo);
          invalidateForSavedDeviceSwitch(queryClient);
          restartAvMirrorAfterDeviceRetarget(mirrorState, deviceId, verification.deviceInfo);
          completeSavedDeviceSwitchAttempt(attemptId, {
            outcome: "success",
            verification,
          });
        } else {
          failSavedDeviceVerification(deviceId);
          invalidateForSavedDeviceSwitch(queryClient);
          completeSavedDeviceSwitchAttempt(attemptId, {
            outcome: "offline",
            verification,
          });
        }
        return verification;
      } catch (error) {
        if (!isCurrent()) {
          addLog("warn", "Verification of a given-up connection attempt failed", {
            deviceId,
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined,
          });
          return settleUnfinishedSwitch(
            { ok: false },
            "The connection attempt was given up and its verification failed",
            SAVED_DEVICE_SWITCH_CANCELED,
          );
        }
        invalidateForSavedDeviceSwitch(queryClient);
        completeSavedDeviceSwitchAttempt(attemptId, {
          outcome: "error",
          errorMessage: error instanceof Error ? error.message : String(error ?? "Unknown switch failure"),
        });
        throw error;
      }
    },
    [currentPath, queryClient],
  );

  return useCallback(
    async (deviceId: string, options: SavedDeviceSwitchOptions = {}) => {
      const { isCurrent, password } = options;
      const claimOnRequest = () => options.claim ?? claimConnection();
      if (activeSavedDeviceSwitch) {
        const queued = queuedSavedDeviceSwitchTarget;
        const sameOwner = activeSavedDeviceSwitch.isCurrent === isCurrent;
        if (activeSavedDeviceSwitch.deviceId === deviceId && sameOwner) {
          return queued?.deviceId === deviceId
            ? awaitQueuedSavedDeviceSwitch(queued, activeSavedDeviceSwitch.promise)
            : activeSavedDeviceSwitch.promise;
        }

        addLog("info", "Saved-device switch request coalesced while another switch is in flight", {
          activeDeviceId: activeSavedDeviceSwitch.deviceId,
          requestedDeviceId: deviceId,
        });
        const claim = claimOnRequest();
        if (queued) {
          const supersededWaiters = queued.supersedeWaiters.splice(0);
          queued.deviceId = deviceId;
          queued.isCurrent = isCurrent;
          queued.claim = claim;
          queued.password = password;
          supersededWaiters.forEach((resolveSuperseded) => resolveSuperseded());
          activeSavedDeviceSwitch = { deviceId, isCurrent, password, promise: activeSavedDeviceSwitch.promise };
          return awaitQueuedSavedDeviceSwitch(queued, activeSavedDeviceSwitch.promise);
        }
        const target: QueuedSavedDeviceSwitch = { deviceId, isCurrent, claim, password, supersedeWaiters: [] };
        queuedSavedDeviceSwitchTarget = target;
        const runQueued = () => {
          if (queuedSavedDeviceSwitchTarget === target) queuedSavedDeviceSwitchTarget = null;
          if (!getSavedDeviceById(target.deviceId)) return SAVED_DEVICE_SWITCH_CANCELED;
          return executeSavedDeviceSwitch(target.deviceId, target.isCurrent, target.claim, target.password);
        };
        const queuedPromise = activeSavedDeviceSwitch.promise.then(runQueued, runQueued);
        activeSavedDeviceSwitch = { deviceId, isCurrent, password, promise: queuedPromise };
        const releaseActiveSlot = () => {
          if (activeSavedDeviceSwitch?.promise === queuedPromise) {
            activeSavedDeviceSwitch = null;
          }
        };
        queuedPromise.then(releaseActiveSlot, releaseActiveSlot);
        return awaitQueuedSavedDeviceSwitch(target, queuedPromise);
      }
      const switchPromise = executeSavedDeviceSwitch(deviceId, isCurrent, claimOnRequest(), password);
      activeSavedDeviceSwitch = { deviceId, isCurrent, password, promise: switchPromise };
      return await switchPromise.finally(() => {
        if (activeSavedDeviceSwitch?.promise === switchPromise) {
          activeSavedDeviceSwitch = null;
        }
      });
    },
    [executeSavedDeviceSwitch],
  );
}
