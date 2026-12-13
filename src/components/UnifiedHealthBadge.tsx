/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, Tv, Volume2 } from "lucide-react";

import { HealthCheckDetailView } from "@/components/diagnostics/HealthCheckDetailView";
import {
  AppSheet,
  AppSheetBody,
  AppSheetContent,
  AppSheetDescription,
  AppSheetHeader,
  AppSheetTitle,
} from "@/components/ui/app-surface";
import { Button } from "@/components/ui/button";
import { resolveAppBarHeightPx } from "@/components/ui/interstitialStyles";
import { BadgeExplanation } from "@/components/connection/BadgeExplanation";
import { useHealthState } from "@/hooks/useHealthState";
import { useAppMode } from "@/lib/appMode/appModeStore";
import { requestModeDialog } from "@/lib/appMode/modeDialogRequests";
import { useC64Connection } from "@/hooks/useC64Connection";
import { useDisplayProfile } from "@/hooks/useDisplayProfile";
import { useScreenActivity } from "@/hooks/useScreenActivity";
import { usePageActivity } from "@/hooks/usePageActivity";
import { useSavedDeviceHealthChecks } from "@/hooks/useSavedDeviceHealthChecks";
import { useSavedDevices } from "@/hooks/useSavedDevices";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useTargetDeviceIdentity } from "@/hooks/useTargetDeviceIdentity";
import { useSavedDeviceSwitching } from "@/hooks/useSavedDeviceSwitching";
import { toast } from "@/hooks/use-toast";
import { acknowledgeDeviceSwitcherOpen, subscribeDeviceSwitcherOpen } from "@/lib/input/keypadCommands";
import { tabIndexForPath } from "@/lib/navigation/tabRoutes";
import { HEALTH_CHECK_CONTEXTS, type HealthCheckRunResult } from "@/lib/diagnostics/healthCheckEngine";
import {
  HEALTH_GLYPHS,
  getBadgeAriaLabel,
  getBadgeGuidanceLabel,
  getBadgeTextContract,
  selectPreferredBadgeHealth,
  type HealthState,
} from "@/lib/diagnostics/healthModel";
import { requestDiagnosticsOpen } from "@/lib/diagnostics/diagnosticsOverlay";
import { discoverConnection } from "@/lib/connection/connectionManager";
import { addErrorLog } from "@/lib/logging";
import {
  buildSavedDevicePrimaryLabel,
  getSavedDeviceSwitchStatus,
  type DeviceSwitchStatus,
} from "@/lib/savedDevices/store";
import { describeSameDeviceEntry } from "@/lib/savedDevices/sameDevice";
import { handlePointerButtonClick } from "@/lib/ui/buttonInteraction";
import { formatElapsedAgo } from "@/lib/ui/elapsedAgo";
import { cn } from "@/lib/utils";
import { useAvMirror } from "@/hooks/useAvMirror";

const BADGE_LONG_PRESS_MS = 450;

const resolvePickerStatusLabel = (status: DeviceSwitchStatus, isSelected: boolean) => {
  if (status === "verifying") return "Verifying";
  if (status === "offline") return "Offline";
  if (status === "mismatch") return "Mismatch";
  if (isSelected) return "Selected";
  return null;
};

const parseIsoTimestamp = (value: string | null) => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
};

const resolveDeviceSwitchStatusFromHealth = (
  snapshot: ReturnType<typeof useSavedDeviceHealthChecks>["byDeviceId"][string] | undefined,
): DeviceSwitchStatus | null => {
  if (!snapshot) return null;
  if (snapshot.running) return "verifying";
  if (snapshot.error) return "offline";
  const result = snapshot.latestResult;
  if (!result) return null;
  if (result.connectivity === "Offline" || result.overallHealth === "Unavailable") return "offline";
  return "connected";
};

const resolveCompletedProbeCount = (
  snapshot: ReturnType<typeof useSavedDeviceHealthChecks>["byDeviceId"][string] | undefined,
) => {
  if (!snapshot?.liveProbes) return 0;
  return Object.keys(snapshot.liveProbes).length;
};

