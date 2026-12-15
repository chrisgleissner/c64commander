/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { requestDeviceSwitcherOpen, subscribeDeviceSwitcherOpen } from "@/lib/input/keypadCommands";
import { ScreenActivityProvider } from "@/hooks/useScreenActivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONNECTED_DEVICE_ANNOUNCEMENT_MS,
  UnifiedHealthBadge,
  forgetConnectedDeviceAnnouncementForTests,
} from "@/components/UnifiedHealthBadge";
import { SAVED_DEVICE_SWITCH_SUPERSEDED } from "@/lib/savedDevices/savedDeviceSwitchOutcome";
import { guidanceLabelFor } from "@/lib/input/guidance";
import { subscribeModeDialog, type ModeDialogKind } from "@/lib/appMode/modeDialogRequests";
import { saveStartupModeByUser } from "@/lib/appMode/appModeStore";
import { BADGE_EXPLANATION } from "@/lib/connection/connectionHelpMessages";

const mockUseSavedDeviceHealthChecks = vi.fn();
const mockToast = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ toast: mockToast }));

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const mockState = vi.hoisted(() => ({
  healthState: {
    state: "Degraded" as const,
    connectivity: "Online" as const,
    connectedDeviceLabel: "C64U",
    problemCount: 3,
    host: "c64u",
    contributors: {
      App: { state: "Idle" as const, problemCount: 0, totalOperations: 0, failedOperations: 0 },
      REST: { state: "Degraded" as const, problemCount: 3, totalOperations: 10, failedOperations: 3 },
      FTP: { state: "Idle" as const, problemCount: 0, totalOperations: 0, failedOperations: 0 },
    },
    lastRestActivity: null,
    lastFtpActivity: null,
    primaryProblem: null,
  },
  currentProfile: "compact",
  connectionStatus: {
    state: "REAL_CONNECTED",
    deviceInfo: { product: "C64 Ultimate", errors: [] as string[] },
  },
  savedDevices: {
    devices: [
      {
        id: "device-office",
        name: "Office U64",
        host: "c64u",
        httpPort: 80,
        ftpPort: 21,
        telnetPort: 23,
        hasPassword: false,
        lastKnownProduct: "U64",
        lastKnownHostname: "office-u64",
        lastKnownUniqueId: "UID-OFFICE",
      },
      {
        id: "device-backup",
        name: "Backup Lab",
        host: "backup-c64",
        httpPort: 8080,
        ftpPort: 2021,
        telnetPort: 2323,
        hasPassword: false,
        lastKnownProduct: "U64E",
        lastKnownHostname: "backup-lab",
        lastKnownUniqueId: "UID-BACKUP",
      },
    ],
    selectedDeviceId: "device-office",
    verifiedByDeviceId: {
      "device-office": {
        product: "U64",
        hostname: "office-u64",
        unique_id: "UID-OFFICE",
      },
      "device-backup": {
        product: "U64E",
        hostname: "backup-lab",
        unique_id: "UID-BACKUP",
      },
    },
    switchSummaryByDeviceId: {},
    summaryOrder: [],
  },
  switchStatuses: {
    "device-office": "connected",
    "device-backup": "last-known",
  } as Record<string, "connected" | "verifying" | "offline" | "mismatch" | "last-known">,
  switchSavedDevice: vi.fn(),
  requestDiagnosticsOpen: vi.fn(),
  savedDeviceHealthChecks: {
    byDeviceId: {
      "device-office": {
        running: false,
        latestResult: {
          runId: "hcr-0001",
          startTimestamp: "2026-01-01T12:00:00.000Z",
          endTimestamp: "2026-01-01T12:00:01.000Z",
          totalDurationMs: 1000,
          overallHealth: "Healthy",
          connectivity: "Online",
          probes: {
            REST: { probe: "REST", outcome: "Success", durationMs: 100, reason: null, startMs: 1 },
            FTP: { probe: "FTP", outcome: "Success", durationMs: 100, reason: null, startMs: 2 },
            TELNET: { probe: "TELNET", outcome: "Success", durationMs: 100, reason: null, startMs: 3 },
            CONFIG: { probe: "CONFIG", outcome: "Skipped", durationMs: null, reason: "Passive", startMs: 4 },
            RASTER: { probe: "RASTER", outcome: "Success", durationMs: 100, reason: null, startMs: 5 },
            JIFFY: { probe: "JIFFY", outcome: "Success", durationMs: 100, reason: null, startMs: 6 },
          },
          latency: { p50: 100, p90: 100, p99: 100 },
          deviceInfo: {
            firmware: "3.11",
            fpga: "1.42",
            core: "C64",
            uptimeSeconds: 256,
            product: "Ultimate 64 Elite",
          },
        },
        liveProbes: null,
        probeStates: {
          REST: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
          FTP: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
          TELNET: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
          CONFIG: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
          RASTER: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
          JIFFY: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
        },
        lastStartedAt: "2026-01-01T12:00:00.000Z",
        lastCompletedAt: "2026-01-01T12:00:01.000Z",
        error: null,
      },
      "device-backup": {
        running: true,
        latestResult: null,
        liveProbes: {
          REST: { probe: "REST", outcome: "Success", durationMs: 80, reason: null, startMs: 1 },
          FTP: { probe: "FTP", outcome: "Success", durationMs: 50, reason: null, startMs: 2 },
        },
        probeStates: {
          REST: {
            state: "SUCCESS",
            outcome: "Success",
            startedAt: "2026-01-01T12:00:00.000Z",
            endedAt: "2026-01-01T12:00:00.080Z",
            durationMs: 80,
            reason: null,
          },
          FTP: {
            state: "SUCCESS",
            outcome: "Success",
            startedAt: "2026-01-01T12:00:00.081Z",
            endedAt: "2026-01-01T12:00:00.130Z",
            durationMs: 50,
            reason: null,
          },
          TELNET: {
            state: "RUNNING",
            outcome: null,
            startedAt: "2026-01-01T12:00:00.131Z",
            endedAt: null,
            durationMs: null,
            reason: null,
          },
          CONFIG: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
          RASTER: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
          JIFFY: { state: "PENDING", outcome: null, startedAt: null, endedAt: null, durationMs: null, reason: null },
        },
        lastStartedAt: "2026-01-01T12:00:00.000Z",
        lastCompletedAt: null,
        error: null,
      },
    },
    cycle: {
      running: true,
      lastStartedAt: "2026-01-01T12:00:00.000Z",
      lastCompletedAt: "2026-01-01T11:59:50.000Z",
    },
    refreshAll: vi.fn(),
    totalProbeCount: 6,
  },
}));

const mirrorState = vi.hoisted(() => ({ current: { anyLive: false, videoLive: false } }));
vi.mock("@/hooks/useAvMirror", () => ({ useAvMirror: () => mirrorState.current }));

vi.mock("@/hooks/useHealthState", () => ({
  useHealthState: () => mockState.healthState,
}));

vi.mock("@/hooks/useDisplayProfile", () => ({
  useDisplayProfile: () => ({ profile: mockState.currentProfile }),
}));

vi.mock("@/hooks/useC64Connection", () => ({
  useC64Connection: () => ({
    status: mockState.connectionStatus,
  }),
}));

