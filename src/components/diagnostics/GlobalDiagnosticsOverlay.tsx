/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/hooks/use-toast";
import { useActionTrace } from "@/hooks/useActionTrace";
import { useConnectionState } from "@/hooks/useConnectionState";
import { useHealthState } from "@/hooks/useHealthState";
import { setHealthCheckStateSnapshot, useHealthCheckState } from "@/lib/diagnostics/healthCheckState";
import { reportUserError } from "@/lib/uiErrors";
import { addErrorLog, addLog, clearLogs, getErrorLogs, getLogs } from "@/lib/logging";
import { collectHvscPerfTimings } from "@/lib/hvsc/hvscPerformance";
import { clearTraceEvents, getTraceEvents } from "@/lib/tracing/traceSession";
import { buildActionSummaries } from "@/lib/diagnostics/actionSummaries";
import { shareAllDiagnosticsZip, shareDiagnosticsZip } from "@/lib/diagnostics/diagnosticsExport";
import { resetDiagnosticsActivity } from "@/lib/diagnostics/diagnosticsActivity";
import {
  clearDiagnosticsOpenRequest,
  consumeDiagnosticsOpenRequest,
  type DiagnosticsEntryPreset,
  type DiagnosticsPanelKey,
} from "@/lib/diagnostics/diagnosticsOverlay";
import { setDiagnosticsOverlayActive, withDiagnosticsTraceOverride } from "@/lib/diagnostics/diagnosticsOverlayState";
import { discoverConnection } from "@/lib/connection/connectionManager";
import { saveAnsweredHost } from "@/lib/connection/checkedHostSave";
import { useSwitchAfterHostSave } from "@/hooks/useCheckedHostSave";
import { getConfiguredHost } from "@/lib/connection/hostEdit";
import { runHealthCheck } from "@/lib/diagnostics/healthCheckEngine";
import { runDiagnosticsReconciler, runPlaybackReconciler, runRepair } from "@/lib/diagnostics/diagnosticsReconciler";
import { clearLatencySamples, getAllLatencySamples } from "@/lib/diagnostics/latencyTracker";
import { clearHealthHistory, getHealthHistory } from "@/lib/diagnostics/healthHistory";
import { recordRecentTarget } from "@/lib/diagnostics/recentTargets";
import type { ConnectionActionsCallbacks } from "@/components/diagnostics/ConnectionActionsRegion";
import type { DeviceDetailInfo } from "@/components/diagnostics/DeviceDetailView";
import { buildBaseUrlFromDeviceHost, C64API } from "@/lib/c64api";
import {
  buildDeviceHostWithHttpPort,
  getDeviceHostHttpPort,
  splitNormalizedDeviceHost,
  stripPortFromDeviceHost,
} from "@/lib/c64api/hostConfig";
import { getActiveAutoResolutionContext, loadDeviceSafetyConfig } from "@/lib/config/deviceSafetySettings";
import { createActionContext, runWithActionTrace } from "@/lib/tracing/actionTrace";
import { recordActionEnd, recordActionStart, recordRestResponse } from "@/lib/tracing/traceSession";
import { getRecoveryEvidence, clearRecoveryEvidence, recordRecoveryEvidence } from "@/lib/diagnostics/recoveryEvidence";
import { buildDiagnosticsBugReportContext } from "@/lib/diagnostics/bugReportContext";
import {
  DIAGNOSTICS_TEST_ANALYTICS_EVENT,
  DIAGNOSTICS_TEST_OVERLAY_STATE_EVENT,
  type DiagnosticsOverlaySeedState,
} from "@/lib/diagnostics/diagnosticsTestBridge";
import { resolveDiagnosticsPanelFromPath } from "@/lib/diagnostics/diagnosticsOverlayRoutes";

import { LazyDialogBoundary } from "@/components/diagnostics/LazyDialogBoundary";

const DiagnosticsDialog = lazy(() =>
  import("@/components/diagnostics/DiagnosticsDialog").then((module) => ({ default: module.DiagnosticsDialog })),
);