const resolveDeviceHealthSummary = (
  snapshot: ReturnType<typeof useSavedDeviceHealthChecks>["byDeviceId"][string] | undefined,
  totalProbeCount: number,
  switchStatusLabel: string | null,
  device: { lastSuccessfulConnectionAt?: string | null },
  isSelected: boolean,
) => {
  const badgeStatesIt =
    (switchStatusLabel === "Verifying" && snapshot?.running) ||
    (switchStatusLabel === "Offline" &&
      !snapshot?.running &&
      (snapshot?.error || snapshot?.latestResult?.connectivity === "Offline"));
  const switchPrefix = switchStatusLabel === "Selected" || badgeStatesIt ? null : switchStatusLabel;
  const lastSeenAt = snapshot?.lastObservedAt ?? snapshot?.lastCompletedAt ?? device.lastSuccessfulConnectionAt ?? null;

  if (!snapshot) {
    return [switchPrefix, formatElapsedAgo("Last seen", parseIsoTimestamp(lastSeenAt))].filter(Boolean).join(" · ");
  }

  if (snapshot.running) {
    return [
      switchPrefix,
      `${resolveCompletedProbeCount(snapshot)}/${totalProbeCount} probes`,
      formatElapsedAgo("Started", parseIsoTimestamp(snapshot.lastStartedAt)),
    ]
      .filter(Boolean)
      .join(" · ");
  }

  if (snapshot.deferredReason === "freshness") {
    return [switchPrefix, formatElapsedAgo("Last seen", parseIsoTimestamp(lastSeenAt)), isSelected ? "Deferred" : null]
      .filter(Boolean)
      .join(" · ");
  }

  if (snapshot.error) {
    return [
      switchPrefix,
      snapshot.deferredReason === "circuit-open" ? "Circuit open" : "Latest check failed",
      formatElapsedAgo(
        snapshot.deferredReason === "circuit-open" ? "Last seen" : "Last check",
        parseIsoTimestamp(snapshot.deferredReason === "circuit-open" ? lastSeenAt : snapshot.lastCompletedAt),
      ),
    ]
      .filter(Boolean)
      .join(" · ");
  }

  return [switchPrefix, formatElapsedAgo("Last check", parseIsoTimestamp(snapshot.lastCompletedAt ?? lastSeenAt))]
    .filter(Boolean)
    .join(" · ");
};

const resolveHealthProblemCount = (result: HealthCheckRunResult | null | undefined) => {
  if (!result) return 0;
  return Object.values(result.probes).filter((probe) => probe.outcome === "Fail").length;
};

type PickerBadgeContract = {
  healthState: HealthState;
  badgeText: ReturnType<typeof getBadgeTextContract>;
};

const resolvePickerBadgeContract = (
  snapshot: ReturnType<typeof useSavedDeviceHealthChecks>["byDeviceId"][string] | undefined,
): PickerBadgeContract => {
  if (!snapshot) {
    return {
      healthState: "Idle",
      badgeText: {
        leadingLabel: "Pending",
        glyph: HEALTH_GLYPHS.Idle,
        countLabel: null,
        trailingLabel: null,
      },
    };
  }

  if (snapshot.running && !snapshot.latestResult) {
    return {
      healthState: "Idle",
      badgeText: {
        leadingLabel: "Checking",
        glyph: HEALTH_GLYPHS.Idle,
        countLabel: null,
        trailingLabel: null,
      },
    };
  }

  if (snapshot.running && snapshot.latestResult) {
    const healthState = snapshot.latestResult.overallHealth;
    return {
      healthState,
      badgeText: getBadgeTextContract(
        healthState,
        "Checking",
        resolveHealthProblemCount(snapshot.latestResult),
        "medium",
        HEALTH_GLYPHS[healthState],
        null,
        "Checking",
      ),
    };
  }

  if (snapshot.error) {
    return {
      healthState: "Unavailable",
      badgeText: getBadgeTextContract("Unavailable", "Offline", 0, "medium", HEALTH_GLYPHS.Unavailable),
    };
  }

  if (!snapshot.latestResult) {
    return {
      healthState: "Idle",
      badgeText: {
        leadingLabel: "Pending",
        glyph: HEALTH_GLYPHS.Idle,
        countLabel: null,
        trailingLabel: null,
      },
    };
  }

  const healthState = snapshot.latestResult.overallHealth;
  const connectivity = snapshot.latestResult.connectivity;
  return {
    healthState,
    badgeText: getBadgeTextContract(
      healthState,
      connectivity,
      resolveHealthProblemCount(snapshot.latestResult),
      "medium",
      HEALTH_GLYPHS[healthState],
      null,
      connectivity === "Online" || connectivity === "Checking" ? connectivity : undefined,
    ),
  };
};