vi.mock("@/hooks/useSavedDevices", () => ({
  useSavedDevices: () => mockState.savedDevices,
}));

vi.mock("@/hooks/useSavedDeviceSwitching", () => ({
  useSavedDeviceSwitching: () => mockState.switchSavedDevice,
}));

vi.mock("@/lib/savedDevices/store", () => ({
  buildSavedDevicePrimaryLabel: (device: { name: string }) => device.name,
  getSavedDeviceSwitchSummary: (deviceId: string) => mockState.savedDevices.switchSummaryByDeviceId[deviceId] ?? null,
  getSavedDeviceSwitchStatus: (deviceId: string) =>
    mockState.switchStatuses[deviceId] ??
    (deviceId === mockState.savedDevices.selectedDeviceId ? "connected" : "last-known"),
  getSelectedSavedDevice: () =>
    mockState.savedDevices.devices.find((device) => device.id === mockState.savedDevices.selectedDeviceId) ?? null,
  getSelectedSavedDeviceProductFamilySync: () =>
    mockState.savedDevices.devices.find((device) => device.id === mockState.savedDevices.selectedDeviceId)
      ?.lastKnownProduct ?? null,
  getSelectedSavedDeviceFirmwareSync: () =>
    mockState.savedDevices.devices.find((device) => device.id === mockState.savedDevices.selectedDeviceId)
      ?.lastKnownFirmware ?? null,
}));

vi.mock("@/hooks/useSavedDeviceHealthChecks", () => ({
  useSavedDeviceHealthChecks: (...args: unknown[]) => {
    mockUseSavedDeviceHealthChecks(...args);
    return mockState.savedDeviceHealthChecks;
  },
}));

vi.mock("@/lib/diagnostics/diagnosticsOverlay", () => ({
  requestDiagnosticsOpen: mockState.requestDiagnosticsOpen,
}));

const defaultSavedDeviceHealthByDeviceId = structuredClone(mockState.savedDeviceHealthChecks.byDeviceId);

