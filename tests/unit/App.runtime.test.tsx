/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connectedDeviceInfo: { current: null as Record<string, string> | null },
  addErrorLog: vi.fn(),
  addLog: vi.fn(),
  invalidateForVisibilityResume: vi.fn(),
  registerGlobalButtonInteractionModel: vi.fn(),
  installConsoleDiagnosticsBridge: vi.fn(),
  startNativeDiagnosticsBridge: vi.fn().mockResolvedValue(undefined),
  stopNativeDiagnosticsBridge: vi.fn().mockResolvedValue(undefined),
  startNativeDebugSnapshotPublisher: vi.fn(),
  startWebServerLogBridge: vi.fn(),
  recordActionStart: vi.fn(),
  recordActionEnd: vi.fn(),
  recordTraceError: vi.fn(),
  createActionContext: vi.fn((name: string, origin: string, component: string) => ({
    id: `${name}:${origin}:${component}`,
    name,
    origin,
    component,
  })),
  getActiveAction: vi.fn(),
  loadDebugLoggingEnabled: vi.fn(),
  loadEnableSwipeNavigation: vi.fn(),
  getPlatform: vi.fn(),
  isNativePlatform: vi.fn(() => false),
  redactTreeUri: vi.fn((uri: string) => `redacted:${uri}`),
  getPersistedUris: vi.fn(),
  uninstallConsoleBridge: vi.fn(),
  buttonInteractionCleanup: vi.fn(),
  debugSnapshotCleanup: vi.fn(),
  webServerLogCleanup: vi.fn(),
  traceContextBridge: vi.fn(() => <div data-testid="trace-context-bridge" />),
  shouldThrowDocsPageRef: { current: false },
  extraFlags: {} as Record<string, boolean>,
  variantId: { current: null as string | null },
  function1Action: { current: "playPause" },
  startGameMode: vi.fn().mockResolvedValue({ startedVideo: false, startedAudio: false }),
  toast: vi.fn(),
  t9ByDefault: { current: false },
}));

vi.mock("@/lib/input/t9Defaults", () => ({ isDefaultT9InputEnabled: () => mocks.t9ByDefault.current }));
vi.mock("@/hooks/use-toast", () => ({ toast: mocks.toast, useToast: () => ({ toasts: [], toast: mocks.toast }) }));

vi.mock("@/generated/variant", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/generated/variant")>();
  return {
    ...actual,
    get variant() {
      return { ...actual.variant, id: mocks.variantId.current ?? actual.variant.id };
    },
  };
});
vi.mock("@/lib/remoteInput/gameModeLaunch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/remoteInput/gameModeLaunch")>()),
  startGameMode: mocks.startGameMode,
}));