function PickerHealthStatusBadge({
  snapshot,
  testId,
}: {
  snapshot: ReturnType<typeof useSavedDeviceHealthChecks>["byDeviceId"][string] | undefined;
  testId: string;
}) {
  const { badgeText, healthState } = resolvePickerBadgeContract(snapshot);
  const glyphColor = HEALTH_COLOR[healthState];

  return (
    <span
      className="inline-flex w-fit max-w-full shrink-0 min-w-0 items-center overflow-hidden rounded-full"
      data-testid={testId}
    >
      <span
        className="app-chrome-badge-surface inline-flex min-w-0 max-w-full items-center overflow-hidden rounded-full px-2 py-[0.25rem]"
        aria-hidden="true"
      >
        <span className="inline-flex min-w-0 max-w-full items-center overflow-hidden whitespace-nowrap leading-none">
          <span className="truncate text-xs font-semibold text-foreground">{badgeText.leadingLabel}</span>
          <span className="shrink-0 whitespace-pre" aria-hidden="true">
            {" "}
          </span>
          <HealthStateShape state={healthState} className="text-[0.95rem]" />
          {badgeText.countLabel ? (
            <>
              <span className="shrink-0 whitespace-pre" aria-hidden="true">
                {" "}
              </span>
              <span className={cn("shrink-0 text-xs font-semibold leading-none", glyphColor)}>
                {badgeText.countLabel}
              </span>
            </>
          ) : null}
          {badgeText.trailingLabel ? (
            <>
              <span className="shrink-0 whitespace-pre" aria-hidden="true">
                {" "}
              </span>
              <span className="truncate text-xs font-semibold text-foreground">{badgeText.trailingLabel}</span>
            </>
          ) : null}
        </span>
      </span>
    </span>
  );
}

// §8.3 — Color classes per health state (shape is primary; color reinforces only)
const HEALTH_COLOR: Record<HealthState, string> = {
  Healthy: "text-success",
  Degraded: "text-warning",
  Unhealthy: "text-destructive",
  Idle: "text-muted-foreground",
  Unavailable: "text-muted-foreground",
};

/**
 * The badge shape, drawn rather than typed.
 *
 * `HEALTH_GLYPHS` stays the model's word for each state — it is what `getBadgeLabel` and the
 * Diagnostics header put in a line of text — but the badge cannot render it as a character. The
 * five characters are drawn at wildly different sizes by whichever font supplies them, and Inter,
 * which the stack names first, ships with none of them. So the badge scaled the character up to
 * an optical size measured against one machine's fallback font. On the font CI and the Android
 * WebView actually fall back to, `●` fills its em box, and 1.42× of that overflowed the row on
 * every side; the row clips its overflow, so the circle was drawn with its top and both sides
 * sliced off. An SVG is the same size on every device and never leaves its own box.
 */
const HEALTH_SHAPE: Record<HealthState, ReactNode> = {
  Healthy: <circle cx="12" cy="12" r="8" fill="currentColor" />,
  Degraded: <path d="M12 3.2 21.6 20.4H2.4Z" fill="currentColor" />,
  Unhealthy: <path d="M12 2.6 21.4 12 12 21.4 2.6 12Z" fill="currentColor" />,
  Idle: <circle cx="12" cy="12" r="7.2" fill="none" stroke="currentColor" strokeWidth="2.4" />,
  Unavailable: (
    <circle
      cx="12"
      cy="12"
      r="7.2"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeDasharray="0.1 5.2"
    />
  ),
};

function HealthStateShape({
  state,
  className,
  overlayCritical = false,
}: {
  state: HealthState;
  className?: string;
  /** Marks the shape for the overlay audit, which checks nothing covers the badge. */
  overlayCritical?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("h-[1.25em] w-[1.25em] shrink-0", HEALTH_COLOR[state], className)}
      aria-hidden="true"
      focusable="false"
      data-health-shape={state}
      data-overlay-critical={overlayCritical ? "badge" : undefined}
    >
      {HEALTH_SHAPE[state]}
    </svg>
  );
}

type Props = {
  className?: string;
};

type PendingSwitchState = {
  fromDeviceId: string;
  toDeviceId: string;
};

/** How long the device the app has just connected to is named under the badge. */
export const CONNECTED_DEVICE_ANNOUNCEMENT_MS = 3_000;

/**
 * The full name of the device, for a few seconds after the app connects to it or switches to it,
 * when more than one device is saved. The badge itself has room only for a short label on a phone.
 */
// Shared by every page's badge: each tab has its own, and moving to another tab is not a new connection. Only the badge
// on screen claims it, as hidden pages are kept with their badges.
let announcedDeviceId: string | null = null;

export const forgetConnectedDeviceAnnouncementForTests = () => {
  announcedDeviceId = null;
};