export const validateTarget = async (host: string, port: number) => {
  // HARD18-027: host may already carry its own embedded port (e.g. a stored
  // device string like "10.0.0.2:8080") - naive concatenation with `port`
  // below would produce a malformed "host:port:port" authority. Split any
  // embedded port out first: it wins over the passed-in `port` (which is
  // only a fallback for bare hosts), then let buildDeviceHostWithHttpPort
  // recompose the pair the same way the rest of the codebase does.
  const { host: normalizedHost, httpPort: embeddedPort } = splitNormalizedDeviceHost(host);
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const deviceHost = buildDeviceHostWithHttpPort(normalizedHost, embeddedPort ?? port);
  const api = new C64API(buildBaseUrlFromDeviceHost(deviceHost), undefined, deviceHost);
  try {
    const body = await api.getInfo({
      timeoutMs: 4000,
      __c64uIntent: "user",
      __c64uAllowDuringError: true,
      __c64uBypassCache: true,
    });
    return {
      ok: true,
      normalizedHost,
      body,
      status: 200,
      durationMs: Math.max(
        0,
        Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt),
      ),
      errorMessage: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? "Target validation failed");
    const httpStatusMatch = /^HTTP\s+(\d+)/i.exec(message);
    return {
      ok: false,
      normalizedHost,
      body: null,
      status: httpStatusMatch ? Number(httpStatusMatch[1]) : null,
      durationMs: Math.max(
        0,
        Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt),
      ),
      errorMessage: message,
    };
  }
};