vi.mock("@/components/ui/toaster", () => ({ Toaster: () => <div data-testid="toaster" /> }));
vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/ui/button", () => ({
  buttonVariants: () => "",
  Button: ({
    children,
    onClick,
    size,
    className,
  }: {
    children: React.ReactNode;
    onClick?: () => void;
    size?: string;
    className?: string;
  }) => (
    <button type="button" onClick={onClick} data-size={size} className={className}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ThemeProvider", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useThemeContext: () => ({ theme: "light", resolvedTheme: "light" }),
}));
vi.mock("@/components/AppStyleProvider", () => ({
  AppStyleProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/hooks/useDisplayProfile", () => ({
  DisplayProfileProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useDisplayProfile: () => ({
    viewportWidth: 390,
    autoProfile: "compact",
    profile: "compact",
    override: "auto",
    overrideLabel: "Auto",
    tokens: {},
    setOverride: vi.fn(),
  }),
}));
vi.mock("@/hooks/useConnectionState", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useConnectionState")>();
  return {
    ...actual,
    useConnectionState: () => ({ ...actual.useConnectionState(), deviceInfo: mocks.connectedDeviceInfo.current }),
  };
});
vi.mock("@/hooks/useFeatureFlags", () => ({
  useFeatureFlagValue: () => false,
  FeatureFlagsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useFeatureFlags: () => ({
    flags: {
      hvsc_enabled: true,
      commoserve_enabled: true,
      lighting_studio_enabled: false,
      home_telnet_reu_snapshot_enabled: false,
      ...mocks.extraFlags,
    },
    resolved: {
      hvsc_enabled: { id: "hvsc_enabled", value: true },
      commoserve_enabled: { id: "commoserve_enabled", value: true },
      lighting_studio_enabled: { id: "lighting_studio_enabled", value: false },
      home_telnet_reu_snapshot_enabled: { id: "home_telnet_reu_snapshot_enabled", value: false },
    },
  }),
  useFeatureFlag: () => ({ value: false }),
}));
vi.mock("@/hooks/useRefreshControl", () => ({
  RefreshControlProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/hooks/useLightingStudio", () => ({
  LightingStudioProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useLightingStudio: () => ({
    studioState: { activeProfileId: null, profiles: [], automation: {} },
    capabilities: {},
    rawDeviceState: {},
    resolved: { activeProfile: null, activeAutomationChip: null, resolvedState: {}, contextLens: [], sourceCue: null },
    connectionSentinelState: null,
    circadianState: null,
    playbackContext: { sourceBucket: null, activeItemLabel: null },
    studioOpen: false,
    contextLensOpen: false,
    previewState: null,
    manualLockEnabled: false,
    deviceLocationStatus: "idle",
    deviceLocationError: null,
    openStudio: vi.fn(),
    closeStudio: vi.fn(),
    openContextLens: vi.fn(),
    closeContextLens: vi.fn(),
    setPreviewState: vi.fn(),
    clearPreviewState: vi.fn(),
    applyPreviewAsProfileBase: vi.fn(),
    setActiveProfileId: vi.fn(),
    saveProfile: vi.fn(),
    duplicateProfile: vi.fn(),
    renameProfile: vi.fn(),
    deleteProfile: vi.fn(),
    togglePinProfile: vi.fn(),
    updateAutomation: vi.fn(),
    setPlaybackContext: vi.fn(),
    setManualLockEnabled: vi.fn(),
    lockCurrentLook: vi.fn(),
    unlockCurrentLook: vi.fn(),
    markManualLightingChange: vi.fn(),
    updateCircadianLocationPreference: vi.fn(),
    requestDeviceLocation: vi.fn(),
    isActiveProfileModified: false,
  }),
}));
vi.mock("@/components/TabBar", () => ({ TabBar: () => <div data-testid="tab-bar">Tab Bar</div> }));
vi.mock("@/components/ConnectionController", () => ({
  ConnectionController: () => <div data-testid="connection-controller" />,
}));
vi.mock("@/components/DemoModeInterstitial", () => ({
  DemoModeInterstitial: () => <div data-testid="demo-mode-interstitial" />,
}));
vi.mock("@/components/DeviceDiscoveryInterstitial", () => ({
  DeviceDiscoveryInterstitial: () => <div data-testid="device-discovery-interstitial" />,
}));
vi.mock("@/components/TraceContextBridge", () => ({ TraceContextBridge: mocks.traceContextBridge }));
vi.mock("@/components/NotificationPermissionMoment", () => ({
  NotificationPermissionMoment: () => <div data-testid="notification-permission-moment" />,
}));
vi.mock("@/components/diagnostics/GlobalDiagnosticsOverlay", () => ({
  GlobalDiagnosticsOverlay: () => <div data-testid="global-diagnostics-overlay" />,
}));
vi.mock("@/components/TestHeartbeat", () => ({
  TestHeartbeat: () => <div data-testid="test-heartbeat">Heartbeat</div>,
}));
vi.mock("@/components/lighting/LightingStudioDialog", () => ({
  LightingStudioDialog: () => <div data-testid="lighting-studio-dialog" />,
  LightingAutomationCue: () => <div data-testid="lighting-automation-cue" />,
}));

vi.mock("@/lib/logging", () => ({ addErrorLog: mocks.addErrorLog, addLog: mocks.addLog }));
vi.mock("@/lib/query/c64QueryInvalidation", () => ({
  invalidateForVisibilityResume: mocks.invalidateForVisibilityResume,
}));
vi.mock("@/lib/ui/buttonInteraction", () => ({
  registerGlobalButtonInteractionModel: mocks.registerGlobalButtonInteractionModel,
}));
vi.mock("@/lib/diagnostics/logger", () => ({ installConsoleDiagnosticsBridge: mocks.installConsoleDiagnosticsBridge }));
vi.mock("@/lib/native/diagnosticsBridge", () => ({
  startNativeDiagnosticsBridge: mocks.startNativeDiagnosticsBridge,
  stopNativeDiagnosticsBridge: mocks.stopNativeDiagnosticsBridge,
}));
vi.mock("@/lib/diagnostics/nativeDebugSnapshots", () => ({
  startNativeDebugSnapshotPublisher: mocks.startNativeDebugSnapshotPublisher,
}));
vi.mock("@/lib/diagnostics/webServerLogs", () => ({ startWebServerLogBridge: mocks.startWebServerLogBridge }));
vi.mock("@/lib/tracing/actionTrace", () => ({
  createActionContext: mocks.createActionContext,
  getActiveAction: mocks.getActiveAction,
}));
vi.mock("@/lib/tracing/traceSession", () => ({
  recordActionEnd: mocks.recordActionEnd,
  recordActionStart: mocks.recordActionStart,
  recordTraceError: mocks.recordTraceError,
}));
vi.mock("@/lib/config/appSettings", () => ({
  APP_SETTINGS_KEYS: {
    ENABLE_SWIPE_NAVIGATION_KEY: "c64u_enable_swipe_navigation",
  },
  loadDebugLoggingEnabled: mocks.loadDebugLoggingEnabled,
  loadEnableSwipeNavigation: mocks.loadEnableSwipeNavigation,
  loadRemoteFunction1Action: vi.fn(() => mocks.function1Action.current),
  loadRemoteFunction3Action: vi.fn(() => "nextTune"),
  loadVicPaletteId: vi.fn(() => "default"),
  saveVicPaletteId: vi.fn(),
  // Read by the app-root LocalSidModelDriver, which learns the connected machine's SID chip.
  loadLocalSidModelFromDevice: vi.fn(() => true),
  // Read by the app-root search overlay: SID Radio is a switch in Settings, not a feature flag,
  // and a search row gated on it has to be able to say so.
  loadSidRadioEnabled: vi.fn(() => true),
}));
vi.mock("@/lib/native/platform", () => ({
  getPlatform: mocks.getPlatform,
  isNativePlatform: mocks.isNativePlatform,
}));
vi.mock("@/lib/native/safUtils", () => ({ redactTreeUri: mocks.redactTreeUri }));
vi.mock("@/lib/native/folderPicker", () => ({
  FolderPicker: { getPersistedUris: mocks.getPersistedUris, releasePersistedUris: vi.fn() },
}));
vi.mock("@/lib/i18n", () => ({ t: (_key: string, fallback: string) => fallback }));