const useConnectedDeviceAnnouncement = (
  target: ReturnType<typeof useTargetDeviceIdentity>,
  connected: boolean,
  onScreen: boolean,
): string | null => {
  const [announcement, setAnnouncement] = useState<string | null>(null);
  useEffect(() => {
    if (!connected) {
      announcedDeviceId = null;
      return undefined;
    }
    if (!onScreen || !target.multiDevice || !target.deviceId || !target.fullLabel) return undefined;
    if (announcedDeviceId === target.deviceId) return undefined;
    announcedDeviceId = target.deviceId;
    setAnnouncement(target.fullLabel);
    const timer = window.setTimeout(() => setAnnouncement(null), CONNECTED_DEVICE_ANNOUNCEMENT_MS);
    return () => {
      window.clearTimeout(timer);
      setAnnouncement(null);
    };
  }, [connected, onScreen, target.deviceId, target.fullLabel, target.multiDevice]);
  return announcement;
};

/**
 * Unified header badge (§8).
 *
 * Shape encodes health state; text label encodes connectivity.
 * Tapping opens the diagnostics overlay (§8.9).
 */
export function UnifiedHealthBadge({ className }: Props) {
  const healthState = useHealthState();
  const savedDevices = useSavedDevices();
  const switchSavedDevice = useSavedDeviceSwitching();
  const {
    status: { state: rawConnectionState, deviceInfo },
  } = useC64Connection();
  const { profile } = useDisplayProfile();
  const screenActive = useScreenActivity();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [expandedDeviceIds, setExpandedDeviceIds] = useState<string[]>([]);
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitchState | null>(null);
  const badgeRef = useRef<HTMLButtonElement>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressHandledRef = useRef(false);
  const suppressClickRef = useRef(false);

  const appMode = useAppMode();
  const canSwitchDevices = savedDevices.devices.length > 1 && appMode !== "sid-player";
  // HARD19-034 (decision D6): run saved-device health checks whenever more than
  // one device is saved — not only while the picker is open. With the picker
  // closed this drives the F-DIAG-1 `backgroundMaintenance` mode (selected-device
  // only, freshness-gated, circuit-open-deferred, visibility-resume), which was
  // previously dead code because `enabled` was false in exactly that mode. The
  // context split is unchanged, so the picker still gets the fuller
  // `switchDeviceDialog` behaviour when open. The hook's existing freshness /
  // circuit gates bound the added background probe traffic.
  // Every page has its own badge and stays mounted behind the page on screen, so only the badge on screen
  // probes. Turning back on runs a forced cycle, as remounting did on every visit.
  const pageActive = usePageActivity();
  const shouldRunSavedDeviceHealthChecks = canSwitchDevices && pageActive;
  const {
    byDeviceId: healthByDeviceId,
    refreshAll,
    totalProbeCount,
  } = useSavedDeviceHealthChecks(
    savedDevices.devices,
    shouldRunSavedDeviceHealthChecks,
    pickerOpen ? HEALTH_CHECK_CONTEXTS.switchDeviceDialog : HEALTH_CHECK_CONTEXTS.backgroundMaintenance,
    savedDevices.selectedDeviceId,
  );

  const shouldPreferSelectedDeviceEvidence = pickerOpen || pendingSwitch !== null;
  const selectedDeviceHealthSnapshot = shouldPreferSelectedDeviceEvidence
    ? ((savedDevices.selectedDeviceId ? healthByDeviceId[savedDevices.selectedDeviceId] : null) ?? null)
    : null;
  const { state, connectivity, problemCount } = useMemo(
    () =>
      selectPreferredBadgeHealth(
        {
          state: healthState.state,
          connectivity: healthState.connectivity,
          problemCount: healthState.problemCount,
        },
        selectedDeviceHealthSnapshot
          ? {
              running: selectedDeviceHealthSnapshot.running,
              latestResult: selectedDeviceHealthSnapshot.latestResult,
            }
          : null,
      ),
    [healthState.connectivity, healthState.problemCount, healthState.state, selectedDeviceHealthSnapshot],
  );
  const { connectedDeviceLabel } = healthState;
  const targetDevice = useTargetDeviceIdentity();
  // Matches the width at which src/index.css drops the host and status words from the header.
  const narrowHeader = useMediaQuery("(max-width: 430px)") || profile === "compact";
  const showShortDeviceLabel =
    narrowHeader &&
    targetDevice.multiDevice &&
    targetDevice.shortLabel !== null &&
    (connectivity === "Online" || connectivity === "Checking" || connectivity === "Offline" || connectivity === "Auth");
  // The Docs give offline, and a device that wants its password, the dotted ring; the gray solid
  // ring is Idle, for a session that has not connected yet.
  const shapeState: HealthState = connectivity === "Offline" || connectivity === "Auth" ? "Unavailable" : state;
  const connectedAnnouncement = useConnectedDeviceAnnouncement(
    targetDevice,
    rawConnectionState === "REAL_CONNECTED",
    screenActive,
  );

  const glyph = HEALTH_GLYPHS[state];
  const mirror = useAvMirror();
  const LiveMarkIcon = mirror.videoLive || mirror.videoReconnecting ? Tv : Volume2;
  const ariaLabel = getBadgeAriaLabel(state, connectivity, problemCount, deviceInfo?.product, connectedDeviceLabel);
  const guidanceLabel = getBadgeGuidanceLabel(
    state,
    connectivity,
    problemCount,
    deviceInfo?.product,
    connectedDeviceLabel,
  );
  const glyphColor = HEALTH_COLOR[state];
  const badgeText = getBadgeTextContract(
    state,
    connectivity,
    problemCount,
    profile,
    glyph,
    deviceInfo?.product,
    connectedDeviceLabel,
  );
  const expandedDeviceIdSet = useMemo(() => new Set(expandedDeviceIds), [expandedDeviceIds]);
  const pickerBadgeOwnLine = profile !== "expanded";
  const pickerRefreshRequestedRef = useRef(false);

  useEffect(() => {
    if (!pickerOpen) setExpandedDeviceIds([]);
  }, [pickerOpen]);

  useEffect(() => {
    if (pickerOpen && canSwitchDevices && !pickerRefreshRequestedRef.current) {
      pickerRefreshRequestedRef.current = true;
      void refreshAll();
      return;
    }

    if (!pickerOpen) {
      pickerRefreshRequestedRef.current = false;
    }
  }, [canSwitchDevices, pickerOpen, refreshAll]);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const openSwitchPicker = useCallback(() => {
    if (!canSwitchDevices) return;
    longPressHandledRef.current = true;
    suppressClickRef.current = true;
    setPickerOpen(true);
  }, [canSwitchDevices]);

  // Keypad equivalent of the long-press: `#` and the search action open the same Device Switcher.
  // With one saved device there is nothing to switch to, and a key that did nothing said nothing.
  // Every page has its own badge, and a swipe keeps neighboring pages mounted in inactive slots.
  // Only the badge on the page in view answers, or one # opened a picker or a message per page.
  // The slot marker is checked rather than `inert`: the whole layer is inert while a dialog is
  // open, and the Quick menu asks for the switcher in the same moment it closes itself.
  const ownsCurrentPage = useCallback(() => {
    const slot = badgeRef.current?.closest<HTMLElement>("[data-slot-active]");
    return (
      screenActive &&
      slot?.dataset.slotActive !== "false" &&
      (slot?.dataset.routeIndex === undefined ||
        Number(slot.dataset.routeIndex) === tabIndexForPath(window.location.pathname))
    );
  }, [screenActive]);
  const openSwitchPickerOnRequest = useCallback(() => {
    if (!ownsCurrentPage()) return false;
    if (canSwitchDevices) {
      openSwitchPicker();
      return pickerOpen;
    }
    toast({
      title: "No other device to switch to",
      description: "Add another device in Settings, under Saved devices.",
      alwaysVisible: true,
    });
    return true;
  }, [canSwitchDevices, openSwitchPicker, ownsCurrentPage, pickerOpen]);
  useEffect(() => subscribeDeviceSwitcherOpen(openSwitchPickerOnRequest), [openSwitchPickerOnRequest]);
  useLayoutEffect(() => {
    if (pickerOpen && ownsCurrentPage()) acknowledgeDeviceSwitcherOpen();
  }, [ownsCurrentPage, pickerOpen]);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (canSwitchDevices && event.pointerType === "touch") {
        event.preventDefault();
      }
      if (!canSwitchDevices) return;
      longPressHandledRef.current = false;
      suppressClickRef.current = false;
      clearLongPress();
      longPressTimerRef.current = window.setTimeout(() => {
        openSwitchPicker();
      }, BADGE_LONG_PRESS_MS);
    },
    [canSwitchDevices, clearLongPress, openSwitchPicker],
  );

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      if (suppressClickRef.current || longPressHandledRef.current) {
        event.preventDefault();
        suppressClickRef.current = false;
        longPressHandledRef.current = false;
        return;
      }
      handlePointerButtonClick(event);
      if (connectivity === "SID Player") {
        requestModeDialog("sheet");
        return;
      }
      // When the device is offline, a tap actively kicks off a reconnect in
      // addition to opening Diagnostics. The passive background re-probe can be
      // slow to recover when the device was unreachable at app launch, so this
      // gives the user an immediate, obvious recovery affordance. In the Auth
      // sub-case (device reachable but rejected the password) the same manual
      // probe re-hits the 401/403 and re-raises the password prompt via
      // notifyAuthRequired (HARD9-001), so the badge tap is the recovery path.
      if (connectivity === "Offline" || connectivity === "Auth") {
        void discoverConnection("manual");
      }
      requestDiagnosticsOpen("header");
    },
    [connectivity],
  );

  const handlePickerOpenChange = useCallback(
    (open: boolean) => {
      clearLongPress();
      if (!open) {
        suppressClickRef.current = false;
        longPressHandledRef.current = false;
      }
      setPickerOpen(open);
    },
    [clearLongPress],
  );

  const toggleDeviceDetails = useCallback((deviceId: string) => {
    setExpandedDeviceIds((current) =>
      current.includes(deviceId) ? current.filter((value) => value !== deviceId) : [...current, deviceId],
    );
  }, []);

  const handleSwitchDevice = useCallback(
    async (deviceId: string) => {
      const fromDeviceId = pendingSwitch?.fromDeviceId ?? savedDevices.selectedDeviceId;
      const currentTargetId = pendingSwitch?.toDeviceId ?? savedDevices.selectedDeviceId;

      if (deviceId === currentTargetId) {
        setPickerOpen(false);
        return;
      }

      setPendingSwitch({ fromDeviceId, toDeviceId: deviceId });
      setPickerOpen(false);

      void switchSavedDevice(deviceId)
        .catch((error) => {
          addErrorLog("Saved device switch failed", {
            deviceId,
            error: (error as Error).message,
          });
        })
        .finally(() => {
          setPendingSwitch((pending) => (pending?.toDeviceId === deviceId ? null : pending));
        });
    },
    [pendingSwitch?.fromDeviceId, pendingSwitch?.toDeviceId, savedDevices.selectedDeviceId, switchSavedDevice],
  );

  const pickerSelectedDeviceId = pendingSwitch?.toDeviceId ?? savedDevices.selectedDeviceId;

  const statusTail = (
    <>
      {mirror.anyLive || mirror.videoReconnecting ? (
        <>
          <LiveMarkIcon
            className={cn("h-3.5 w-3.5 shrink-0", mirror.videoReconnecting ? "text-warning" : "text-success")}
            aria-hidden
            data-testid="unified-health-badge-live"
            data-live-stream={mirror.videoReconnecting ? "video-reconnecting" : mirror.videoLive ? "video" : "audio"}
          />
          <span className="shrink-0 whitespace-pre" aria-hidden="true">
            {" "}
          </span>
        </>
      ) : null}
      {connectivity === "SID Player" ? null : (
        <HealthStateShape
          state={shapeState}
          className={showShortDeviceLabel ? "text-[12.8px]" : "text-[1rem]"}
          overlayCritical
        />
      )}
      {badgeText.countLabel ? (
        <>
          <span className="shrink-0 whitespace-pre" aria-hidden="true">
            {" "}
          </span>
          <span
            className={cn("shrink-0 text-xs font-semibold !leading-none", glyphColor)}
            data-overlay-critical="badge"
          >
            {badgeText.countLabel}
          </span>
        </>
      ) : null}
      {badgeText.trailingLabel ? (
        <>
          <span className="app-chrome-badge-status shrink-0 whitespace-pre" aria-hidden="true">
            {" "}
          </span>
          {/*
                  Dropped on a narrow header, like the host above it. "UNHEALTHY" is nine wide
                  letters and it is the third thing saying the same as the glyph's colour and the
                  problem count beside it, so on a phone it spends the page title's width to repeat
                  what is already on screen. Hidden in CSS (`app-chrome-badge-status`) rather than
                  by asking for the compact contract, so the model still describes what the badge
                  means and the header decides what it has room to draw.
                */}
          <span
            className="app-chrome-badge-status truncate text-xs font-semibold text-foreground"
            data-overlay-critical="badge"
          >
            {badgeText.trailingLabel}
          </span>
        </>
      ) : null}
    </>
  );

  return (
    <>
      <button
        ref={badgeRef}
        type="button"
        role="button"
        aria-label={
          mirror.videoReconnecting
            ? `${ariaLabel}, video lost, reconnecting`
            : mirror.anyLive
              ? `${ariaLabel}, Live View on`
              : ariaLabel
        }
        data-guidance-label={guidanceLabel}
        data-testid="unified-health-badge"
        data-diagnostics-open-trigger="true"
        data-connection-state={rawConnectionState}
        data-health-state={state}
        data-connectivity-state={connectivity}
        data-connected-device={
          connectivity === "Online" || connectivity === "Checking" ? (connectedDeviceLabel ?? null) : null
        }
        onPointerDown={handlePointerDown}
        onPointerUp={clearLongPress}
        onPointerLeave={clearLongPress}
        onPointerCancel={clearLongPress}
        onContextMenu={(event) => {
          event.preventDefault();
          openSwitchPicker();
        }}
        onClick={handleClick}
        className={cn(
          "app-chrome-badge inline-flex shrink min-w-0 select-none items-center overflow-hidden rounded-md bg-transparent px-0 py-0 touch-none",
          // 44px on every profile. A pseudo-element was tried here to keep the pressable area while
          // letting the header be shorter, but the box a finger and an automated reach check both
          // measure is this one, so the floor has to be real rather than implied.
          "min-h-[44px]",
          // Compact shows the status glyph alone, which without a floor drew a 33px-wide target, and
          // every profile shows it alone while offline (42px on a phone). The floor still lets a long
          // host name truncate instead of pushing the title out.
          profile === "compact" ? "min-w-[44px] justify-center max-w-[min(48vw,12rem)]" : "min-w-[44px] max-w-full",
          "text-foreground transition-opacity hover:opacity-90 active:opacity-80",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-0",
          className,
        )}
        style={{ WebkitTouchCallout: "none" }}
      >
        <span
          className={cn(
            "app-chrome-badge-surface inline-flex min-w-0 max-w-full select-none items-center overflow-hidden rounded-md",
            showShortDeviceLabel ? "px-0 py-0.5" : "px-2 py-[0.3rem]",
          )}
          aria-hidden="true"
        >
          {showShortDeviceLabel ? (
            // Two lines when the badge names the device: the name keeps the badge's whole width, and the
            // Live View mark and the health glyph sit under it instead of taking width from it.
            <span
              className="flex min-w-0 max-w-full select-none flex-col items-center whitespace-nowrap leading-none"
              data-testid="unified-health-badge-stacked"
            >
              <span
                className="min-w-0 max-w-full truncate pb-[0.2em] text-xs font-semibold !leading-none text-foreground"
                data-overlay-critical="badge"
                data-testid="unified-health-badge-device"
              >
                {targetDevice.shortLabel}
              </span>
              <span className="inline-flex max-w-full items-center overflow-hidden">{statusTail}</span>
            </span>
          ) : (
            <span className="inline-flex min-w-0 max-w-full select-none items-center overflow-hidden whitespace-nowrap leading-none">
              {/*
              The host name is dropped on a narrow screen. At 320 px it took 154 px — 48% of the
              header — to render "192.168.1.148" truncated to "192.168.1…", which names nothing. The
              glyph is what this badge is for, and the host is on Home's system row and in Settings
              for anyone who wants it.

              The threshold is viewport width rather than display profile, because what decides
              whether the host fits is how many pixels the header has to share between the page
              title, the host and the status word. A 393 px phone is on the medium profile and drew
              all three truncated at once — "SETTIN…", "192.168.1.…", "HEALT…". Hidden in CSS
              (`app-chrome-badge-host`) so the breakpoint lives beside the other header rules
              instead of being duplicated as a width listener here.
            */}
              {narrowHeader && (connectivity === "Demo" || connectivity === "SID Player") ? (
                // Not a host name, so not dropped with one: on a narrow screen this word is the only
                // sign that nothing real is connected.
                <>
                  <span
                    className="shrink-0 text-xs font-semibold text-foreground"
                    data-overlay-critical="badge"
                    data-testid="unified-health-badge-demo"
                  >
                    {badgeText.leadingLabel}
                  </span>
                  <span className="shrink-0 whitespace-pre" aria-hidden="true">
                    {" "}
                  </span>
                </>
              ) : null}
              {narrowHeader ? null : (
                <>
                  <span
                    className="app-chrome-badge-host truncate text-xs font-semibold text-foreground"
                    data-overlay-critical="badge"
                  >
                    {badgeText.leadingLabel}
                  </span>
                  <span className="app-chrome-badge-host shrink-0 whitespace-pre" aria-hidden="true">
                    {" "}
                  </span>
                </>
              )}
              {statusTail}
            </span>
          )}
        </span>
      </button>
      {narrowHeader && connectedAnnouncement && typeof document !== "undefined"
        ? // The header is its own containing block for fixed elements, so the note is placed from the body, below
          // the header height of the page on screen, which its tab slot holds.
          createPortal(
            <span
              role="status"
              className="pointer-events-none fixed right-2 z-[60] max-w-[calc(100vw-1rem)] truncate rounded-md border border-border bg-background px-3 py-2 text-sm font-semibold text-foreground shadow-[var(--interstitial-shadow)]"
              style={{ top: `calc(var(--safe-area-inset-top, 0px) + ${resolveAppBarHeightPx()}px)` }}
              data-testid="unified-health-badge-announcement"
            >
              Connected to {connectedAnnouncement}
            </span>,
            document.body,
          )
        : null}

      <AppSheet open={pickerOpen} onOpenChange={handlePickerOpenChange}>
        <AppSheetContent className="overflow-hidden p-0 sm:w-[min(100vw-2rem,42rem)]" data-testid="switch-device-sheet">
          <AppSheetHeader>
            <AppSheetTitle>Switch device</AppSheetTitle>
            <AppSheetDescription>
              Choose a saved device. Checks refresh automatically every 10s while open.
            </AppSheetDescription>
          </AppSheetHeader>
          <AppSheetBody className="space-y-3 px-4 py-4 sm:px-5">
            <BadgeExplanation />
            {savedDevices.devices.map((device) => {
              const verified = savedDevices.verifiedByDeviceId[device.id] ?? null;
              const isSelected = device.id === pickerSelectedDeviceId;
              const isPendingTarget = pendingSwitch?.toDeviceId === device.id;
              const healthSnapshot = healthByDeviceId[device.id];
              const status = isPendingTarget
                ? "verifying"
                : (resolveDeviceSwitchStatusFromHealth(healthSnapshot) ?? getSavedDeviceSwitchStatus(device.id));
              const statusLabel = resolvePickerStatusLabel(status, isSelected);
              const statusBadge = (
                <PickerHealthStatusBadge snapshot={healthSnapshot} testId={`switch-device-status-${device.id}`} />
              );
              const statusSummary = (
                <span className="text-xs text-muted-foreground">
                  {resolveDeviceHealthSummary(healthSnapshot, totalProbeCount, statusLabel, device, isSelected)}
                </span>
              );
              const isExpanded = expandedDeviceIdSet.has(device.id);
              const sameDeviceNote = describeSameDeviceEntry(device.id, savedDevices);

              return (
                <div
                  key={device.id}
                  className={cn(
                    "rounded-lg border border-border/70 bg-background",
                    isSelected ? "border-primary/60 bg-primary/10 ring-1 ring-primary/35" : "bg-background",
                  )}
                  data-selected={isSelected ? "true" : "false"}
                >
                  <div className="flex items-start gap-2 px-2 py-2">
                    <button
                      type="button"
                      className={cn(
                        "flex min-w-0 flex-1 rounded-md px-1 py-1 text-left transition-colors",
                        isSelected ? "hover:bg-primary/15" : "hover:bg-muted/40",
                        pickerBadgeOwnLine ? "flex-col items-stretch gap-2" : "items-start justify-between gap-3",
                      )}
                      onClick={() => {
                        void handleSwitchDevice(device.id);
                      }}
                      data-testid={`switch-device-row-${device.id}`}
                      data-badge-layout={pickerBadgeOwnLine ? "stacked" : "inline"}
                      aria-current={isSelected ? "true" : undefined}
                    >
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="min-w-0 break-words text-sm font-medium text-foreground">
                            {buildSavedDevicePrimaryLabel(device, verified)}
                          </span>
                          {pickerBadgeOwnLine ? statusBadge : null}
                        </span>
                        <span className="mt-1 block">{statusSummary}</span>
                        {sameDeviceNote ? (
                          <span
                            className="mt-1 block text-xs text-muted-foreground"
                            data-testid={`switch-device-same-as-${device.id}`}
                          >
                            {sameDeviceNote}
                          </span>
                        ) : null}
                      </span>
                      {pickerBadgeOwnLine ? null : statusBadge}
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 shrink-0 self-start p-0 text-muted-foreground hover:text-foreground"
                      data-testid={`switch-device-expand-${device.id}`}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? "Collapse device health detail" : "Expand device health detail"}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        toggleDeviceDetails(device.id);
                      }}
                    >
                      {isExpanded ? (
                        <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                      )}
                    </Button>
                  </div>
                  {isExpanded ? (
                    <div className="border-t border-border/70 px-2 pb-2 pt-1">
                      <HealthCheckDetailView
                        result={healthSnapshot?.latestResult ?? null}
                        liveProbes={healthSnapshot?.liveProbes ?? null}
                        isRunning={healthSnapshot?.running}
                        probeStates={healthSnapshot?.probeStates}
                        title="Device health detail"
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </AppSheetBody>
        </AppSheetContent>
      </AppSheet>
    </>
  );
}
