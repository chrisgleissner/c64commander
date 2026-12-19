/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useConnectionState } from "@/hooks/useConnectionState";
import {
  discoverConnection,
  getConnectionSnapshot,
  initializeConnectionManager,
  subscribeConnection,
} from "@/lib/connection/connectionManager";
import { startForStartupMode } from "@/lib/appMode/appModeTransitions";
import { isSidPlayerActive, useAppMode } from "@/lib/appMode/appModeStore";
import { buildBaseUrlFromDeviceHost, resolveDeviceHostFromStorage } from "@/lib/c64api";
import { APP_SETTINGS_KEYS, loadBackgroundRediscoveryIntervalMs } from "@/lib/config/appSettings";
import { getPassword as loadStoredPassword, hasStoredPasswordFlag } from "@/lib/secureStorage";
import { invalidateForConnectionStateTransition } from "@/lib/query/c64QueryInvalidation";
import {
  getBackgroundRediscoveryDelayMs,
  getNextBackgroundFailureCount,
  getOfflineDiscoverySweepGapMs,
} from "@/lib/query/c64PollingGovernance";
import { getDeviceDiscoveryState, subscribeDeviceDiscovery } from "@/lib/deviceDiscovery/discoveryManager";
import { installNetworkTransitions } from "@/lib/connection/networkTransitions";
import { installSimulatedDeviceContentCleanup } from "@/lib/connection/simulatedDeviceContent";
import { isNetworkKnownOffline, subscribeNetworkEdges } from "@/lib/connection/networkStatusWatch";
import { installNetworkTypeRecovery, subscribeNetworkTypeSettled } from "@/lib/connection/networkTypeRecovery";
import { useDemoModeSearch } from "@/hooks/useDemoModeSearch";
import { isWelcomeActive, subscribeWelcome } from "@/lib/welcome/welcomeSession";

const allowBackgroundRediscovery = () => {
  if (import.meta.env.VITE_ENABLE_TEST_PROBES !== "1") return true;
  if (typeof window === "undefined") return false;
  return (window as Window & { __c64uAllowBackgroundRediscovery?: boolean }).__c64uAllowBackgroundRediscovery === true;
};

const isAppVisibleForRediscovery = () =>
  typeof document === "undefined" || (!document.hidden && document.visibilityState !== "hidden");

const hasAutomaticDiscoveryResultsAwaitingSelection = () => {
  const discovery = getDeviceDiscoveryState();
  return (
    discovery.phase === "complete" &&
    discovery.candidates.length > 0 &&
    // HARD19-028: once the user dismisses the picker ("Not now" / Open Settings)
    // the results are acknowledged and no longer suspend automatic reconnection.
    // Without this, one dismissal permanently disabled every background probe,
    // failure-streak escalation, and resume sweep for the session.
    !discovery.acknowledged &&
    (discovery.trigger === "startup" || discovery.trigger === "resume")
  );
};

const mayRunNetworkTypeRecovery = () =>
  !isSidPlayerActive() &&
  allowBackgroundRediscovery() &&
  isAppVisibleForRediscovery() &&
  !isWelcomeActive() &&
  !hasAutomaticDiscoveryResultsAwaitingSelection();

const subscribeNetworkTypeRecoveryRetry = (retry: () => void) => {
  document.addEventListener("visibilitychange", retry);
  const unsubscribers = [subscribeConnection(retry), subscribeWelcome(retry), subscribeDeviceDiscovery(retry)];
  return () => {
    document.removeEventListener("visibilitychange", retry);
    unsubscribers.forEach((unsubscribe) => unsubscribe());
  };
};

const mayRunDemoModeSearch = () =>
  allowBackgroundRediscovery() && isAppVisibleForRediscovery() && !isNetworkKnownOffline() && !isWelcomeActive();

/**
 * HARD16-002: a foreground return after a long background counts as a resume —
 * unlike a quick blur/focus flip (tab switch, notification shade), it may have
 * outlived the selected device's power state or crossed a Wi-Fi network. Only
 * then do we run the full saved-device sweep + discovery via the "resume"
 * trigger; shorter hides keep re-arming the selected-device background probe.
 */