vi.mock("@/pages/HomePage", () => ({ default: () => <div>Home Page</div> }));
vi.mock("@/pages/ConfigBrowserPage", () => ({ default: () => <div>Config Browser Page</div> }));
vi.mock("@/pages/SettingsPage", () => ({ default: () => <div>Settings Page</div> }));
vi.mock("@/pages/OpenSourceLicensesPage", () => ({ default: () => <div>Open Source Licenses</div> }));
vi.mock("@/pages/DocsPage", () => ({
  default: () => {
    if (mocks.shouldThrowDocsPageRef.current) {
      throw new Error("docs render failed");
    }
    return <div>Docs Page</div>;
  },
}));
vi.mock("@/pages/NotFound", () => ({ default: () => <div>Not Found</div> }));
vi.mock("@/pages/PlayFilesPage", () => ({ default: () => <div>Play files Page</div> }));
vi.mock("@/pages/DisksPage", () => ({ default: () => <div>Disks Page</div> }));
vi.mock("@/pages/CoverageProbePage", () => ({ default: () => <div>Coverage Probe Page</div> }));
vi.mock("@/pages/DeviceSwitchLabPage", () => ({ default: () => <div>Device Switch Lab Page</div> }));
vi.mock("@/components/DeviceSwitchLabLauncher", () => ({
  DeviceSwitchLabLauncher: () => <div data-testid="switch-lab-launcher">Switch Lab Launcher</div>,
}));

import App, {
  shouldAutoLaunchDeviceSwitchLab,
  shouldBundleCoverageProbeModules,
  shouldEnableCoverageProbe,
} from "@/App";