describe("UnifiedHealthBadge", () => {
  beforeEach(() => {
    subscribeDeviceSwitcherOpen(() => {})();
    forgetConnectedDeviceAnnouncementForTests();
    mockState.currentProfile = "compact";
    (mockState.healthState as { state: string }).state = "Degraded";
    (mockState.healthState as { connectivity: string }).connectivity = "Online";
    mockState.healthState.connectedDeviceLabel = "C64U";
    mockState.healthState.problemCount = 3;
    mockState.connectionStatus.state = "REAL_CONNECTED";
    mockState.connectionStatus.deviceInfo = { product: "C64 Ultimate", errors: [] };
    mockState.savedDevices.selectedDeviceId = "device-office";
    mockState.switchStatuses = {
      "device-office": "connected",
      "device-backup": "last-known",
    };
    mockState.switchSavedDevice.mockReset();
    mockState.requestDiagnosticsOpen.mockReset();
    mockState.savedDeviceHealthChecks.refreshAll.mockReset();
    mockState.savedDeviceHealthChecks.byDeviceId = structuredClone(defaultSavedDeviceHealthByDeviceId);
    mockUseSavedDeviceHealthChecks.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("says DEMO on the compact profile in Demo Mode, where the host name is left out", () => {
    (mockState.healthState as { state: string }).state = "Idle";
    (mockState.healthState as { connectivity: string }).connectivity = "Demo";
    mockState.healthState.problemCount = 0;

    render(<UnifiedHealthBadge />);

    expect(screen.getByTestId("unified-health-badge-demo")).toHaveTextContent("DEMO");
  });

  describe("in SID Player", () => {
    beforeEach(() => {
      saveStartupModeByUser("sid-player");
      (mockState.healthState as { state: string }).state = "Idle";
      (mockState.healthState as { connectivity: string }).connectivity = "SID Player";
      mockState.healthState.problemCount = 0;
      mockState.connectionStatus.state = "OFFLINE_NO_DEMO";
    });

    afterEach(() => {
      saveStartupModeByUser("default");
    });

    it("SPM-ERR-02 the badge reads SID Player without a severity glyph and offers no device switcher", () => {
      render(<UnifiedHealthBadge />);
      const badge = screen.getByTestId("unified-health-badge");

      expect(screen.getByTestId("unified-health-badge-demo")).toHaveTextContent("SID Player");
      expect(badge).toHaveAttribute("aria-label", "SID Player");
      expect(badge).toHaveAttribute("data-connectivity-state", "SID Player");
      expect(badge.querySelector("[data-health-shape]")).toBeNull();

      vi.useFakeTimers();
      fireEvent.pointerDown(badge, { pointerType: "touch" });
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.queryByTestId("saved-device-switch-dialog")).toBeNull();
      expect(document.querySelector("[role='dialog']")).toBeNull();
    });

    it("SPM-ERR-02 the badge reads SID Player and a tap opens the mode sheet, not Diagnostics", () => {
      const seen: ModeDialogKind[] = [];
      const unsubscribe = subscribeModeDialog((kind) => seen.push(kind));
      render(<UnifiedHealthBadge />);

      fireEvent.click(screen.getByTestId("unified-health-badge"));
      unsubscribe();
      expect(seen).toEqual(["sheet"]);
      expect(mockState.requestDiagnosticsOpen).not.toHaveBeenCalled();
    });

    it("SPM-NET-02 SID Player runs no saved-device health check even with several saved devices", () => {
      render(<UnifiedHealthBadge />);

      expect(mockUseSavedDeviceHealthChecks).toHaveBeenCalled();
      for (const call of mockUseSavedDeviceHealthChecks.mock.calls) {
        expect(call[1]).toBe(false);
      }
    });

    it("SPM-NET-02 the same two saved devices are health-checked in Full App", () => {
      saveStartupModeByUser("default");
      (mockState.healthState as { connectivity: string }).connectivity = "Offline";
      render(<UnifiedHealthBadge />);

      expect(mockUseSavedDeviceHealthChecks.mock.calls.some((call) => call[1] === true)).toBe(true);
    });
  });

  it("shows no host label on the compact profile while connected to a real device", () => {
    render(<UnifiedHealthBadge />);

    expect(screen.queryByTestId("unified-health-badge-demo")).toBeNull();
    expect(screen.getByTestId("unified-health-badge").textContent).not.toContain("C64U");
  });

  it("gives the keypad guidance bar a short name: the device and its state, not the full sentence", () => {
    render(<UnifiedHealthBadge />);
    const badge = screen.getByTestId("unified-health-badge");

    const short = badge.getAttribute("data-guidance-label") ?? "";
    expect(short.length).toBeGreaterThan(0);
    expect(short.length).toBeLessThan(badge.getAttribute("aria-label")!.length);
    expect(guidanceLabelFor(badge)).toBe(short);
  });

  describe("Live View in the badge", () => {
    afterEach(() => {
      mirrorState.current = { anyLive: false, videoLive: false };
    });

    it("carries a picture mark and says Live View is on while the picture streams", () => {
      mirrorState.current = { anyLive: true, videoLive: true };
      render(<UnifiedHealthBadge />);

      const badge = screen.getByTestId("unified-health-badge");
      expect(screen.getByTestId("unified-health-badge-live")).toHaveAttribute("data-live-stream", "video");
      expect(badge.getAttribute("aria-label")).toMatch(/, Live View on$/);
    });

    it("keeps the picture mark, in the warning color, while a lost video stream is being restarted", () => {
      mirrorState.current = { anyLive: false, videoLive: false, videoReconnecting: true };
      render(<UnifiedHealthBadge />);

      const mark = screen.getByTestId("unified-health-badge-live");
      expect(mark).toHaveAttribute("data-live-stream", "video-reconnecting");
      expect(mark).toHaveClass("text-warning");
      expect(screen.getByTestId("unified-health-badge").getAttribute("aria-label")).toMatch(
        /, video lost, reconnecting$/,
      );
    });

    it("carries a sound mark while only the sound streams", () => {
      mirrorState.current = { anyLive: true, videoLive: false };
      render(<UnifiedHealthBadge />);

      expect(screen.getByTestId("unified-health-badge-live")).toHaveAttribute("data-live-stream", "audio");
    });

    it("has no mark and no Live View wording while nothing streams", () => {
      render(<UnifiedHealthBadge />);

      expect(screen.queryByTestId("unified-health-badge-live")).toBeNull();
      expect(screen.getByTestId("unified-health-badge").getAttribute("aria-label")).not.toMatch(/Live View/);
    });

    it("puts a named device on its own line, above the Live View mark", () => {
      mockState.currentProfile = "compact";
      mirrorState.current = { anyLive: true, videoLive: true };
      render(<UnifiedHealthBadge />);

      const stacked = screen.getByTestId("unified-health-badge-stacked");
      const name = screen.getByTestId("unified-health-badge-device");
      expect(stacked.firstElementChild).toBe(name);
      expect(name).toHaveTextContent("Office U64");
      expect(name.nextElementSibling).toContainElement(screen.getByTestId("unified-health-badge-live"));
    });
  });

  describe("naming the device on a phone", () => {
    it("names the device by its short label when more than one device is saved", () => {
      mockState.currentProfile = "compact";
      render(<UnifiedHealthBadge />);

      expect(screen.getByTestId("unified-health-badge-device")).toHaveTextContent("Office U64");
    });

    it("leaves the name out for a user with one device, who has nothing to tell it apart from", () => {
      mockState.currentProfile = "compact";
      const saved = mockState.savedDevices as { devices: unknown[]; hasEverHadMultipleDevices?: boolean };
      const devices = saved.devices;
      saved.devices = devices.slice(0, 1);
      saved.hasEverHadMultipleDevices = false;
      try {
        render(<UnifiedHealthBadge />);
        expect(screen.queryByTestId("unified-health-badge-device")).toBeNull();
      } finally {
        saved.devices = devices;
      }
    });

    it("says which device it connected to for a few seconds, then stops", () => {
      vi.useFakeTimers();
      mockState.currentProfile = "compact";
      render(<UnifiedHealthBadge />);

      expect(screen.getByTestId("unified-health-badge-announcement")).toHaveTextContent("Connected to Office U64");
      act(() => {
        vi.advanceTimersByTime(CONNECTED_DEVICE_ANNOUNCEMENT_MS + 1);
      });
      expect(screen.queryByTestId("unified-health-badge-announcement")).toBeNull();
    });

    it("does not say it again when another page mounts its own badge for the same connection", () => {
      vi.useFakeTimers();
      mockState.currentProfile = "compact";
      const firstPage = render(<UnifiedHealthBadge />);
      expect(screen.getByTestId("unified-health-badge-announcement")).toBeInTheDocument();
      firstPage.unmount();

      render(<UnifiedHealthBadge />);

      expect(screen.queryByTestId("unified-health-badge-announcement")).toBeNull();
    });

    it("says it once, under the badge of the page on screen, when kept pages hold badges of their own", () => {
      vi.useFakeTimers();
      mockState.currentProfile = "compact";
      const pages = (shown: "first" | "second") => (
        <>
          <ScreenActivityProvider active={shown === "first"}>
            <UnifiedHealthBadge />
          </ScreenActivityProvider>
          <ScreenActivityProvider active={shown === "second"}>
            <UnifiedHealthBadge />
          </ScreenActivityProvider>
        </>
      );
      const view = render(pages("second"));

      expect(screen.getAllByTestId("unified-health-badge-announcement")).toHaveLength(1);

      view.rerender(pages("first"));
      expect(screen.queryByTestId("unified-health-badge-announcement")).toBeNull();
      view.rerender(pages("second"));
      expect(screen.queryByTestId("unified-health-badge-announcement")).toBeNull();
    });

    it("says so again after a switch to another device", () => {
      vi.useFakeTimers();
      mockState.currentProfile = "compact";
      const view = render(<UnifiedHealthBadge />);
      act(() => {
        vi.advanceTimersByTime(CONNECTED_DEVICE_ANNOUNCEMENT_MS + 1);
      });

      mockState.savedDevices.selectedDeviceId = "device-backup";
      view.rerender(<UnifiedHealthBadge />);

      expect(screen.getByTestId("unified-health-badge-announcement")).toHaveTextContent("Connected to Backup Lab");
    });
  });

  it("renders capped counts exactly once on compact and medium profiles", () => {
    mockState.healthState.problemCount = 1000;

    for (const profile of ["compact", "medium"] as const) {
      mockState.currentProfile = profile;
      const { unmount } = render(<UnifiedHealthBadge />);
      const badge = screen.getByTestId("unified-health-badge");
      const textContent = badge.textContent ?? "";

      expect(textContent).toContain("999+");
      // Compact drops the host label: at 320 px it took 48% of the header to render a truncated IP.
      // With two devices saved it names the device by its short label instead. The shape is an
      // <svg>, so it is asserted as an element rather than as a character between the two labels.
      expect(textContent).toMatch(profile === "compact" ? /^\s*Office U64\s+999\+/ : /C64U\s+999\+/);
      expect(badge.querySelector("svg[data-health-shape]")).not.toBeNull();
      expect(textContent).not.toContain("1000");
      expect(textContent.match(/999\+/g)).toHaveLength(1);

      unmount();
    }
  });

  it("keeps the 44px touch target on the smallest screen, where the badge is a lone glyph", () => {
    // Compact renders the glyph alone. An earlier attempt delivered the pressable area with an
    // absolutely-positioned pseudo-element so the header could be shorter; that is not a target —
    // the box a finger lands on, and the box any reach check measures, is the element's own.
    mockState.currentProfile = "compact";
    mockState.healthState.problemCount = 0;
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge.className).toContain("min-h-[44px]");
    expect(badge.className).toContain("min-w-[44px]");
  });

  it("drops the host label on the smallest screen, keeping the health shape", () => {
    mockState.healthState.problemCount = 0;
    mockState.currentProfile = "medium";
    const medium = render(<UnifiedHealthBadge />);
    expect(screen.getByTestId("unified-health-badge").textContent ?? "").toContain("C64U");
    medium.unmount();

    mockState.currentProfile = "compact";
    render(<UnifiedHealthBadge />);
    const badge = screen.getByTestId("unified-health-badge");
    expect(badge.textContent ?? "").not.toContain("C64U");
    // The shape is what is left, and it is drawn rather than typed, so it is an element to find
    // rather than a character in the text.
    expect(badge.querySelector("svg[data-health-shape]")).not.toBeNull();
  });

  it("renders the expanded problem suffix without a separate count span", () => {
    mockState.currentProfile = "expanded";
    mockState.healthState.problemCount = 12;
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    const textContent = badge.textContent ?? "";

    expect(textContent).toContain("Degraded · 12 problems");
    expect(textContent.match(/12/g)).toHaveLength(1);
    expect(badge.querySelectorAll('[data-overlay-critical="badge"]')).toHaveLength(3);
  });

  it("keeps connectivity text neutral while the health signal stays colored", () => {
    mockState.currentProfile = "medium";
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    const spans = badge.querySelectorAll('[data-overlay-critical="badge"]');

    // The shape is an <svg>, whose `className` is an SVGAnimatedString rather than a string.
    const classOf = (element: Element | undefined) => element?.getAttribute("class") ?? "";

    expect(classOf(spans[0])).toContain("text-foreground");
    expect(classOf(spans[1])).toContain("text-warning");
    expect(spans[1]?.tagName.toLowerCase()).toBe("svg");
    expect(classOf(spans[2])).toContain("text-warning");
    expect(classOf(spans[3])).toContain("text-foreground");
  });

  it("keeps nowrap and overflow containment classes on the badge", () => {
    mockState.currentProfile = "medium";
    mockState.healthState.problemCount = 1808;
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge.className).toContain("min-w-[44px]");
    expect(badge.className).toContain("max-w-full");
    expect(badge.className).toContain("overflow-hidden");
    expect(badge.querySelectorAll('[data-overlay-critical="badge"]')).toHaveLength(4);
    expect(badge.querySelector(".app-chrome-badge-surface")?.className).toContain("py-[0.3rem]");
    expect(badge.querySelector(".app-chrome-badge-surface span")?.className).toContain("whitespace-nowrap");
    expect(badge.querySelector('[data-overlay-critical="badge"]')?.className).toContain("truncate");
  });

  it("caps compact badge width so the app bar can shrink without overflowing", () => {
    mockState.currentProfile = "compact";
    mockState.healthState.connectedDeviceLabel = "Ultimate-64-Elite-Living-Room";
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");

    expect(badge.className).toContain("max-w-[min(48vw,12rem)]");
    expect(badge.className).toContain("shrink");
  });

  it("renders as a bordered chrome control while preserving the 44px hit target", () => {
    mockState.currentProfile = "medium";
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    const surface = badge.querySelector(".app-chrome-badge-surface");

    expect(badge.className).toContain("app-chrome-badge");
    expect(badge.className).toContain("bg-transparent");
    expect(badge.className).toContain("min-h-[44px]");
    expect(surface?.className).toContain("app-chrome-badge-surface");
    expect(surface?.className).toContain("px-2");
  });

  it("keeps the leading device label visible", () => {
    mockState.currentProfile = "medium";
    (mockState.healthState as { state: string }).state = "Healthy";
    mockState.healthState.problemCount = 0;
    mockState.healthState.connectedDeviceLabel = "U64E2";
    mockState.connectionStatus.deviceInfo = { product: "Ultimate 64-II", errors: [] };
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge).toHaveAttribute("data-connected-device", "U64E2");
    expect(badge.querySelectorAll('[data-overlay-critical="badge"]')[0]?.textContent).toBe("U64E2");
  });

  /**
   * The shape cannot leave its own box, whatever font the device has.
   *
   * Up to 0.10.0-rc2 the badge typed one of `●▲◆○◌` and scaled it — 1.42x for Healthy — to reach
   * the size the design asked for. Those scale factors were measured against one machine's
   * fallback font, because Inter, which the stack names first, ships none of the five characters.
   * On the font CI and the Android WebView fall back to, `●` fills its em box, so 1.42x of it
   * overflowed the badge row on every side, and the row clips its overflow: the healthy circle
   * shipped with its top and both sides sliced off. An SVG with a viewBox is the same size
   * everywhere and is drawn inside the box it is given, so no scale factor is needed and there is
   * nothing to clip.
   */
  it("draws each state as an SVG inside its own box rather than typing a character", () => {
    for (const [state, shapeSelector] of [
      ["Healthy", "circle[fill='currentColor']"],
      ["Degraded", "path"],
      ["Unhealthy", "path"],
      ["Idle", "circle[stroke='currentColor']"],
      ["Unavailable", "circle[stroke-dasharray]"],
    ] as const) {
      (mockState.healthState as { state: string }).state = state;
      mockState.currentProfile = "medium";
      const { unmount } = render(<UnifiedHealthBadge />);

      const shape = screen.getByTestId("unified-health-badge").querySelector("svg[data-health-shape]");
      expect(shape, state).not.toBeNull();
      expect(shape?.getAttribute("data-health-shape"), state).toBe(state);
      expect(shape?.getAttribute("viewBox"), state).toBe("0 0 24 24");
      expect(shape?.querySelector(shapeSelector), state).not.toBeNull();
      // No transform: a scaled element is what left the box, and its size is now the box's own.
      const shapeClass = shape?.getAttribute("class") ?? "";
      expect(shapeClass, state).not.toMatch(/\bscale-|\btranslate-y-/);
      expect(shapeClass, state).toContain("h-[1.25em]");

      unmount();
    }
  });

  it("keeps the badge data contract stable when online device labeling is unavailable", () => {
    mockState.currentProfile = "medium";
    (mockState.healthState as { state: string }).state = "Healthy";
    mockState.healthState.problemCount = 0;
    mockState.healthState.connectedDeviceLabel = null;
    mockState.connectionStatus.deviceInfo = { product: "Ultimate 64-II", errors: [] };
    render(<UnifiedHealthBadge />);

    expect(screen.getByTestId("unified-health-badge")).not.toHaveAttribute("data-connected-device");
  });

  // The health model has no trace evidence for an unreachable device and reports Idle; the badge
  // drew Idle's solid ring, which the Docs reserve for "not connected yet".
  it.each(["Offline", "Auth"])("draws the dotted ring the Docs describe for %s, not the Idle ring", (connectivity) => {
    (mockState.healthState as { connectivity: string }).connectivity = connectivity;
    (mockState.healthState as { state: string }).state = "Idle";
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge.querySelector("svg[data-health-shape]")).toHaveAttribute("data-health-shape", "Unavailable");
  });

  it("keeps naming the selected device while it is offline", () => {
    (mockState.healthState as { connectivity: string }).connectivity = "Offline";
    (mockState.healthState as { state: string }).state = "Idle";
    mockState.currentProfile = "compact";
    render(<UnifiedHealthBadge />);

    expect(screen.getByTestId("unified-health-badge-device")).toHaveTextContent("Office U64");
  });

  it("renders offline and not-yet-connected special copy unchanged", () => {
    (mockState.healthState as { connectivity: string }).connectivity = "Offline";
    (mockState.healthState as { state: string }).state = "Unavailable";
    mockState.currentProfile = "expanded";
    const { unmount } = render(<UnifiedHealthBadge />);

    // The words are text; the state is the shape between them, which is drawn, not typed.
    let badge = screen.getByTestId("unified-health-badge");
    expect(badge.textContent?.replace(/\s+/g, " ")).toBe("Offline Device not reachable");
    expect(badge.querySelector("svg[data-health-shape]")).toHaveAttribute("data-health-shape", "Unavailable");

    unmount();

    (mockState.healthState as { connectivity: string }).connectivity = "Not yet connected";
    (mockState.healthState as { state: string }).state = "Idle";
    mockState.currentProfile = "medium";
    render(<UnifiedHealthBadge />);

    badge = screen.getByTestId("unified-health-badge");
    expect(badge.textContent?.replace(/\s+/g, " ").trim()).toBe("Not connected");
    expect(badge.querySelector("svg[data-health-shape]")).toHaveAttribute("data-health-shape", "Idle");
  });

  it("clicking the badge calls requestDiagnosticsOpen with 'header'", () => {
    mockState.currentProfile = "compact";
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge).toHaveAttribute("data-diagnostics-open-trigger", "true");

    fireEvent.click(badge);

    expect(mockState.requestDiagnosticsOpen).toHaveBeenCalledWith("header");
  });

  it("adopts the selected saved-device healthy result instead of stale degraded top-level state", () => {
    mockState.currentProfile = "medium";
    (mockState.healthState as { state: string }).state = "Degraded";
    mockState.healthState.problemCount = 3;

    render(<UnifiedHealthBadge />);

    fireEvent.contextMenu(screen.getByTestId("unified-health-badge"));

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge).toHaveAttribute("data-health-state", "Healthy");
    expect(badge).toHaveAttribute("data-connectivity-state", "Online");
    expect(badge.textContent).toContain("Healthy");
  });

  it("keeps selected healthy evidence visible while a new saved-device cycle is checking", () => {
    mockState.currentProfile = "medium";
    (mockState.healthState as { state: string }).state = "Unhealthy";
    mockState.healthState.problemCount = 4;
    mockState.savedDeviceHealthChecks.byDeviceId["device-office"] = {
      ...mockState.savedDeviceHealthChecks.byDeviceId["device-office"],
      running: true,
    };

    render(<UnifiedHealthBadge />);

    fireEvent.contextMenu(screen.getByTestId("unified-health-badge"));

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge).toHaveAttribute("data-health-state", "Healthy");
    expect(badge).toHaveAttribute("data-connectivity-state", "Checking");
    expect(badge.textContent).toContain("Healthy");
  });

  it("lets the selected saved-device failure downgrade a stale healthy top-level badge", () => {
    mockState.currentProfile = "medium";
    (mockState.healthState as { state: string }).state = "Healthy";
    mockState.healthState.problemCount = 0;
    const healthyReference = mockState.savedDeviceHealthChecks.byDeviceId["device-office"].latestResult;
    mockState.savedDeviceHealthChecks.byDeviceId["device-office"] = {
      ...mockState.savedDeviceHealthChecks.byDeviceId["device-office"],
      running: false,
      latestResult: {
        ...healthyReference,
        runId: "hcr-office-failure",
        overallHealth: "Unhealthy",
        connectivity: "Offline",
        probes: {
          ...healthyReference.probes,
          REST: {
            ...healthyReference.probes.REST,
            outcome: "Fail",
            reason: "REST timeout",
          },
        },
      },
    };

    render(<UnifiedHealthBadge />);

    fireEvent.contextMenu(screen.getByTestId("unified-health-badge"));

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge).toHaveAttribute("data-health-state", "Unhealthy");
    expect(badge).toHaveAttribute("data-connectivity-state", "Offline");
  });

  it("ignores healthy evidence from a non-selected saved device", () => {
    mockState.currentProfile = "medium";
    (mockState.healthState as { state: string }).state = "Degraded";
    mockState.healthState.problemCount = 2;
    mockState.savedDevices.selectedDeviceId = "device-office";
    const healthyReference = mockState.savedDeviceHealthChecks.byDeviceId["device-office"].latestResult;
    mockState.savedDeviceHealthChecks.byDeviceId["device-office"] = {
      ...mockState.savedDeviceHealthChecks.byDeviceId["device-office"],
      latestResult: null,
      running: false,
    };
    mockState.savedDeviceHealthChecks.byDeviceId["device-backup"] = {
      ...mockState.savedDeviceHealthChecks.byDeviceId["device-backup"],
      running: false,
      latestResult: {
        ...healthyReference,
        runId: "hcr-backup-healthy",
        overallHealth: "Healthy",
        connectivity: "Online",
      },
    };

    render(<UnifiedHealthBadge />);

    fireEvent.contextMenu(screen.getByTestId("unified-health-badge"));

    const badge = screen.getByTestId("unified-health-badge");
    expect(badge).toHaveAttribute("data-health-state", "Degraded");
    expect(badge).toHaveAttribute("data-connectivity-state", "Online");
  });

  it("runs background health maintenance with the picker closed when more than one device is saved (HARD19-034)", () => {
    render(<UnifiedHealthBadge />);

    // D6: background maintenance is enabled (not gated on pickerOpen) so the
    // switch picker no longer opens cold. Context stays background-maintenance
    // while closed; the forced refreshAll is still reserved for picker-open.
    expect(mockUseSavedDeviceHealthChecks).toHaveBeenCalledWith(
      mockState.savedDevices.devices,
      true,
      expect.objectContaining({
        context: "background-maintenance",
        configPulsePolicy: "read-only",
      }),
      "device-office",
    );
    expect(mockState.savedDeviceHealthChecks.refreshAll).not.toHaveBeenCalled();
    expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
  });

  it("keeps background health maintenance disabled when only one device is saved (HARD19-034)", () => {
    const originalDevices = mockState.savedDevices.devices;
    mockState.savedDevices.devices = [originalDevices[0]];
    try {
      render(<UnifiedHealthBadge />);

      expect(mockUseSavedDeviceHealthChecks).toHaveBeenCalledWith(
        mockState.savedDevices.devices,
        false,
        expect.objectContaining({ context: "background-maintenance" }),
        "device-office",
      );
    } finally {
      mockState.savedDevices.devices = originalDevices;
    }
  });

  it("runs saved-device health checks only for the badge of the page on screen, and again when it is shown", () => {
    const { rerender } = render(
      <ScreenActivityProvider active={false}>
        <UnifiedHealthBadge />
      </ScreenActivityProvider>,
    );
    expect(mockUseSavedDeviceHealthChecks).toHaveBeenLastCalledWith(
      mockState.savedDevices.devices,
      false,
      expect.objectContaining({ context: "background-maintenance" }),
      "device-office",
    );

    rerender(
      <ScreenActivityProvider active>
        <UnifiedHealthBadge />
      </ScreenActivityProvider>,
    );
    expect(mockUseSavedDeviceHealthChecks).toHaveBeenLastCalledWith(
      mockState.savedDevices.devices,
      true,
      expect.objectContaining({ context: "background-maintenance" }),
      "device-office",
    );
  });

  it("says there is nothing to switch to when # is pressed with one saved device", () => {
    const originalDevices = mockState.savedDevices.devices;
    mockState.savedDevices.devices = [originalDevices[0]];
    mockToast.mockClear();
    try {
      render(<UnifiedHealthBadge />);

      act(() => requestDeviceSwitcherOpen());

      expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "No other device to switch to", alwaysVisible: true }),
      );
    } finally {
      mockState.savedDevices.devices = originalDevices;
    }
  });

  it("leaves # to the badge on the page in view, not one in a slot a swipe keeps mounted", () => {
    mockToast.mockClear();
    render(
      <div data-slot-active="false" inert="">
        <UnifiedHealthBadge />
      </div>,
    );

    act(() => requestDeviceSwitcherOpen());

    expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
  });

  it("still answers while a dialog has made the whole page layer inert, as the Quick menu does", () => {
    mockToast.mockClear();
    render(
      <div inert="">
        <div data-slot-active="true">
          <UnifiedHealthBadge />
        </div>
      </div>,
    );

    act(() => requestDeviceSwitcherOpen());

    expect(screen.getByTestId("switch-device-sheet")).toBeInTheDocument();
  });

  it("explains the badge colors at the top of the device picker", () => {
    render(<UnifiedHealthBadge />);

    act(() => requestDeviceSwitcherOpen());

    expect(within(screen.getByTestId("switch-device-sheet")).getByTestId("badge-explanation")).toHaveTextContent(
      BADGE_EXPLANATION,
    );
  });

  it("opens the switch picker when # is pressed with several saved devices", () => {
    mockToast.mockClear();
    render(<UnifiedHealthBadge />);

    act(() => requestDeviceSwitcherOpen());

    expect(screen.getByTestId("switch-device-sheet")).toBeVisible();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it("opens a queued switcher request when an inactive swipe preview becomes the active page", () => {
    const { rerender } = render(
      <ScreenActivityProvider active={false}>
        <UnifiedHealthBadge />
      </ScreenActivityProvider>,
    );
    act(() => requestDeviceSwitcherOpen());
    expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
    rerender(
      <ScreenActivityProvider active>
        <UnifiedHealthBadge />
      </ScreenActivityProvider>,
    );
    expect(screen.getByTestId("switch-device-sheet")).toBeVisible();
  });

  it("opens a switcher requested between the departing and arriving badge mounts", () => {
    act(() => requestDeviceSwitcherOpen());
    render(<UnifiedHealthBadge />);
    expect(screen.getByTestId("switch-device-sheet")).toBeVisible();
  });

  it("keeps an open request when its departing badge unmounts before rendering the picker", () => {
    const departing = render(<UnifiedHealthBadge />);
    act(() => {
      requestDeviceSwitcherOpen();
      departing.unmount();
    });
    render(<UnifiedHealthBadge />);
    expect(screen.getByTestId("switch-device-sheet")).toBeVisible();
  });

  it("leaves a request for the arriving page when the URL changes before the active slot marker", () => {
    const originalPath = window.location.pathname;
    window.history.replaceState({}, "", "/settings");
    try {
      const departing = render(
        <div data-slot-active="true" data-route-index="5">
          <UnifiedHealthBadge />
        </div>,
      );
      act(() => requestDeviceSwitcherOpen());
      expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
      departing.unmount();
      render(
        <div data-slot-active="true" data-route-index="4">
          <UnifiedHealthBadge />
        </div>,
      );
      expect(screen.getByTestId("switch-device-sheet")).toBeVisible();
    } finally {
      window.history.replaceState({}, "", originalPath);
    }
  });

  it("opens the switch picker on long press without also opening diagnostics", async () => {
    vi.useFakeTimers();
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    expect(screen.getByTestId("switch-device-sheet")).toBeVisible();

    fireEvent.pointerUp(badge);
    fireEvent.click(badge);

    expect(mockState.requestDiagnosticsOpen).not.toHaveBeenCalled();
  });

  it("preserves default mouse button behavior on pointer down while still suppressing touch long-press defaults", () => {
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    const mouseEvent = new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      pointerType: "mouse",
    });
    fireEvent(badge, mouseEvent);
    expect(mouseEvent.defaultPrevented).toBe(false);

    const touchEvent = new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      pointerType: "touch",
    });
    fireEvent(badge, touchEvent);
    expect(touchEvent.defaultPrevented).toBe(true);
  });

  it("suppresses the context-menu path and opens the switch picker instead of diagnostics", async () => {
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });

    fireEvent(badge, event);

    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(screen.getByTestId("switch-device-sheet")).toBeVisible();
    });
    expect(mockState.requestDiagnosticsOpen).not.toHaveBeenCalled();
  });

  it("marks the badge content as non-selectable for long-press gestures", () => {
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");

    expect(badge.className).toContain("select-none");
  });

  it("keeps the switcher hidden when only one saved device exists", async () => {
    vi.useFakeTimers();
    const originalDevices = mockState.savedDevices.devices;
    mockState.savedDevices.devices = [originalDevices[0]];

    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    expect(screen.queryByTestId("switch-device-sheet")).toBeNull();

    mockState.savedDevices.devices = originalDevices;
  });

  it("switches devices from the picker and closes the dialog", async () => {
    vi.useFakeTimers();
    mockState.switchSavedDevice.mockResolvedValueOnce(undefined);
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    fireEvent.click(screen.getByTestId("switch-device-row-device-backup"));
    expect(mockState.switchSavedDevice).toHaveBeenCalledWith("device-backup");

    vi.useRealTimers();
    await waitFor(() => {
      expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
    });
  });

  it("closes the switcher promptly while a newly tapped device continues verifying", async () => {
    vi.useFakeTimers();
    const switchDeferred = createDeferred<void>();
    mockState.switchSavedDevice.mockImplementationOnce(async (deviceId: string) => {
      mockState.savedDevices.selectedDeviceId = deviceId;
      mockState.switchStatuses[deviceId] = "offline";
      await switchDeferred.promise;
    });

    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    await act(async () => {
      fireEvent.click(screen.getByTestId("switch-device-row-device-backup"));
      await Promise.resolve();
    });

    expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
    expect(mockState.switchSavedDevice).toHaveBeenCalledWith("device-backup");

    await act(async () => {
      switchDeferred.resolve();
      await Promise.resolve();
    });
  });

  it("treats the tapped target as selected while switch verification is pending", async () => {
    vi.useFakeTimers();
    const switchDeferred = createDeferred<void>();
    mockState.switchSavedDevice.mockImplementationOnce(async (deviceId: string) => {
      mockState.savedDevices.selectedDeviceId = deviceId;
      await switchDeferred.promise;
    });

    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    await act(async () => {
      fireEvent.click(screen.getByTestId("switch-device-row-device-backup"));
      await Promise.resolve();
    });

    fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
    await act(() => vi.advanceTimersByTimeAsync(450));

    const selectedCard = screen.getByTestId("switch-device-row-device-backup").closest("[data-selected]");
    const previousCard = screen.getByTestId("switch-device-row-device-office").closest("[data-selected]");

    expect(selectedCard).toHaveAttribute("data-selected", "true");
    expect(previousCard).toHaveAttribute("data-selected", "false");

    await act(async () => {
      switchDeferred.resolve();
      await Promise.resolve();
    });
  });

  it("keeps the newest picked device pending when an earlier queued pick is superseded", async () => {
    vi.useFakeTimers();
    const originalDevices = mockState.savedDevices.devices;
    mockState.savedDevices.devices = [
      ...originalDevices,
      { ...originalDevices[1], id: "device-lab", name: "Lab", host: "lab-c64", lastKnownUniqueId: "UID-LAB" },
    ];
    const firstPick = createDeferred<unknown>();
    const secondPick = createDeferred<unknown>();
    mockState.switchSavedDevice
      .mockImplementationOnce(() => firstPick.promise)
      .mockImplementationOnce(() => secondPick.promise);

    render(<UnifiedHealthBadge />);
    const openPicker = async () => {
      fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
      await act(() => vi.advanceTimersByTimeAsync(450));
    };

    await openPicker();
    await act(async () => {
      fireEvent.click(screen.getByTestId("switch-device-row-device-backup"));
      await Promise.resolve();
    });
    await openPicker();
    await act(async () => {
      fireEvent.click(screen.getByTestId("switch-device-row-device-lab"));
      await Promise.resolve();
    });
    await act(async () => {
      firstPick.resolve(SAVED_DEVICE_SWITCH_SUPERSEDED);
      await Promise.resolve();
    });

    await openPicker();
    const labCard = screen.getByTestId("switch-device-row-device-lab").closest("[data-selected]");
    const officeCard = screen.getByTestId("switch-device-row-device-office").closest("[data-selected]");
    expect(labCard).toHaveAttribute("data-selected", "true");
    expect(officeCard).toHaveAttribute("data-selected", "false");

    await act(async () => {
      secondPick.resolve(undefined);
      await Promise.resolve();
    });
    mockState.savedDevices.devices = originalDevices;
  });

  it("switches back to the original device when it is picked again while the first switch is pending", async () => {
    vi.useFakeTimers();
    const firstPick = createDeferred<unknown>();
    mockState.switchSavedDevice
      .mockImplementationOnce(async (deviceId: string) => {
        mockState.savedDevices.selectedDeviceId = deviceId;
        return firstPick.promise;
      })
      .mockResolvedValueOnce(undefined);

    render(<UnifiedHealthBadge />);
    const openPicker = async () => {
      fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
      await act(() => vi.advanceTimersByTimeAsync(450));
    };

    await openPicker();
    await act(async () => {
      fireEvent.click(screen.getByTestId("switch-device-row-device-backup"));
      await Promise.resolve();
    });
    await openPicker();
    await act(async () => {
      fireEvent.click(screen.getByTestId("switch-device-row-device-office"));
      await Promise.resolve();
    });

    expect(mockState.switchSavedDevice.mock.calls.map(([id]) => id)).toEqual(["device-backup", "device-office"]);

    await act(async () => {
      firstPick.resolve(SAVED_DEVICE_SWITCH_SUPERSEDED);
      await Promise.resolve();
    });
    mockState.savedDevices.selectedDeviceId = "device-office";
  });

  it("still lets users switch to an unhealthy saved device", async () => {
    vi.useFakeTimers();
    const previousSnapshot = mockState.savedDeviceHealthChecks.byDeviceId["device-backup"];
    const healthyReference = mockState.savedDeviceHealthChecks.byDeviceId["device-office"].latestResult;

    mockState.savedDeviceHealthChecks.byDeviceId["device-backup"] = {
      ...previousSnapshot,
      running: false,
      latestResult: {
        ...healthyReference,
        runId: "hcr-0002",
        overallHealth: "Unhealthy",
        probes: {
          ...healthyReference.probes,
          FTP: {
            ...healthyReference.probes.FTP,
            outcome: "Fail",
            durationMs: 240,
            reason: "FTP timeout",
          },
          RASTER: {
            ...healthyReference.probes.RASTER,
            outcome: "Fail",
            durationMs: 180,
            reason: "Raster probe mismatch",
          },
        },
      },
      liveProbes: null,
      lastCompletedAt: "2026-01-01T12:00:02.000Z",
      error: null,
    };
    mockState.switchSavedDevice.mockResolvedValueOnce(undefined);

    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    expect(screen.getByTestId("switch-device-status-device-backup").textContent).toContain("Unhealthy");

    fireEvent.click(screen.getByTestId("switch-device-row-device-backup"));
    expect(mockState.switchSavedDevice).toHaveBeenCalledWith("device-backup");

    vi.useRealTimers();
    await waitFor(() => {
      expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
    });

    mockState.savedDeviceHealthChecks.byDeviceId["device-backup"] = previousSnapshot;
  });

  it("renders collapsed switcher health summaries and auto-refreshes on open", async () => {
    vi.useFakeTimers();
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    expect(screen.queryByText("Checking all saved devices")).toBeNull();
    expect(screen.queryByText("Saved-device health")).toBeNull();
    expect(mockState.savedDeviceHealthChecks.refreshAll).toHaveBeenCalledTimes(1);
    expect(mockUseSavedDeviceHealthChecks).toHaveBeenLastCalledWith(
      mockState.savedDevices.devices,
      true,
      expect.objectContaining({
        context: "switch-device-dialog",
        // HARD18-008: the switcher uses the read-only probe set so
        // opening/closing the picker never pulses LED/volume on saved devices.
        configPulsePolicy: "read-only",
      }),
      "device-office",
    );
    expect(screen.queryByTestId("switch-device-refresh-all")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByTestId("switch-device-status-device-office").textContent).toContain("Online");
    expect(screen.getByTestId("switch-device-status-device-office").textContent).toContain("Healthy");
    expect(screen.getByTestId("switch-device-status-device-backup").textContent).toContain("Checking");
    expect(screen.getByTestId("switch-device-status-device-backup").textContent).not.toContain("Idle");
    expect(screen.getByTestId("switch-device-row-device-office").textContent).toContain("Last check");
    expect(screen.getByTestId("switch-device-row-device-backup").textContent).toContain("2/6 probes");
  });

  it("says how long ago the last check was in hours and minutes once it is more than an hour old", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T22:16:57.000Z"));
    render(<UnifiedHealthBadge />);

    fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
    await act(() => vi.advanceTimersByTimeAsync(450));

    const row = screen.getByTestId("switch-device-row-device-office").textContent;
    expect(row).toContain("Last check 10h 16m ago");
    expect(row).not.toContain("616m");
  });

  // One Ultimate saved under its Ethernet and its Wi-Fi address shows up twice in the switcher.
  it("marks a switcher row that is the same device as another saved entry", async () => {
    vi.useFakeTimers();
    const backup = mockState.savedDevices.devices[1];
    const backupVerified = mockState.savedDevices.verifiedByDeviceId["device-backup"];
    backup.lastKnownUniqueId = "UID-OFFICE";
    backupVerified.hostname = "office-u64";
    try {
      render(<UnifiedHealthBadge />);
      fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
      await act(() => vi.advanceTimersByTimeAsync(450));

      expect(screen.getByTestId("switch-device-same-as-device-backup").textContent).toBe("Same device as Office U64");
      expect(screen.getByTestId("switch-device-same-as-device-office").textContent).toBe("Same device as Backup Lab");
    } finally {
      backup.lastKnownUniqueId = "UID-BACKUP";
      backupVerified.hostname = "backup-lab";
    }
  });

  // The unique id is user-configurable, so two Ultimates can share one; their hostnames tell them apart.
  it("does not mark switcher rows for two devices that share a custom unique id but not a hostname", async () => {
    vi.useFakeTimers();
    const backup = mockState.savedDevices.devices[1];
    backup.lastKnownUniqueId = "UID-OFFICE";
    try {
      render(<UnifiedHealthBadge />);
      fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
      await act(() => vi.advanceTimersByTimeAsync(450));

      expect(screen.queryByTestId("switch-device-same-as-device-backup")).toBeNull();
      expect(screen.queryByTestId("switch-device-same-as-device-office")).toBeNull();
    } finally {
      backup.lastKnownUniqueId = "UID-BACKUP";
    }
  });

  it("does not mark switcher rows for different devices", async () => {
    vi.useFakeTimers();
    render(<UnifiedHealthBadge />);
    fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
    await act(() => vi.advanceTimersByTimeAsync(450));

    expect(screen.queryByTestId("switch-device-same-as-device-backup")).toBeNull();
  });

  it("reconciles switcher row labels with fresh health before persisted switch status", async () => {
    vi.useFakeTimers();
    mockState.switchStatuses["device-office"] = "offline";
    mockState.switchStatuses["device-backup"] = "offline";
    delete (mockState.savedDeviceHealthChecks.byDeviceId as Record<string, unknown>)["device-backup"];

    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    const selectedRow = screen.getByTestId("switch-device-row-device-office");
    const backupRow = screen.getByTestId("switch-device-row-device-backup");

    expect(selectedRow).toHaveAttribute("aria-current", "true");
    expect(selectedRow).not.toHaveTextContent("Offline");
    expect(backupRow).not.toHaveAttribute("aria-current");
    expect(backupRow).toHaveTextContent("Offline");
    expect(backupRow).not.toHaveTextContent("selection");
  });

  it("leaves the status word out of the summary when the health badge already says it, and marks the selected row for assistive technology", async () => {
    vi.useFakeTimers();
    render(<UnifiedHealthBadge />);
    fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
    await act(() => vi.advanceTimersByTimeAsync(450));

    const backupRow = screen.getByTestId("switch-device-row-device-backup");
    expect(screen.getByTestId("switch-device-status-device-backup")).toHaveTextContent("Checking");
    expect(backupRow).toHaveTextContent("2/6 probes");
    expect(backupRow).not.toHaveTextContent("Verifying");
    const officeRow = screen.getByTestId("switch-device-row-device-office");
    expect(officeRow).toHaveAttribute("aria-current", "true");
    expect(officeRow).not.toHaveTextContent("Selected");
  });

  it("states a switcher row's status once in its summary line, with the badge beside the name and no status pill", async () => {
    vi.useFakeTimers();
    mockState.currentProfile = "compact";
    mockState.switchStatuses["device-backup"] = "verifying";
    delete (mockState.savedDeviceHealthChecks.byDeviceId as Record<string, unknown>)["device-backup"];

    render(<UnifiedHealthBadge />);
    fireEvent.pointerDown(screen.getByTestId("unified-health-badge"));
    await act(() => vi.advanceTimersByTimeAsync(450));

    const backupRow = screen.getByTestId("switch-device-row-device-backup");
    expect(backupRow.textContent?.match(/Verifying/g)).toHaveLength(1);
    expect(backupRow).not.toHaveTextContent("Verifying selection");
    const badge = screen.getByTestId("switch-device-status-device-backup");
    expect(badge.parentElement).toHaveTextContent("Backup Lab");
    expect(badge.parentElement).not.toHaveTextContent("Verifying");
    expect(backupRow.querySelector(".rounded-full.border")).toBeNull();
  });

  it("uses the app's stronger selected treatment for the active switch-device card", async () => {
    vi.useFakeTimers();
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    const selectedCard = screen.getByTestId("switch-device-row-device-office").closest("[data-selected]");
    const otherCard = screen.getByTestId("switch-device-row-device-backup").closest("[data-selected]");

    expect(selectedCard).toHaveAttribute("data-selected", "true");
    expect(selectedCard?.className).toContain("bg-primary/10");
    expect(selectedCard?.className).toContain("ring-1");
    expect(selectedCard?.className).toContain("ring-primary/35");
    expect(otherCard).toHaveAttribute("data-selected", "false");
  });

  it("keeps switcher badges on their own line for compact and medium profiles", async () => {
    vi.useFakeTimers();

    for (const profile of ["compact", "medium"] as const) {
      mockState.currentProfile = profile;
      const { unmount } = render(<UnifiedHealthBadge />);

      const badge = screen.getByTestId("unified-health-badge");
      fireEvent.pointerDown(badge);
      await act(() => vi.advanceTimersByTimeAsync(450));

      const row = screen.getByTestId("switch-device-row-device-office");
      expect(row).toHaveAttribute("data-badge-layout", "stacked");
      expect(row.className).toContain("flex-col");
      expect(row.className).not.toContain("justify-between");

      unmount();
      vi.clearAllTimers();
    }
  });

  it("keeps switcher badges inline on expanded profile", async () => {
    vi.useFakeTimers();
    mockState.currentProfile = "expanded";
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    const row = screen.getByTestId("switch-device-row-device-office");
    expect(row).toHaveAttribute("data-badge-layout", "inline");
    expect(row.className).toContain("justify-between");
    expect(row.className).not.toContain("flex-col");
  });

  it("expands a device row into the shared health detail view", async () => {
    vi.useFakeTimers();
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    const expandButton = screen.getByTestId("switch-device-expand-device-office");
    expect(expandButton).toHaveAttribute("aria-label", "Expand device health detail");

    fireEvent.click(expandButton);

    expect(screen.getByTestId("health-check-detail-view")).toBeVisible();
    expect(screen.getByText("Device health detail")).toBeVisible();
    expect(screen.queryByTestId("health-check-detail-back")).toBeNull();
    expect(screen.getByTestId("switch-device-expand-device-office")).toHaveAttribute(
      "aria-label",
      "Collapse device health detail",
    );
    const configRow = screen.getByTestId("health-check-probe-config");
    expect(configRow).toHaveTextContent("Skipped");
    expect(configRow).not.toHaveTextContent("Passive");
    expect(within(configRow).getByRole("button", { name: "Why was Config skipped?" })).toBeVisible();
  });

  it("resets expanded device details when the picker closes", async () => {
    vi.useFakeTimers();
    render(<UnifiedHealthBadge />);

    const badge = screen.getByTestId("unified-health-badge");
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    fireEvent.click(screen.getByTestId("switch-device-expand-device-office"));
    expect(screen.getByTestId("health-check-detail-view")).toBeVisible();

    fireEvent.click(within(screen.getByTestId("switch-device-sheet")).getByRole("button", { name: "Close" }));

    vi.useRealTimers();
    await waitFor(() => {
      expect(screen.queryByTestId("switch-device-sheet")).toBeNull();
    });

    vi.useFakeTimers();
    fireEvent.pointerDown(badge);
    await act(() => vi.advanceTimersByTimeAsync(450));

    expect(screen.queryByTestId("health-check-detail-view")).toBeNull();
    expect(screen.getByTestId("switch-device-expand-device-office")).toHaveAttribute("aria-expanded", "false");
  });
});