const RESUME_REDISCOVERY_MIN_HIDDEN_MS = 30_000;

// HARD18-007: the background probe only re-checks the stored host, which fails forever once the device changes IP.
// After this many failures it escalates to the "resume" saved-device sweep and LAN scan, then repeats that sweep
// with a growing gap (getOfflineDiscoverySweepGapMs) for as long as the device stays offline.
const BACKGROUND_ESCALATE_AFTER_FAILURES = 3;

type OfflineSweepStreak = { sweepsRun: number; nextSweepAtMs: number };
const NO_OFFLINE_SWEEPS: OfflineSweepStreak = { sweepsRun: 0, nextSweepAtMs: 0 };

export function ConnectionController() {
  const queryClient = useQueryClient();
  const { state } = useConnectionState();
  const backgroundTimerRef = useRef<number | null>(null);
  const backgroundScheduleTokenRef = useRef(0);
  const backgroundFailureCountRef = useRef(0);
  // Kept outside the scheduling effect: a sweep moves the state through DISCOVERING and back, which re-runs that
  // effect, and resetting this there restarted the streak, so a 516-host scan ran about once a minute.
  const offlineSweepsRef = useRef<OfflineSweepStreak>(NO_OFFLINE_SWEEPS);
  const lastScheduleVersionRef = useRef<number | null>(null);
  const lastSettingsRef = useRef<{
    baseUrl: string;
    password: string;
    deviceHost: string;
  } | null>(null);
  const appMode = useAppMode();
  const previousStateRef = useRef(state);
  const hiddenAtMsRef = useRef<number | null>(null);
  const [backgroundScheduleVersion, setBackgroundScheduleVersion] = useState(0);
  const wasAwaitingSelectionRef = useRef(hasAutomaticDiscoveryResultsAwaitingSelection());
  useDemoModeSearch(state, { enabled: appMode !== "sid-player", mayRun: mayRunDemoModeSearch });

  useEffect(() => {
    void initializeConnectionManager().then(() => {
      void startForStartupMode();
    });
  }, []);

  useEffect(() => installNetworkTransitions(), []);
  useEffect(
    () =>
      installNetworkTypeRecovery({
        mayRun: mayRunNetworkTypeRecovery,
        subscribeRetry: subscribeNetworkTypeRecoveryRetry,
      }),
    [],
  );
  // Loaded after startup: it is only needed once a tune plays on the C64, and it kept the startup bundle over budget.
  useEffect(() => {
    let uninstall: (() => void) | null = null;
    let unmounted = false;
    void import("@/lib/playback/remoteTuneHandover").then(({ installRemoteTuneHandover }) => {
      if (!unmounted) uninstall = installRemoteTuneHandover();
    });
    return () => {
      unmounted = true;
      uninstall?.();
    };
  }, []);
  useEffect(() => installSimulatedDeviceContentCleanup(), []);

  // A returning network starts a fresh schedule: failures counted while away say nothing about now.
  useEffect(
    () =>
      subscribeNetworkEdges((edge) => {
        if (edge !== "online") return;
        offlineSweepsRef.current = NO_OFFLINE_SWEEPS;
        setBackgroundScheduleVersion((current) => current + 1);
      }),
    [],
  );
  useEffect(
    () =>
      subscribeNetworkTypeSettled(({ atHomeNetwork }) => {
        if (!atHomeNetwork) return;
        offlineSweepsRef.current = NO_OFFLINE_SWEEPS;
        setBackgroundScheduleVersion((current) => current + 1);
      }),
    [],
  );

  // HARD19-028: the background-scheduling effect below early-returns while
  // discovery results are awaiting selection, and only re-runs on
  // [backgroundScheduleVersion, state]. Dismissing the picker acknowledges the
  // results (flipping the gate) but changes neither dependency, so the probe
  // would never resume. Subscribe to the discovery store and, when the gate
  // transitions from blocking to open, bump the schedule version so the effect
  // re-evaluates and re-arms the background probe. Value-equality bail: only
  // bump on the true -> false edge, never on unrelated store emits.
  useEffect(() => {
    const unsubscribe = subscribeDeviceDiscovery(() => {
      const nowAwaiting = hasAutomaticDiscoveryResultsAwaitingSelection();
      const wasAwaiting = wasAwaitingSelectionRef.current;
      wasAwaitingSelectionRef.current = nowAwaiting;
      if (wasAwaiting && !nowAwaiting) {
        setBackgroundScheduleVersion((current) => current + 1);
      }
    });
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    invalidateForConnectionStateTransition(queryClient, previousStateRef.current, state);
    previousStateRef.current = state;
  }, [queryClient, state]);

  useEffect(() => {
    const scheduleToken = backgroundScheduleTokenRef.current + 1;
    backgroundScheduleTokenRef.current = scheduleToken;

    const clearTimer = () => {
      if (backgroundTimerRef.current) {
        window.clearTimeout(backgroundTimerRef.current);
        backgroundTimerRef.current = null;
      }
    };

    if (state === "REAL_CONNECTED") {
      offlineSweepsRef.current = NO_OFFLINE_SWEEPS;
      backgroundFailureCountRef.current = 0;
    }
    if ((state !== "DEMO_ACTIVE" && state !== "OFFLINE_NO_DEMO") || appMode === "sid-player") {
      clearTimer();
      return;
    }

    if (!allowBackgroundRediscovery()) {
      clearTimer();
      return;
    }

    if (!isAppVisibleForRediscovery()) {
      clearTimer();
      return;
    }

    if (hasAutomaticDiscoveryResultsAwaitingSelection()) {
      clearTimer();
      return;
    }

    const intervalMs = loadBackgroundRediscoveryIntervalMs();
    const scheduleNextProbe = (failureCount: number) => {
      if (!isAppVisibleForRediscovery()) {
        clearTimer();
        return;
      }
      const delayMs = getBackgroundRediscoveryDelayMs(intervalMs, failureCount);
      clearTimer();
      backgroundTimerRef.current = window.setTimeout(() => {
        if (backgroundScheduleTokenRef.current !== scheduleToken) {
          clearTimer();
          return;
        }
        if (!allowBackgroundRediscovery()) {
          clearTimer();
          return;
        }
        if (!isAppVisibleForRediscovery()) {
          clearTimer();
          return;
        }
        if (hasAutomaticDiscoveryResultsAwaitingSelection()) {
          clearTimer();
          return;
        }
        void discoverConnection("background").finally(() => {
          const snapshot = getConnectionSnapshot();
          const nextFailureCount = getNextBackgroundFailureCount(backgroundFailureCountRef.current, {
            lastProbeSucceededAtMs: snapshot.lastProbeSucceededAtMs,
            lastProbeFailedAtMs: snapshot.lastProbeFailedAtMs,
          });
          backgroundFailureCountRef.current = nextFailureCount;
          if (nextFailureCount === 0) offlineSweepsRef.current = NO_OFFLINE_SWEEPS;
          if (backgroundScheduleTokenRef.current !== scheduleToken) {
            clearTimer();
            return;
          }
          if (snapshot.state === "DEMO_ACTIVE" || snapshot.state === "OFFLINE_NO_DEMO") {
            const now = Date.now();
            const sweeps = offlineSweepsRef.current;
            if (
              snapshot.state === "OFFLINE_NO_DEMO" &&
              !isNetworkKnownOffline() &&
              nextFailureCount >= BACKGROUND_ESCALATE_AFTER_FAILURES &&
              now >= sweeps.nextSweepAtMs &&
              allowBackgroundRediscovery() &&
              !hasAutomaticDiscoveryResultsAwaitingSelection()
            ) {
              const sweepsRun = sweeps.sweepsRun + 1;
              offlineSweepsRef.current = { sweepsRun, nextSweepAtMs: now + getOfflineDiscoverySweepGapMs(sweepsRun) };
              void discoverConnection("resume");
            }
            scheduleNextProbe(nextFailureCount);
          }
        });
      }, delayMs);
    };

    // Only a new schedule (network back, app shown, picker dismissed) restarts the probe backoff; a state change
    // caused by our own sweep does not.
    if (lastScheduleVersionRef.current !== backgroundScheduleVersion) backgroundFailureCountRef.current = 0;
    lastScheduleVersionRef.current = backgroundScheduleVersion;
    clearTimer();
    scheduleNextProbe(backgroundFailureCountRef.current);

    return clearTimer;
  }, [appMode, backgroundScheduleVersion, state]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!isAppVisibleForRediscovery()) {
        hiddenAtMsRef.current = Date.now();
        backgroundScheduleTokenRef.current += 1;
        if (backgroundTimerRef.current) {
          window.clearTimeout(backgroundTimerRef.current);
          backgroundTimerRef.current = null;
        }
        return;
      }

      const hiddenAtMs = hiddenAtMsRef.current;
      hiddenAtMsRef.current = null;
      const hiddenDurationMs = hiddenAtMs === null ? 0 : Date.now() - hiddenAtMs;

      // HARD16-002: a long-hidden return to an offline app runs the full resume
      // recovery (saved-device sweep + discovery) instead of only re-arming the
      // selected-device background probe — which can never escalate to the
      // sweep and would leave the app offline forever while another saved
      // device is reachable. Guarded by the same "results awaiting selection"
      // check the background path uses, so it never churns a pending pick.
      if (
        hiddenDurationMs >= RESUME_REDISCOVERY_MIN_HIDDEN_MS &&
        state === "OFFLINE_NO_DEMO" &&
        !isNetworkKnownOffline() &&
        allowBackgroundRediscovery() &&
        !hasAutomaticDiscoveryResultsAwaitingSelection()
      ) {
        void discoverConnection("resume");
        return;
      }

      if ((state === "DEMO_ACTIVE" || state === "OFFLINE_NO_DEMO") && allowBackgroundRediscovery()) {
        setBackgroundScheduleVersion((current) => current + 1);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [state]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        { baseUrl?: string; password?: string; deviceHost?: string; mode?: string } | undefined;
      if (!detail) return;
      // Only a persisted change is a settings edit. A runtime re-route is the app moving its own
      // API target — entering Demo Mode does exactly that — and rediscovering on it probed the
      // still-stored real host, cleared the user's Demo Mode pin and connected straight back to
      // the device they had just chosen to step away from.
      if (detail.mode === "runtime") return;
      const next = {
        baseUrl: typeof detail.baseUrl === "string" ? detail.baseUrl : "",
        password: typeof detail.password === "string" ? detail.password : "",
        deviceHost: typeof detail.deviceHost === "string" ? detail.deviceHost : "",
      };
      const prev = lastSettingsRef.current;
      lastSettingsRef.current = next;
      if (!prev) return;
      const baseUrlChanged = prev.baseUrl !== next.baseUrl;
      const passwordChanged = prev.password !== next.password;
      const hostChanged = prev.deviceHost !== next.deviceHost;
      if (!baseUrlChanged && !passwordChanged && !hostChanged) return;
      void discoverConnection("settings");
    };

    // Prime the comparison with current persisted settings.
    const storedDeviceHost = resolveDeviceHostFromStorage();
    lastSettingsRef.current = {
      baseUrl: buildBaseUrlFromDeviceHost(storedDeviceHost),
      password: "",
      deviceHost: storedDeviceHost,
    };
    if (hasStoredPasswordFlag()) {
      void loadStoredPassword().then((value) => {
        if (!lastSettingsRef.current) return;
        lastSettingsRef.current = {
          ...lastSettingsRef.current,
          password: value || "",
        };
      });
    }

    window.addEventListener("c64u-connection-change", handler);
    return () => window.removeEventListener("c64u-connection-change", handler);
  }, []);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail as { key?: string } | undefined;
      if (detail?.key === APP_SETTINGS_KEYS.DEMO_MODE_ENABLED_KEY) {
        void discoverConnection("settings");
        return;
      }
      if (detail?.key !== APP_SETTINGS_KEYS.BACKGROUND_REDISCOVERY_INTERVAL_MS_KEY) return;
      setBackgroundScheduleVersion((previous) => previous + 1);
    };

    window.addEventListener("c64u-app-settings-updated", handler);
    return () => window.removeEventListener("c64u-app-settings-updated", handler);
  }, []);

  return null;
}