export const GlobalDiagnosticsOverlay = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const switchAfterHostSave = useSwitchAfterHostSave();
  const trace = useActionTrace("GlobalDiagnosticsOverlay");
  const scrollRestoreRef = useRef<number | null>(null);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const overlayOpenRef = useRef(false);
  overlayOpenRef.current = overlayOpen;
  const [, setAnalyticsRevision] = useState(0);
  const [requestedPanel, setRequestedPanel] = useState<DiagnosticsPanelKey | null>(null);
  const [repairRunning, setRepairRunning] = useState(false);
  const [overlayFirstVisible, setOverlayFirstVisible] = useState(false);
  const healthState = useHealthState();
  const connectionSnapshot = useConnectionState();
  const healthCheckState = useHealthCheckState();
  const routePanel = resolveDiagnosticsPanelFromPath(location.pathname);
  const diagnosticsOpenActionRef = useRef<ReturnType<typeof createActionContext> | null>(null);

  const [logs, setLogs] = useState(getLogs);
  const [errorLogs, setErrorLogs] = useState(getErrorLogs);
  const [traceEvents, setTraceEvents] = useState(getTraceEvents);
  const actionSummariesReady = overlayOpen && overlayFirstVisible;
  const actionSummaries = useMemo(
    () => (actionSummariesReady ? buildActionSummaries(traceEvents) : []),
    [actionSummariesReady, traceEvents],
  );
  // §14 — Extract device info from last health check result or live connection state
  const deviceInfo: DeviceDetailInfo | null = useMemo(() => {
    if (healthCheckState.latestResult?.deviceInfo) {
      return healthCheckState.latestResult.deviceInfo;
    }
    if (!connectionSnapshot.deviceInfo) {
      return null;
    }
    return {
      product: connectionSnapshot.deviceInfo.product ?? null,
      firmware: connectionSnapshot.deviceInfo.firmware_version ?? null,
      fpga: connectionSnapshot.deviceInfo.fpga_version ?? null,
      core: connectionSnapshot.deviceInfo.core_version ?? null,
      uptimeSeconds: null,
    };
  }, [connectionSnapshot.deviceInfo, healthCheckState.latestResult]);

  const finishPendingDiagnosticsOpenAction = useCallback((error?: Error | null) => {
    const action = diagnosticsOpenActionRef.current;
    if (!action) return null;
    diagnosticsOpenActionRef.current = null;
    void withDiagnosticsTraceOverride(() => {
      recordActionEnd(action, error);
      return null;
    });
    return action;
  }, []);

  const setDialogOpen = useCallback(
    (open: boolean) => {
      if (open) {
        setOverlayFirstVisible(false);
        if (!diagnosticsOpenActionRef.current) {
          const action = createActionContext("diagnostics.open", "user", "GlobalDiagnosticsOverlay");
          diagnosticsOpenActionRef.current = action;
          void withDiagnosticsTraceOverride(() => {
            recordActionStart(action);
            return null;
          });
        }
      } else {
        finishPendingDiagnosticsOpenAction(new Error("Diagnostics overlay closed before first visible paint"));
        setOverlayFirstVisible(false);
      }
      setDiagnosticsOverlayActive(open);
      setOverlayOpen(open);
    },
    [finishPendingDiagnosticsOpenAction],
  );

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open && routePanel !== null) {
        setRequestedPanel(null);
        setDialogOpen(false);
        navigate("/settings");
        return;
      }
      if (!open) {
        setRequestedPanel(null);
      }
      setDialogOpen(open);
    },
    [navigate, routePanel, setDialogOpen],
  );

  // Only subscribe (and only refresh) while the overlay is actually open: it
  // is always mounted, so unconditional listeners here copied the full
  // logs/error-logs/trace-events stores on every single log line and trace
  // event append, even while nothing was visible to show it. Seed a fresh
  // snapshot on open, since these are not kept live while closed and could
  // otherwise show a stale snapshot from before the last close. See
  // HARD9-021.
  useEffect(() => {
    if (!overlayOpen) return;
    setLogs(getLogs());
    setErrorLogs(getErrorLogs());
    const handler = () => {
      setLogs(getLogs());
      setErrorLogs(getErrorLogs());
    };
    window.addEventListener("c64u-logs-updated", handler);
    return () => window.removeEventListener("c64u-logs-updated", handler);
  }, [overlayOpen]);

  useEffect(() => {
    if (!overlayOpen) return;
    setTraceEvents(getTraceEvents());
    const handler = () => setTraceEvents(getTraceEvents());
    window.addEventListener("c64u-traces-updated", handler);
    return () => window.removeEventListener("c64u-traces-updated", handler);
  }, [overlayOpen]);

  useEffect(() => {
    const handleRequest = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        { preset?: DiagnosticsEntryPreset; panel?: DiagnosticsPanelKey | null } | undefined;
      if (!detail?.preset) return;
      clearDiagnosticsOpenRequest();
      setRequestedPanel(detail.panel ?? null);
      setDialogOpen(true);
    };
    const pending = consumeDiagnosticsOpenRequest();
    if (pending) {
      setRequestedPanel(pending.panel ?? null);
      setDialogOpen(true);
    }
    window.addEventListener("c64u-diagnostics-open-request", handleRequest);
    return () => window.removeEventListener("c64u-diagnostics-open-request", handleRequest);
  }, [setDialogOpen]);

  useEffect(() => {
    if (routePanel === null) return;
    setRequestedPanel(routePanel);
    setDialogOpen(true);
  }, [routePanel, setDialogOpen]);

  useEffect(() => {
    if (!overlayOpen || !overlayFirstVisible) return;
    void runDiagnosticsReconciler("Diagnostics overlay opened");
    void runPlaybackReconciler("Diagnostics overlay opened");
  }, [overlayFirstVisible, overlayOpen]);

  const handleDiagnosticsFirstVisible = useCallback(() => {
    setOverlayFirstVisible(true);
    const action = finishPendingDiagnosticsOpenAction(null);
    if (!action) {
      return;
    }
    void withDiagnosticsTraceOverride(() => {
      addLog("info", "Diagnostics first visible", {
        action: action.name,
      });
      return null;
    });
  }, [finishPendingDiagnosticsOpenAction]);

  useEffect(() => {
    // The app never scrolls the window - pages scroll inside the active
    // page's .page-shell (marked [data-page-scroll-container="true"]).
    // window.scrollY is always 0, so saving/restoring it was a no-op; any
    // path resetting the page-shell's own scrollTop while this full-screen
    // sheet is open (page remount in a swipe slot, Radix scroll lock, the
    // route-driven navigate("/settings") on close) lost the user's scroll
    // position with nothing to restore it. See HARD9-027.
    const getActiveScrollContainer = () =>
      document.querySelector<HTMLElement>('[data-slot-active="true"] [data-page-scroll-container="true"]');
    if (overlayOpen) {
      scrollRestoreRef.current = getActiveScrollContainer()?.scrollTop ?? null;
      return;
    }
    const restoreY = scrollRestoreRef.current;
    if (restoreY === null) return;
    scrollRestoreRef.current = null;
    window.requestAnimationFrame(() => {
      const container = getActiveScrollContainer();
      if (container) container.scrollTop = restoreY;
    });
  }, [overlayOpen]);

  useEffect(() => {
    return () => {
      finishPendingDiagnosticsOpenAction(new Error("Diagnostics overlay unmounted before first visible paint"));
      setDiagnosticsOverlayActive(false);
    };
  }, [finishPendingDiagnosticsOpenAction]);

  useEffect(() => {
    const applyOverlaySeedState = (state: DiagnosticsOverlaySeedState | null | undefined) => {
      if (!state) return;
      setHealthCheckStateSnapshot({
        latestResult: state.lastHealthCheckResult ?? null,
        liveProbes: state.liveHealthCheckProbes ?? null,
        running: state.healthCheckRunning ?? false,
      });
    };

    const win = window as Window & {
      __c64uDiagnosticsTestBridge?: {
        getOverlayStateSnapshot?: () => DiagnosticsOverlaySeedState;
      };
    };

    applyOverlaySeedState(win.__c64uDiagnosticsTestBridge?.getOverlayStateSnapshot?.());

    const handleOverlaySeedState = (event: Event) => {
      applyOverlaySeedState((event as CustomEvent<DiagnosticsOverlaySeedState>).detail);
    };

    window.addEventListener(DIAGNOSTICS_TEST_OVERLAY_STATE_EVENT, handleOverlaySeedState);
    return () => window.removeEventListener(DIAGNOSTICS_TEST_OVERLAY_STATE_EVENT, handleOverlaySeedState);
  }, []);

  useEffect(() => {
    const handleAnalyticsSeed = () => {
      setAnalyticsRevision((revision) => revision + 1);
    };

    window.addEventListener(DIAGNOSTICS_TEST_ANALYTICS_EVENT, handleAnalyticsSeed);
    return () => window.removeEventListener(DIAGNOSTICS_TEST_ANALYTICS_EVENT, handleAnalyticsSeed);
  }, []);

  const buildDiagnosticsExportData = useCallback(() => {
    const safetyConfig = loadDeviceSafetyConfig();
    const safetyContext = getActiveAutoResolutionContext();
    const deviceSafetyResolution = safetyConfig.resolution
      ? {
          storedMode: safetyConfig.mode,
          effectiveMode: safetyConfig.resolution.effectiveMode,
          resolvedPreset: safetyConfig.resolution.resolvedPreset,
          isProvisional: safetyConfig.resolution.isProvisional,
          reason: safetyConfig.resolution.reason,
          activeProduct: safetyContext.activeProduct,
          activeDeviceId: safetyContext.activeDeviceId,
        }
      : null;
    const exportActionSummaries =
      actionSummaries.length > 0 || !overlayOpen ? actionSummaries : buildActionSummaries(traceEvents);
    return {
      "error-logs": errorLogs,
      logs,
      traces: traceEvents,
      actions: exportActionSummaries,
      supplemental: {
        healthSnapshot: healthState,
        lastHealthCheckResult: healthCheckState.latestResult,
        healthHistory: getHealthHistorySnapshot(),
        hvscPerfTimings: collectHvscPerfTimings(),
        latencySamples: getAllLatencySamples(),
        recoveryEvidence: getRecoveryEvidence(),
        deviceSafetyResolution,
        bugReportContext: buildDiagnosticsBugReportContext({
          activeDeviceHost: healthState.host,
          activeDeviceLabel: healthState.connectedDeviceLabel,
          deviceInfo,
          deviceSafetyResolution,
        }),
      },
    };
  }, [
    actionSummaries,
    deviceInfo,
    errorLogs,
    healthCheckState.latestResult,
    healthState,
    logs,
    overlayOpen,
    traceEvents,
  ]);

  const handleShareAll = trace(async function handleShareAll() {
    try {
      await shareAllDiagnosticsZip(buildDiagnosticsExportData());
    } catch (error) {
      reportUserError({
        operation: "DIAGNOSTICS_EXPORT",
        title: "Unable to share",
        description: (error as Error).message,
        error,
      });
    }
  });

  const handleShareFiltered = trace(async function handleShareFiltered(filteredEntries: unknown[]) {
    try {
      await shareDiagnosticsZip("actions", filteredEntries);
    } catch (error) {
      reportUserError({
        operation: "DIAGNOSTICS_EXPORT",
        title: "Unable to share",
        description: (error as Error).message,
        error,
      });
    }
  });

  const handleClearAll = () => {
    clearLogs();
    clearTraceEvents();
    resetDiagnosticsActivity();
    clearLatencySamples();
    clearHealthHistory();
    clearRecoveryEvidence();
    // HARD19-020: the pinned health-check result drives the global badge
    // (useHealthState prefers latestResult), so "Clear all" must reset it too —
    // otherwise the badge keeps asserting a verdict whose supporting evidence
    // (logs, traces, health history) the user just deleted. Falls back to
    // trace-derived health, which is now freshly empty → Idle until new evidence.
    setHealthCheckStateSnapshot({ latestResult: null });
    setLogs([]);
    setErrorLogs([]);
    setTraceEvents([]);
    toast({ title: "Diagnostics cleared" });
  };

  const handleRetryConnection = () => {
    void discoverConnection("manual");
  };

  // §11 — Run health check
  const handleRunHealthCheck = useCallback(async () => {
    try {
      const result = await runHealthCheck();
      if (result) {
        const deviceAnswered = result.overallHealth !== "Unhealthy" && result.overallHealth !== "Unavailable";
        recordRecoveryEvidence({
          kind: "health-check",
          outcome: deviceAnswered ? "success" : "failure",
          contributor: "App",
          target: healthState.host,
          message: `Health check ${result.overallHealth}`,
        });
        // Self-healing: an explicit health check that actually reached the
        // device must also clear a stale "Offline" state, so the app recovers
        // the moment the user checks instead of waiting for a background
        // rediscovery. runHealthCheck alone does not transition connection
        // state; discoverConnection is what clears OFFLINE_NO_DEMO.
        if (deviceAnswered && healthState.connectivity !== "Online" && healthState.connectivity !== "Demo") {
          void discoverConnection("manual");
        }
      }
    } catch (error) {
      addErrorLog("Health check failed", {
        contributor: "App",
        target: healthState.host,
        probe: "HEALTH_CHECK",
        reason: (error as Error).message,
      });
      reportUserError({
        operation: "HEALTH_CHECK",
        title: "Health check failed",
        description: (error as Error).message,
        error,
      });
    }
  }, [healthState.host, healthState.connectivity]);

  const handleRepair = useCallback(async () => {
    setRepairRunning(true);
    try {
      await runRepair(queryClient, location.pathname, "Manual diagnostics repair requested");
      toast({ title: "Diagnostics repaired" });
    } catch (error) {
      reportUserError({
        operation: "DIAGNOSTICS_REPAIR",
        title: "Repair failed",
        description: (error as Error).message,
        error,
      });
    } finally {
      setRepairRunning(false);
    }
  }, [location.pathname, queryClient]);

  // §8.1 — Async retry with inline feedback (used by ConnectionActionsRegion)
  const handleRetryConnectionAsync = useCallback(async (): Promise<{ success: boolean; message: string }> => {
    const configuredHost = getConfiguredHost();
    // HARD18-027: getConfiguredHost() can return a host with an embedded
    // custom HTTP port (port-forwarding/reverse-proxy setups) - resolve the
    // real port instead of hard-coding 80, which guaranteed failure for any
    // such device.
    const host = stripPortFromDeviceHost(configuredHost);
    const port = getDeviceHostHttpPort(configuredHost);
    const action = createActionContext("diagnostics.retry-connection", "user", "GlobalDiagnosticsOverlay");
    try {
      return await runWithActionTrace(action, async () => {
        const result = await validateTarget(host, port);
        // HARD18-027: report the resolved host:port (not the bare host) in
        // traces/evidence so a custom-port device's diagnostics correctly
        // reflect the target actually probed.
        const resolvedTarget = buildDeviceHostWithHttpPort(result.normalizedHost, port);
        recordRestResponse(action, {
          method: "GET",
          path: "/v1/info",
          url: `${buildBaseUrlFromDeviceHost(resolvedTarget)}/v1/info`,
          status: result.status,
          headers: {},
          body: result.body,
          payloadPreview: null,
          durationMs: result.durationMs,
          error: result.ok ? null : new Error(result.errorMessage ?? `Connection failed to ${resolvedTarget}`),
          errorMessage: result.errorMessage,
        });
        if (!result.ok) {
          const message = `Connection failed to ${resolvedTarget}`;
          addErrorLog(message, {
            contributor: "REST",
            target: resolvedTarget,
            endpoint: "/v1/info",
            probe: "REST",
            reason: result.errorMessage,
          });
          recordRecoveryEvidence({
            kind: "retry-connection",
            outcome: "failure",
            contributor: "REST",
            target: resolvedTarget,
            message,
          });
          throw new Error(message);
        }
        recordRecoveryEvidence({
          kind: "retry-connection",
          outcome: "success",
          contributor: "REST",
          target: resolvedTarget,
          message: `Connected to ${resolvedTarget}`,
        });
        void discoverConnection("manual");
        void handleRunHealthCheck();
        return { success: true, message: `Connected to ${resolvedTarget}` };
      });
    } catch (error) {
      return { success: false, message: (error as Error).message };
    }
  }, [handleRunHealthCheck]);

  // §8.2 — Validate then switch device
  const handleSwitchDevice = useCallback(
    async (host: string, port: number): Promise<{ success: boolean; message: string }> => {
      const action = createActionContext("diagnostics.switch-device", "user", "GlobalDiagnosticsOverlay");
      try {
        return await runWithActionTrace(action, async () => {
          const result = await validateTarget(host, port);
          if (!overlayOpenRef.current) {
            return { success: false, message: "Switching was canceled because Diagnostics was closed." };
          }
          recordRestResponse(action, {
            method: "GET",
            path: "/v1/info",
            url: `http://${result.normalizedHost}:${port}/v1/info`,
            status: result.status,
            headers: {},
            body: result.body,
            payloadPreview: null,
            durationMs: result.durationMs,
            error: result.ok
              ? null
              : new Error(result.errorMessage ?? `Could not reach ${result.normalizedHost}:${port}`),
            errorMessage: result.errorMessage,
          });
          if (!result.ok) {
            const message = `Could not reach ${result.normalizedHost}:${port}`;
            addErrorLog(message, {
              contributor: "REST",
              target: `${result.normalizedHost}:${port}`,
              endpoint: "/v1/info",
              probe: "REST",
              reason: result.errorMessage,
            });
            recordRecoveryEvidence({
              kind: "switch-device",
              outcome: "failure",
              contributor: "REST",
              target: `${result.normalizedHost}:${port}`,
              message,
            });
            throw new Error(message);
          }
          const saveOptions = { trigger: "settings" } as const;
          const switched = await switchAfterHostSave(
            saveAnsweredHost(buildDeviceHostWithHttpPort(result.normalizedHost, port), result.body, saveOptions),
            saveOptions,
          );
          if (!switched) throw new Error(`The switch to ${result.normalizedHost} was replaced by another connection.`);
          recordRecentTarget(result.normalizedHost);
          recordRecoveryEvidence({
            kind: "switch-device",
            outcome: "success",
            contributor: "REST",
            target: `${result.normalizedHost}:${port}`,
            message: `Switched to ${result.normalizedHost}`,
          });
          void handleRunHealthCheck();
          return { success: true, message: `Switched to ${result.normalizedHost}` };
        });
      } catch (error) {
        return { success: false, message: (error as Error).message };
      }
    },
    [handleRunHealthCheck, switchAfterHostSave],
  );

  const diagnosticsEverOpened = useRef(false);
  if (overlayOpen) diagnosticsEverOpened.current = true;

  const connectionCallbacks: ConnectionActionsCallbacks = useMemo(
    () => ({
      onRetryConnection: handleRetryConnectionAsync,
      onSwitchDevice: handleSwitchDevice,
    }),
    [handleRetryConnectionAsync, handleSwitchDevice],
  );

  return (
    <LazyDialogBoundary
      operation="DIAGNOSTICS_LOAD"
      title="Diagnostics could not be opened"
      description="Its code did not load. Reload the app and try again."
    >
      <Suspense fallback={null}>
        {diagnosticsEverOpened.current ? (
          <DiagnosticsDialog
            open={overlayOpen}
            onOpenChange={handleOpenChange}
            onFirstVisible={handleDiagnosticsFirstVisible}
            healthState={healthState}
            logs={logs}
            errorLogs={errorLogs}
            traceEvents={traceEvents}
            actionSummaries={actionSummaries}
            onShareAll={() => withDiagnosticsTraceOverride(handleShareAll)}
            onShareFiltered={(entries) => withDiagnosticsTraceOverride(() => handleShareFiltered(entries))}
            onClearAll={handleClearAll}
            onRetryConnection={handleRetryConnection}
            connectionCallbacks={connectionCallbacks}
            deviceInfo={deviceInfo}
            healthCheckRunning={healthCheckState.running}
            lastHealthCheckResult={healthCheckState.latestResult}
            liveHealthCheckProbes={healthCheckState.liveProbes}
            healthHistory={overlayOpen ? getHealthHistorySnapshot() : []}
            requestedPanel={requestedPanel}
            repairRunning={repairRunning}
            onRepair={handleRepair}
            onRunHealthCheck={() => {
              void handleRunHealthCheck();
            }}
          />
        ) : null}
      </Suspense>
    </LazyDialogBoundary>
  );
};

const getHealthHistorySnapshot = () => getHealthHistory();