describe("App runtime wiring", () => {
  beforeEach(() => {
    window.history.pushState({}, "", "/");
    mocks.addErrorLog.mockReset();
    mocks.addLog.mockReset();
    mocks.invalidateForVisibilityResume.mockReset();
    mocks.registerGlobalButtonInteractionModel.mockReset();
    mocks.installConsoleDiagnosticsBridge.mockReset();
    mocks.startNativeDiagnosticsBridge.mockClear();
    mocks.stopNativeDiagnosticsBridge.mockClear();
    mocks.startNativeDebugSnapshotPublisher.mockReset();
    mocks.startWebServerLogBridge.mockReset();
    mocks.recordActionStart.mockReset();
    mocks.recordActionEnd.mockReset();
    mocks.recordTraceError.mockReset();
    mocks.createActionContext.mockClear();
    mocks.getActiveAction.mockReset();
    mocks.loadDebugLoggingEnabled.mockReset();
    mocks.loadEnableSwipeNavigation.mockReset();
    mocks.getPlatform.mockReset();
    mocks.redactTreeUri.mockClear();
    mocks.getPersistedUris.mockReset();
    mocks.uninstallConsoleBridge.mockReset();
    mocks.buttonInteractionCleanup.mockReset();
    mocks.debugSnapshotCleanup.mockReset();
    mocks.webServerLogCleanup.mockReset();
    mocks.traceContextBridge.mockReset();
    mocks.shouldThrowDocsPageRef.current = false;
    mocks.extraFlags = {};
    mocks.variantId.current = null;
    mocks.function1Action.current = "playPause";
    mocks.startGameMode.mockClear();
    mocks.toast.mockClear();
    mocks.t9ByDefault.current = false;

    Object.defineProperty(window, "__c64uTestProbeEnabled", {
      configurable: true,
      value: false,
      writable: true,
    });

    mocks.installConsoleDiagnosticsBridge.mockReturnValue(mocks.uninstallConsoleBridge);
    mocks.registerGlobalButtonInteractionModel.mockReturnValue(mocks.buttonInteractionCleanup);
    mocks.startNativeDebugSnapshotPublisher.mockReturnValue(mocks.debugSnapshotCleanup);
    mocks.startWebServerLogBridge.mockReturnValue(mocks.webServerLogCleanup);
    mocks.traceContextBridge.mockImplementation(() => <div data-testid="trace-context-bridge" />);
    mocks.loadDebugLoggingEnabled.mockReturnValue(false);
    mocks.loadEnableSwipeNavigation.mockReturnValue(false);
    mocks.getPlatform.mockReturnValue("web");
    mocks.getActiveAction.mockReturnValue(null);
    mocks.getPersistedUris.mockResolvedValue({ uris: [] });
  });

  afterEach(() => {
    cleanup();
  });

  describe("C64U Remote function keys", () => {
    beforeEach(() => {
      mocks.variantId.current = "c64u-remote";
      mocks.function1Action.current = "gameMode";
      mocks.connectedDeviceInfo.current = null;
    });

    it("does not launch Game Mode from 0 or F1 on a U2, which cannot stream", async () => {
      mocks.extraFlags = { keypad_input_enabled: true, remote_input_enabled: true };
      mocks.connectedDeviceInfo.current = { product: "Ultimate-II+L", firmware_version: "3.14", hostname: "u2" };
      render(<App />);
      await screen.findByText("Home Page");

      fireEvent.keyDown(document.body, { key: "0", code: "Digit0" });
      fireEvent.keyDown(document.body, { key: "F1", code: "F1" });

      expect(mocks.startGameMode).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Game Mode is not available",
          description: "This device cannot stream its picture. Remote Input still sends keys.",
        }),
      );
    });

    it("launches Game Mode from F1 when it is assigned there, moving to Home from a page with no sheet", async () => {
      mocks.extraFlags = { keypad_input_enabled: true, remote_input_enabled: true };
      window.history.pushState({}, "", "/settings");
      render(<App />);
      await screen.findByText("Settings Page");

      fireEvent.keyDown(document.body, { key: "F1", code: "F1" });

      await waitFor(() => expect(mocks.startGameMode).toHaveBeenCalledOnce());
      expect(window.location.pathname).toBe("/");
    });

    it("launches Game Mode from 0 without leaving a page that hosts the sheet", async () => {
      mocks.extraFlags = { keypad_input_enabled: true, remote_input_enabled: true };
      render(<App />);
      await screen.findByText("Home Page");

      fireEvent.keyDown(document.body, { key: "0", code: "Digit0" });

      await waitFor(() => expect(mocks.startGameMode).toHaveBeenCalledOnce());
      expect(window.location.pathname).toBe("/");
    });

    it("does not launch Game Mode from F1 while Remote Input is off", async () => {
      mocks.extraFlags = { keypad_input_enabled: true, remote_input_enabled: false };
      render(<App />);
      await screen.findByText("Home Page");

      fireEvent.keyDown(document.body, { key: "F1", code: "F1" });

      expect(mocks.startGameMode).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Game Mode is not available" }));
    });
  });

  it("types T9 letters into any text field in an edition that types T9 by default", async () => {
    mocks.extraFlags = { keypad_input_enabled: true };
    mocks.t9ByDefault.current = true;
    render(<App />);
    await screen.findByText("Home Page");
    const field = document.createElement("input");
    document.body.appendChild(field);
    field.focus();

    fireEvent.keyDown(field, { key: "7", code: "Digit7" });

    expect(field.value).toBe("p");
    field.remove();
  });

  it("returns to the previous page on the Back key once nothing on the page is left to close", async () => {
    mocks.extraFlags = { keypad_input_enabled: true };
    render(<App />);
    await screen.findByText("Home Page");
    fireEvent.keyDown(document.body, { key: "5", code: "Digit5" });
    await waitFor(() => expect(window.location.pathname).toBe("/settings"));

    fireEvent.keyDown(document.body, { key: "BrowserBack", code: "BrowserBack" });

    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("renders the coverage probe route and heartbeat when the runtime probe flag is enabled", async () => {
    Object.defineProperty(window, "__c64uTestProbeEnabled", {
      configurable: true,
      value: true,
      writable: true,
    });
    window.history.pushState({}, "", "/__coverage__");

    render(<App />);

    expect(await screen.findByText("Coverage Probe Page")).toBeInTheDocument();
    expect(screen.getByTestId("test-heartbeat")).toBeInTheDocument();
    expect(mocks.registerGlobalButtonInteractionModel).toHaveBeenCalledTimes(1);
  });

  it("resolves the coverage probe route across repeated mounts (HARD9-095 memoization)", async () => {
    // The lazy() coverage-probe components are computed on first use and cached
    // (getCoverageProbeModules), not created fresh per render - a broken cache
    // would call lazy() again on remount, which either still works or produces a
    // duplicate/never-settling Suspense boundary depending on React's internals.
    // Mounting twice with a fresh render proves the cached reference keeps
    // resolving correctly, not just on the very first render.
    Object.defineProperty(window, "__c64uTestProbeEnabled", {
      configurable: true,
      value: true,
      writable: true,
    });
    window.history.pushState({}, "", "/__coverage__");

    const first = render(<App />);
    expect(await screen.findByText("Coverage Probe Page")).toBeInTheDocument();
    first.unmount();

    render(<App />);
    expect(await screen.findByText("Coverage Probe Page")).toBeInTheDocument();
  });

  it("mounts the notification permission request app-wide rather than on the Play page", async () => {
    window.history.pushState({}, "", "/");

    render(<App />);

    expect(await screen.findByTestId("notification-permission-moment")).toBeInTheDocument();
  });

  it("renders NotFound for unknown routes outside the swipe navigation pages", async () => {
    window.history.pushState({}, "", "/definitely-not-a-tab");

    render(<App />);

    expect(await screen.findByText("Not Found")).toBeInTheDocument();
  });

  it("returns false for coverage probes when no window object is available", () => {
    const originalWindow = globalThis.window;
    // @ts-expect-error test-only window removal for the no-window branch
    delete globalThis.window;

    try {
      expect(shouldEnableCoverageProbe()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: originalWindow,
        writable: true,
      });
    }
  });

  it("returns true for coverage probes when the build-time probe flag is enabled", () => {
    const originalProbeFlag = import.meta.env.VITE_ENABLE_TEST_PROBES;
    import.meta.env.VITE_ENABLE_TEST_PROBES = "1";

    try {
      expect(shouldEnableCoverageProbe()).toBe(true);
    } finally {
      import.meta.env.VITE_ENABLE_TEST_PROBES = originalProbeFlag;
    }
  });

  it("auto-launches the device switch lab when a soak plan is baked into the build", async () => {
    const originalProbeFlag = import.meta.env.VITE_ENABLE_TEST_PROBES;
    const originalSoakPlan = import.meta.env.VITE_DEBUG_DEVICE_SWITCH_SOAK_JSON;
    import.meta.env.VITE_ENABLE_TEST_PROBES = "1";
    import.meta.env.VITE_DEBUG_DEVICE_SWITCH_SOAK_JSON = '{"autorun":true}';
    Object.defineProperty(window, "__c64uTestProbeEnabled", {
      configurable: true,
      value: true,
      writable: true,
    });
    window.history.pushState({}, "", "/");

    try {
      expect(shouldAutoLaunchDeviceSwitchLab()).toBe(true);
      render(<App />);
      expect(await screen.findByText("Device Switch Lab Page")).toBeInTheDocument();
    } finally {
      import.meta.env.VITE_ENABLE_TEST_PROBES = originalProbeFlag;
      import.meta.env.VITE_DEBUG_DEVICE_SWITCH_SOAK_JSON = originalSoakPlan;
    }
  });

  it("does not render the device switch lab launcher when probes are enabled without a soak plan", async () => {
    const originalProbeFlag = import.meta.env.VITE_ENABLE_TEST_PROBES;
    const originalSoakPlan = import.meta.env.VITE_DEBUG_DEVICE_SWITCH_SOAK_JSON;
    import.meta.env.VITE_ENABLE_TEST_PROBES = "1";
    import.meta.env.VITE_DEBUG_DEVICE_SWITCH_SOAK_JSON = "";
    Object.defineProperty(window, "__c64uTestProbeEnabled", {
      configurable: true,
      value: true,
      writable: true,
    });

    try {
      render(<App />);
      await waitFor(() => expect(screen.queryByTestId("switch-lab-launcher")).not.toBeInTheDocument());
    } finally {
      import.meta.env.VITE_ENABLE_TEST_PROBES = originalProbeFlag;
      import.meta.env.VITE_DEBUG_DEVICE_SWITCH_SOAK_JSON = originalSoakPlan;
    }
  });

  it("disables coverage probe modules for production bundles unless the build flag is enabled", () => {
    const env = import.meta.env as ImportMetaEnv & { PROD: boolean; VITE_ENABLE_TEST_PROBES?: string };
    const originalProbeFlag = import.meta.env.VITE_ENABLE_TEST_PROBES;
    const originalProd = import.meta.env.PROD;
    env.PROD = true;
    env.VITE_ENABLE_TEST_PROBES = undefined;

    try {
      expect(shouldBundleCoverageProbeModules()).toBe(false);
      expect(shouldEnableCoverageProbe()).toBe(false);
    } finally {
      env.PROD = originalProd;
      env.VITE_ENABLE_TEST_PROBES = originalProbeFlag;
    }
  });

  it("updates the swipe navigation active slot after navigating away from /play", async () => {
    window.history.pushState({}, "", "/play");
    render(<App />);

    expect(await screen.findByText("Play files Page")).toBeInTheDocument();
    expect(await screen.findByTestId("swipe-slot-play")).toHaveAttribute("data-slot-active", "true");

    await act(async () => {
      window.history.pushState({}, "", "/settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(await screen.findByText("Settings Page")).toBeInTheDocument();
    expect(screen.getByTestId("swipe-slot-play")).toHaveAttribute("data-slot-active", "false");
    expect(screen.getByTestId("swipe-slot-settings")).toHaveAttribute("data-slot-active", "true");
  });

  it("commits swipe navigation through the app router and updates the URL", async () => {
    mocks.loadEnableSwipeNavigation.mockReturnValue(true);
    render(<App />);

    expect(await screen.findByText("Home Page")).toBeInTheDocument();

    const container = screen.getByTestId("swipe-navigation-container");
    const runway = screen.getByTestId("swipe-navigation-runway");

    fireEvent.pointerDown(container, {
      button: -1,
      pointerId: 27,
      isPrimary: true,
      pointerType: "touch",
      clientX: 220,
      clientY: 180,
    });
    fireEvent.pointerMove(container, {
      pointerId: 27,
      pointerType: "touch",
      clientX: 120,
      clientY: 184,
    });
    fireEvent.pointerUp(container, {
      pointerId: 27,
      pointerType: "touch",
      clientX: 120,
      clientY: 184,
    });

    await waitFor(() => {
      expect(window.location.pathname).toBe("/play");
      expect(runway).toHaveAttribute("data-runway-phase", "transitioning");
    });

    fireEvent.transitionEnd(runway, { target: runway });

    expect(await screen.findByText("Play files Page")).toBeInTheDocument();
    expect(screen.getByTestId("swipe-slot-play")).toHaveAttribute("data-slot-active", "true");
  });

  it("wraps from the last page to the first page on a touch swipe left", async () => {
    mocks.loadEnableSwipeNavigation.mockReturnValue(true);
    window.history.pushState({}, "", "/docs");
    render(<App />);

    expect(await screen.findByText("Docs Page")).toBeInTheDocument();

    const container = screen.getByTestId("swipe-navigation-container");
    const runway = screen.getByTestId("swipe-navigation-runway");

    fireEvent.pointerDown(container, {
      button: -1,
      pointerId: 91,
      isPrimary: true,
      pointerType: "touch",
      clientX: 220,
      clientY: 180,
    });
    fireEvent.pointerMove(container, {
      pointerId: 91,
      pointerType: "touch",
      clientX: 120,
      clientY: 184,
    });
    fireEvent.pointerUp(container, {
      pointerId: 91,
      pointerType: "touch",
      clientX: 120,
      clientY: 184,
    });

    fireEvent.transitionEnd(runway, { target: runway });

    expect(await screen.findByText("Home Page")).toBeInTheDocument();
    expect(screen.getByTestId("swipe-slot-home")).toHaveAttribute("data-slot-active", "true");
  });

  it("recovers from an active page render failure after navigating away and back", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.shouldThrowDocsPageRef.current = true;
    window.history.pushState({}, "", "/docs");

    render(<App />);

    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();

    mocks.shouldThrowDocsPageRef.current = false;
    await act(async () => {
      window.history.pushState({}, "", "/settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(await screen.findByText("Settings Page")).toBeInTheDocument();
    expect(screen.queryByTestId("page-error-boundary-fallback")).not.toBeInTheDocument();

    await act(async () => {
      window.history.pushState({}, "", "/docs");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(await screen.findByText("Docs Page")).toBeInTheDocument();
    expect(screen.queryByTestId("page-error-boundary-fallback")).not.toBeInTheDocument();
    consoleSpy.mockRestore();
  });

  it("invalidates visible-route queries on visibility resume", async () => {
    window.history.pushState({}, "", "/settings");
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });

    render(<App />);
    await screen.findByText("Settings Page");

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(mocks.invalidateForVisibilityResume).toHaveBeenCalledWith(expect.anything(), "/settings");

    if (originalHidden) {
      Object.defineProperty(document, "hidden", originalHidden);
    }
  });

  it("does not invalidate queries while the document remains hidden", async () => {
    window.history.pushState({}, "", "/settings");
    const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true,
    });

    render(<App />);
    await screen.findByText("Settings Page");

    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(mocks.invalidateForVisibilityResume).not.toHaveBeenCalled();

    if (originalHidden) {
      Object.defineProperty(document, "hidden", originalHidden);
    }
  });

  it("records window errors when no active action exists", async () => {
    render(<App />);
    await screen.findByText("Home Page");

    const error = new Error("boom");
    act(() => {
      window.dispatchEvent(
        new ErrorEvent("error", { message: "boom", error, filename: "app.tsx", lineno: 12, colno: 4 }),
      );
    });

    expect(mocks.createActionContext).toHaveBeenCalledWith("Window error", "system", "GlobalErrorListener");
    expect(mocks.recordActionStart).toHaveBeenCalledTimes(1);
    expect(mocks.recordTraceError).toHaveBeenCalledWith(expect.objectContaining({ name: "Window error" }), error);
    expect(mocks.recordActionEnd).toHaveBeenCalledWith(expect.objectContaining({ name: "Window error" }), error);
    expect(mocks.addErrorLog).toHaveBeenCalledWith(
      "Window error",
      expect.objectContaining({ message: "boom", filename: "app.tsx", lineno: 12, colno: 4, stack: error.stack }),
    );
  });

  it("records Chromium's ResizeObserver loop notice as debug, not as a window error", async () => {
    render(<App />);
    await screen.findByText("Home Page");

    act(() => {
      window.dispatchEvent(
        new ErrorEvent("error", { message: "ResizeObserver loop completed with undelivered notifications." }),
      );
    });

    expect(mocks.addErrorLog).not.toHaveBeenCalledWith("Window error", expect.anything());
    expect(mocks.recordTraceError).not.toHaveBeenCalled();
    expect(mocks.addLog).toHaveBeenCalledWith(
      "debug",
      expect.stringContaining("ResizeObserver"),
      expect.objectContaining({ message: "ResizeObserver loop completed with undelivered notifications." }),
    );
  });

  it('falls back to the default "Window error" message when the browser event has no error payload', async () => {
    render(<App />);
    await screen.findByText("Home Page");

    act(() => {
      window.dispatchEvent(new ErrorEvent("error"));
    });

    expect(mocks.recordTraceError).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Window error" }),
      expect.objectContaining({ message: "Window error" }),
    );
  });

  it("records unhandled rejections against the current active action", async () => {
    const activeAction = { id: "active-action" };
    mocks.getActiveAction.mockReturnValue(activeAction);

    render(<App />);
    await screen.findByText("Home Page");

    const rejection = new Event("unhandledrejection");
    Object.defineProperty(rejection, "reason", {
      configurable: true,
      value: new Error("async boom"),
    });

    act(() => {
      window.dispatchEvent(rejection);
    });

    expect(mocks.recordTraceError).toHaveBeenCalledWith(
      activeAction,
      expect.objectContaining({ message: "async boom" }),
    );
    expect(mocks.createActionContext).not.toHaveBeenCalledWith(
      "Unhandled promise rejection",
      "system",
      "GlobalErrorListener",
    );
    expect(mocks.addErrorLog).toHaveBeenCalledWith(
      "Unhandled promise rejection",
      expect.objectContaining({ reason: expect.objectContaining({ message: "async boom" }) }),
    );
  });

  it("ignores abort-like unhandled rejections", async () => {
    render(<App />);
    await screen.findByText("Home Page");

    const rejection = new Event("unhandledrejection", { cancelable: true });
    Object.defineProperty(rejection, "reason", {
      configurable: true,
      value: new Error("signal is aborted without reason"),
    });

    act(() => {
      window.dispatchEvent(rejection);
    });

    expect(rejection.defaultPrevented).toBe(true);
    expect(mocks.recordTraceError).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ message: "signal is aborted without reason" }),
    );
    expect(mocks.addErrorLog).not.toHaveBeenCalledWith(
      "Unhandled promise rejection",
      expect.objectContaining({ reason: expect.objectContaining({ message: "signal is aborted without reason" }) }),
    );
    expect(mocks.addLog).toHaveBeenCalledWith(
      "debug",
      "Ignored abort-like unhandled rejection",
      expect.objectContaining({ reason: "signal is aborted without reason" }),
    );
  });

  it("ignores share-cancelled unhandled rejections from structured plugin payloads", async () => {
    render(<App />);
    await screen.findByText("Home Page");

    const rejection = new Event("unhandledrejection", { cancelable: true });
    Object.defineProperty(rejection, "reason", {
      configurable: true,
      value: { message: "Share canceled" },
    });

    act(() => {
      window.dispatchEvent(rejection);
    });

    expect(rejection.defaultPrevented).toBe(true);
    expect(mocks.recordTraceError).not.toHaveBeenCalledWith(expect.anything(), expect.anything());
    expect(mocks.addErrorLog).not.toHaveBeenCalledWith(
      "Unhandled promise rejection",
      expect.objectContaining({ reason: expect.objectContaining({ message: "Share canceled" }) }),
    );
    expect(mocks.addLog).toHaveBeenCalledWith(
      "debug",
      "Ignored abort-like unhandled rejection",
      expect.objectContaining({ reason: "Share canceled" }),
    );
  });

  it("records window errors against the current active action when one exists", async () => {
    const activeAction = { id: "active-action" };
    mocks.getActiveAction.mockReturnValue(activeAction);

    render(<App />);
    await screen.findByText("Home Page");

    const error = new Error("boom");
    act(() => {
      window.dispatchEvent(
        new ErrorEvent("error", { message: "boom", error, filename: "app.tsx", lineno: 1, colno: 1 }),
      );
    });

    expect(mocks.recordTraceError).toHaveBeenCalledWith(activeAction, error);
    expect(mocks.createActionContext).not.toHaveBeenCalledWith("Window error", "system", "GlobalErrorListener");
    expect(mocks.addErrorLog).toHaveBeenCalledWith("Window error", expect.objectContaining({ message: "boom" }));
  });

  it("records unhandled rejections when no active action exists", async () => {
    render(<App />);
    await screen.findByText("Home Page");

    const rejection = new Event("unhandledrejection");
    Object.defineProperty(rejection, "reason", { configurable: true, value: new Error("async fail") });

    act(() => {
      window.dispatchEvent(rejection);
    });

    expect(mocks.createActionContext).toHaveBeenCalledWith(
      "Unhandled promise rejection",
      "system",
      "GlobalErrorListener",
    );
    expect(mocks.recordActionStart).toHaveBeenCalledTimes(1);
    expect(mocks.recordActionEnd).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Unhandled promise rejection" }),
      expect.objectContaining({ message: "async fail" }),
    );
    expect(mocks.addErrorLog).toHaveBeenCalledWith(
      "Unhandled promise rejection",
      expect.objectContaining({ reason: expect.objectContaining({ message: "async fail" }) }),
    );
  });

  it("normalizes non-error unhandled rejections into Error objects", async () => {
    render(<App />);
    await screen.findByText("Home Page");

    const rejection = new Event("unhandledrejection");
    Object.defineProperty(rejection, "reason", { configurable: true, value: "plain rejection" });

    act(() => {
      window.dispatchEvent(rejection);
    });

    expect(mocks.recordTraceError).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Unhandled promise rejection" }),
      expect.objectContaining({ message: "plain rejection" }),
    );
  });

  it('falls back to the default "Unhandled rejection" message when the rejection event has no reason', async () => {
    render(<App />);
    await screen.findByText("Home Page");

    const rejection = new Event("unhandledrejection");

    act(() => {
      window.dispatchEvent(rejection);
    });

    expect(mocks.recordTraceError).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Unhandled promise rejection" }),
      expect.objectContaining({ message: "Unhandled rejection" }),
    );
  });

  it("starts only the web server log bridge on web after first meaningful interaction", async () => {
    const { unmount } = render(<App />);
    await screen.findByText("Home Page");

    act(() => {
      window.dispatchEvent(
        new CustomEvent("c64u-startup-milestone", { detail: { name: "first-meaningful-interaction" } }),
      );
    });

    await waitFor(() => {
      expect(mocks.startWebServerLogBridge).toHaveBeenCalledTimes(1);
    });
    unmount();

    expect(mocks.uninstallConsoleBridge).toHaveBeenCalledTimes(1);
    expect(mocks.webServerLogCleanup).toHaveBeenCalledTimes(1);
    expect(mocks.startNativeDiagnosticsBridge).not.toHaveBeenCalled();
    expect(mocks.debugSnapshotCleanup).not.toHaveBeenCalled();
    expect(mocks.stopNativeDiagnosticsBridge).not.toHaveBeenCalled();
  });

  it("does not start the web server log bridge when the app unmounts while its module loads", async () => {
    const { unmount } = render(<App />);
    await screen.findByText("Home Page");

    act(() => {
      window.dispatchEvent(
        new CustomEvent("c64u-startup-milestone", { detail: { name: "first-meaningful-interaction" } }),
      );
    });
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mocks.startWebServerLogBridge).not.toHaveBeenCalled();
  });

  it("starts deferred diagnostics bridges on native after first meaningful interaction and cleans them up on unmount", async () => {
    mocks.getPlatform.mockReturnValue("android");

    const { unmount } = render(<App />);
    await screen.findByText("Home Page");

    act(() => {
      window.dispatchEvent(
        new CustomEvent("c64u-startup-milestone", { detail: { name: "first-meaningful-interaction" } }),
      );
    });

    await waitFor(() => {
      expect(mocks.startNativeDiagnosticsBridge).toHaveBeenCalledTimes(1);
    });

    unmount();

    expect(mocks.uninstallConsoleBridge).toHaveBeenCalledTimes(1);
    expect(mocks.debugSnapshotCleanup).toHaveBeenCalledTimes(1);
    expect(mocks.webServerLogCleanup).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(mocks.stopNativeDiagnosticsBridge).toHaveBeenCalledTimes(1);
    });
  });

  it("logs persisted SAF URIs on android startup when debug logging is enabled", async () => {
    mocks.getPlatform.mockReturnValue("android");
    mocks.loadDebugLoggingEnabled.mockReturnValue(true);
    mocks.getPersistedUris.mockResolvedValue({ uris: [{ uri: "content://tree/one" }, { uri: "content://tree/two" }] });

    render(<App />);
    await screen.findByText("Home Page");

    await waitFor(() => {
      expect(mocks.addLog).toHaveBeenCalledWith(
        "debug",
        "SAF persisted URIs on startup",
        expect.objectContaining({
          count: 2,
          uris: ["redacted:content://tree/one", "redacted:content://tree/two"],
        }),
      );
    });
  });

  it("logs persisted URI lookup failures on android startup when the folder picker rejects", async () => {
    mocks.getPlatform.mockReturnValue("android");
    mocks.loadDebugLoggingEnabled.mockReturnValue(true);
    mocks.getPersistedUris.mockRejectedValue(new Error("picker failed"));

    render(<App />);
    await screen.findByText("Home Page");

    await waitFor(() => {
      expect(mocks.addLog).toHaveBeenCalledWith(
        "debug",
        "SAF persisted URI lookup failed",
        expect.objectContaining({ error: "picker failed" }),
      );
    });
  });

  it("skips persisted SAF URI startup logging outside android or when debug logging is disabled", async () => {
    mocks.getPlatform.mockReturnValue("web");
    mocks.loadDebugLoggingEnabled.mockReturnValue(false);

    render(<App />);
    await screen.findByText("Home Page");

    await waitFor(() => {
      expect(mocks.getPersistedUris).not.toHaveBeenCalled();
    });
    expect(mocks.addLog).not.toHaveBeenCalledWith("debug", "SAF persisted URIs on startup", expect.anything());
  });

  it("renders the app fallback and reloads after a top-level render error", async () => {
    const reload = vi.fn();
    const originalLocation = window.location;

    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        ...originalLocation,
        reload,
      },
    });

    mocks.traceContextBridge.mockImplementation(() => {
      throw new Error("trace bridge render failed");
    });

    render(<App />);

    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    expect(
      screen.getByText("The app hit an unexpected error. Please reopen the page or try again."),
    ).toBeInTheDocument();

    await act(async () => {
      screen.getByRole("button", { name: "Reload" }).click();
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(mocks.addErrorLog).toHaveBeenCalledWith(
      "React render error",
      expect.objectContaining({
        message: "trace bridge render failed",
        componentStack: expect.any(String),
      }),
    );

    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });
});
