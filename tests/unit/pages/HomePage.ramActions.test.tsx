/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import HomePage from "@/pages/HomePage";

const featureFlagsRef = vi.hoisted(() => ({
  current: {
    lighting_studio_enabled: true,
    home_telnet_config_actions_enabled: false,
    home_telnet_drive_actions_enabled: false,
    home_telnet_printer_actions_enabled: false,
    home_telnet_power_cycle_enabled: false,
    home_telnet_reu_snapshot_enabled: true,
    ram_snapshots_enabled: true,
  } as Record<string, boolean>,
}));

vi.mock("@/hooks/useFeatureFlags", () => ({
  useFeatureFlagValue: () => false,
  useFeatureFlag: (key: string) => ({ value: featureFlagsRef.current[key] ?? true }),
  // Read by Home's Listen and play block, which resolves its tiles through the search registry.
  useFeatureFlags: () => ({ flags: featureFlagsRef.current }),
}));

const {
  toastSpy,
  reportUserErrorSpy,
  addErrorLogSpy,
  clearRamAndRebootSpy,
  executeTelnetActionSpy,
  rebootKeepRamSpy,
  toggleMenuSpy,
  selectRamDumpFolderSpy,
  saveRamDumpFolderConfigSpy,
  createSnapshotSpy,
  createCpuSnapshotSpy,
  loadMemoryRangesSpy,
  deleteSnapshotFromStoreSpy,
  updateSnapshotLabelSpy,
  snapshotEntryToBytesSpy,
  getCurrentPlaybackSnapshotLabelSpy,
  reuWorkflowSaveSnapshotSpy,
  reuWorkflowRestoreSnapshotSpy,
  capturedReuWorkflowDepsRef,
  capturedConfigWorkflowDepsRef,
  selectedDeviceHostRef,
  configWorkflowSaveSnapshotSpy,
  configWorkflowApplyLocalSnapshotSpy,
  pickConfigSnapshotFileSpy,
  publishMachineTakeoverSpy,
  telnetState,
  deviceControlErrorState,
} = vi.hoisted(() => ({
  toastSpy: vi.fn(),
  reportUserErrorSpy: vi.fn(),
  addErrorLogSpy: vi.fn(),
  clearRamAndRebootSpy: vi.fn(),
  executeTelnetActionSpy: vi.fn(),
  rebootKeepRamSpy: vi.fn(),
  toggleMenuSpy: vi.fn(),
  selectRamDumpFolderSpy: vi.fn(),
  saveRamDumpFolderConfigSpy: vi.fn(),
  createSnapshotSpy: vi.fn(),
  createCpuSnapshotSpy: vi.fn(),
  loadMemoryRangesSpy: vi.fn(),
  deleteSnapshotFromStoreSpy: vi.fn(),
  updateSnapshotLabelSpy: vi.fn(),
  snapshotEntryToBytesSpy: vi.fn(),
  getCurrentPlaybackSnapshotLabelSpy: vi.fn(),
  reuWorkflowSaveSnapshotSpy: vi.fn(),
  reuWorkflowRestoreSnapshotSpy: vi.fn(),
  capturedReuWorkflowDepsRef: { current: null as any },
  capturedConfigWorkflowDepsRef: { current: null as any },
  selectedDeviceHostRef: { current: "c64u" },
  configWorkflowSaveSnapshotSpy: vi.fn(),
  configWorkflowApplyLocalSnapshotSpy: vi.fn(),
  pickConfigSnapshotFileSpy: vi.fn(),
  publishMachineTakeoverSpy: vi.fn().mockResolvedValue(undefined),
  telnetState: {
    isBusy: false,
    activeActionId: null as string | null,
    isAvailable: true,
    getActionSupport: vi.fn((actionId: string) => ({
      actionId,
      status: "supported" as const,
      reason: null,
      target: {
        categoryLabel:
          actionId === "saveReuMemory"
            ? "C64 Machine"
            : actionId === "saveConfigToFile" || actionId === "clearFlashConfig"
              ? "Configuration"
              : "Power & Reset",
        actionLabel:
          actionId === "saveReuMemory"
            ? "Save REU Memory"
            : actionId === "saveConfigToFile"
              ? "Save to File"
              : actionId === "clearFlashConfig"
                ? "Clear Flash Config"
                : "Power Cycle",
        source: "initial" as const,
      },
    })),
  },
  deviceControlErrorState: {
    isDeviceControlError: (error: unknown) =>
      error instanceof Error && "operation" in error && "transport" in error && "endpoint" in error,
  },
}));

vi.mock("@/hooks/useC64Connection", () => ({
  VISIBLE_C64_QUERY_OPTIONS: {
    intent: "user",
    refetchOnMount: "always",
  },
  useC64Categories: () => ({ data: undefined, isPlaceholderData: false }),
  useC64Connection: () => ({
    status: {
      isConnected: true,
      isConnecting: false,
      deviceInfo: {
        product: "C64U",
        hostname: "c64u",
        firmware_version: "3.12",
        fpga_version: "1.0",
        core_version: "1.0",
        unique_id: "C64U-1",
      },
    },
  }),
  useConnectionRoutingEpoch: () => 0,
  useC64Drives: () => ({
    data: {
      drives: [{ a: { enabled: true } }, { b: { enabled: true } }],
    },
  }),
  useC64ConfigItem: () => ({ data: undefined, isLoading: false }),
  useC64ConfigItems: () => ({ data: undefined }),
  useC64MachineControl: () => ({
    reset: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    reboot: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    pause: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    resume: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    powerOff: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    menuButton: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    saveConfig: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    loadConfig: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
    resetConfig: {
      mutateAsync: vi.fn().mockResolvedValue(undefined),
      isPending: false,
    },
  }),
}));

vi.mock("@/hooks/useAppConfigState", () => ({
  useAppConfigState: () => ({
    appConfigs: [],
    hasChanges: false,
    isApplying: false,
    isSaving: false,
    revertToInitial: vi.fn(),
    saveCurrentConfig: vi.fn(),
    loadAppConfig: vi.fn(),
    renameAppConfig: vi.fn(),
    deleteAppConfig: vi.fn(),
  }),
}));

vi.mock("@/hooks/useActionTrace", () => ({
  useActionTrace: () => Object.assign((fn: (...args: any[]) => any) => fn, { scope: vi.fn() }),
}));

vi.mock("@/components/ThemeProvider", () => ({
  useThemeContext: () => ({
    theme: "light",
    setTheme: vi.fn(),
  }),
}));

const buildRouter = (ui: JSX.Element) =>
  createMemoryRouter([{ path: "*", element: ui }], {
    initialEntries: ["/"],
    future: {
      v7_startTransition: true,
      v7_relativeSplatPath: true,
    },
  });

const renderWithRouter = (ui: JSX.Element) =>
  render(
    <RouterProvider
      router={buildRouter(ui)}
      future={{
        v7_startTransition: true,
        v7_relativeSplatPath: true,
      }}
    />,
  );

/**
 * Home is now a set of collapsible cards, so a card's controls are not in the DOM until
 * its section is opened. These tests are about what those controls do, not about the
 * collapse itself, so every section is opened right after render.
 */
const expandAllSections = () => {
  const toggles = screen.queryAllByTestId(/^home-section-toggle-/);
  toggles.forEach((toggle) => {
    if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  });
};

const renderHomePage = () => {
  const result = renderWithRouter(<HomePage />);
  expandAllSections();
  return result;
};

const confirmMachineAction = (name: string) => {
  const dialog = screen.getByRole("dialog", { name: `${name}?` });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
};

/**
 * Opens the Power sheet and returns it.
 *
 * Reboot, Reboot (Clr Mem), Power Cycle and Power Off are rows of this sheet rather than tiles of
 * the grid. A test that asserts one of them is ABSENT has to open the sheet too, or it passes
 * because the sheet is closed rather than because the row is gone.
 */
const openPowerSheet = () => {
  fireEvent.click(screen.getByTestId("home-power-actions"));
  return screen.getByTestId("home-power-sheet");
};

vi.mock("@/hooks/use-toast", () => ({
  toast: toastSpy,
  useToast: () => ({ toasts: [], dismiss: vi.fn() }),
}));

vi.mock("@/lib/uiErrors", () => ({
  reportUserError: reportUserErrorSpy,
}));

vi.mock("@/lib/logging", async () => {
  const actual = await vi.importActual<typeof import("@/lib/logging")>("@/lib/logging");
  return {
    ...actual,
    addErrorLog: addErrorLogSpy,
  };
});

vi.mock("@/lib/c64api", () => ({
  getC64API: () => ({ getDeviceHost: () => "c64u" }),
  resolveDeviceHostFromStorage: () => selectedDeviceHostRef.current,
  getC64APIConfigSnapshot: () => ({ deviceHost: selectedDeviceHostRef.current }),
}));

vi.mock("@/hooks/useInteractiveConfigWrite", () => ({
  useInteractiveConfigWrite: () => ({ write: vi.fn(), isPending: false }),
}));

vi.mock("@/lib/native/platform", () => ({
  getPlatform: () => "android",
  isNativePlatform: () => true,
}));

vi.mock("@/lib/machine/ramOperations", () => ({
  FULL_RAM_SIZE_BYTES: 0x10000,
  clearRamAndReboot: clearRamAndRebootSpy,
  loadMemoryRanges: loadMemoryRangesSpy,
}));

vi.mock("@/lib/deviceInteraction/machineTakeoverEvent", () => ({
  publishMachineTakeover: publishMachineTakeoverSpy,
}));

vi.mock("@/lib/machine/ramDumpStorage", () => ({
  selectRamDumpFolder: selectRamDumpFolderSpy,
  ensureRamDumpFolder: vi.fn().mockResolvedValue({
    treeUri: "content://ram-dumps",
    rootName: "RAM DUMPS",
    selectedAt: "2026-01-01T00:00:00.000Z",
    displayPath: "content://ram-dumps",
  }),
}));

vi.mock("@/lib/config/ramDumpFolderStore", () => ({
  loadRamDumpFolderConfig: () => null,
  saveRamDumpFolderConfig: saveRamDumpFolderConfigSpy,
  deriveRamDumpFolderDisplayPath: (treeUri: string) => treeUri,
}));

vi.mock("@/lib/snapshot/snapshotCreation", () => ({
  createSnapshot: createSnapshotSpy,
  createCpuSnapshot: createCpuSnapshotSpy,
  CpuSnapshotUnsupportedError: class CpuSnapshotUnsupportedError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "CpuSnapshotUnsupportedError";
    }
  },
}));

vi.mock("@/lib/snapshot/cpu/captureEngine", () => ({
  CpuCaptureFailedError: class CpuCaptureFailedError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "CpuCaptureFailedError";
    }
  },
}));

vi.mock("@/lib/snapshot/cpu/cpuSnapshot", () => ({
  restoreCpuSnapshotFromDecoded: vi.fn(),
}));

vi.mock("@/lib/snapshot/snapshotStore", () => ({
  useSnapshotStore: () => ({ snapshots: [], snapshotsByType: vi.fn().mockReturnValue([]) }),
  deleteSnapshotFromStore: deleteSnapshotFromStoreSpy,
  updateSnapshotLabel: updateSnapshotLabelSpy,
  snapshotEntryToBytes: snapshotEntryToBytesSpy,
  saveSnapshotToStore: vi.fn(),
  loadSnapshotStore: vi.fn().mockReturnValue([]),
}));

vi.mock("@/lib/snapshot/currentPlaybackSnapshotLabel", () => ({
  getCurrentPlaybackSnapshotLabel: getCurrentPlaybackSnapshotLabelSpy,
}));

vi.mock("@/lib/reu/reuSnapshotStore", () => ({
  useReuSnapshotStore: () => ({ snapshots: [] }),
  deleteReuSnapshotFromStore: vi.fn(),
  updateReuSnapshotLabel: vi.fn(),
}));

vi.mock("@/lib/reu/reuSnapshotStorage", () => ({
  deleteReuSnapshotFile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/reu/reuWorkflow", () => ({
  createReuWorkflow: (deps: unknown) => {
    capturedReuWorkflowDepsRef.current = deps;
    return {
      saveSnapshot: reuWorkflowSaveSnapshotSpy,
      restoreSnapshot: reuWorkflowRestoreSnapshotSpy,
    };
  },
}));

vi.mock("@/lib/reu/reuTelnetWorkflow", () => ({
  saveRemoteReuFromTemp: vi.fn(),
  restoreRemoteReuFromTemp: vi.fn(),
  restoreRemoteReu: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/config/configWorkflow", () => ({
  createConfigWorkflow: (deps: unknown) => {
    capturedConfigWorkflowDepsRef.current = deps;
    return {
      saveSnapshot: configWorkflowSaveSnapshotSpy,
      applyLocalSnapshot: configWorkflowApplyLocalSnapshotSpy,
      applyRemoteSnapshot: vi.fn(),
    };
  },
}));

vi.mock("@/lib/config/configTelnetWorkflow", () => ({
  saveRemoteConfigFromTemp: vi.fn(),
  applyRemoteConfigFromTemp: vi.fn(),
  applyRemoteConfigFromPath: vi.fn(),
}));

vi.mock("@/lib/config/configSnapshotStorage", () => ({
  persistConfigSnapshotFile: vi.fn(),
  pickConfigSnapshotFile: pickConfigSnapshotFileSpy,
}));

vi.mock("@/lib/ftp/ftpClient", () => ({
  listFtpDirectory: vi.fn(),
  readFtpFile: vi.fn(),
  writeFtpFile: vi.fn(),
}));

vi.mock("@/lib/ftp/ftpConfig", () => ({
  getStoredFtpPort: () => 21,
}));

vi.mock("@/lib/secureStorage", () => ({
  getPassword: async () => (selectedDeviceHostRef.current === "c64u" ? "secret" : "other-secret"),
}));

vi.mock("@/lib/c64api/hostConfig", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/c64api/hostConfig")>()),
  stripPortFromDeviceHost: (host: string) => host,
}));

vi.mock("@/lib/telnet/telnetSession", () => ({
  createTelnetSession: vi.fn(),
}));

vi.mock("@/lib/telnet/telnetClient", () => ({
  createTelnetClient: vi.fn(),
}));

vi.mock("@/lib/telnet/telnetConfig", () => ({
  getStoredTelnetPort: () => 23,
}));

vi.mock("@/lib/snapshot/snapshotFormat", () => ({
  decodeSnapshot: vi.fn().mockReturnValue({
    version: 1,
    snapshotType: "program",
    timestamp: 0,
    ranges: [],
    blocks: [],
    metadata: { snapshot_type: "program", display_ranges: [], created_at: "" },
  }),
}));

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: vi.fn().mockResolvedValue(undefined),
    fetchQuery: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@/pages/home/SidCard", () => ({
  SidCard: () => <div data-testid="sid-card" />,
}));

vi.mock("@/pages/home/DriveCard", () => ({
  DriveCard: () => <div data-testid="drive-card" />,
}));

vi.mock("@/hooks/useTelnetActions", () => ({
  useTelnetActions: () => ({
    isBusy: telnetState.isBusy,
    activeActionId: telnetState.activeActionId,
    executeAction: executeTelnetActionSpy,
    isAvailable: telnetState.isAvailable,
    discoveryState: "ready",
    discoveryError: null,
    actionSupport: {},
    getActionSupport: telnetState.getActionSupport,
  }),
}));

vi.mock("@/lib/deviceControl/deviceControl", () => ({
  useDeviceControl: () => ({
    toggleMenu: toggleMenuSpy,
    rebootKeepRam: rebootKeepRamSpy,
    resetMenuState: vi.fn(),
    getMenuState: vi.fn().mockReturnValue(false),
  }),
  isDeviceControlError: deviceControlErrorState.isDeviceControlError,
}));

describe("HomePage RAM actions", () => {
  vi.setConfig({ testTimeout: 15000 });

  beforeEach(() => {
    selectedDeviceHostRef.current = "c64u";
    vi.clearAllMocks();
    featureFlagsRef.current = {
      lighting_studio_enabled: true,
      home_telnet_config_actions_enabled: false,
      home_telnet_drive_actions_enabled: false,
      home_telnet_printer_actions_enabled: false,
      home_telnet_power_cycle_enabled: false,
      home_telnet_clear_ram_reboot_enabled: false,
      home_telnet_reu_snapshot_enabled: true,
      ram_snapshots_enabled: true,
    };
    (globalThis as any).__APP_VERSION__ = "test";
    (globalThis as any).__GIT_SHA__ = "deadbeef";
    (globalThis as any).__BUILD_TIME__ = "";
    clearRamAndRebootSpy.mockResolvedValue(undefined);
    executeTelnetActionSpy.mockResolvedValue(undefined);
    rebootKeepRamSpy.mockResolvedValue({
      operation: "rebootKeepRam",
      transport: "REST",
      endpoint: "PUT /v1/machine:reboot",
      response: { errors: [] },
      menuOpen: false,
    });
    toggleMenuSpy.mockResolvedValue({
      operation: "toggleMenu",
      transport: "REST",
      endpoint: "PUT /v1/machine:menu_button",
      response: { errors: [] },
      menuOpen: true,
    });
    createSnapshotSpy.mockResolvedValue({ displayTimestamp: "2026-01-01 12:00:00" });
    createCpuSnapshotSpy.mockResolvedValue({
      displayTimestamp: "2026-01-01 12:00:00",
      cpu: { pc: 0xc000, a: 0, x: 0, y: 0, sp: 0xf6, p: 0x30 },
      captureMethod: "rli",
    });
    reuWorkflowSaveSnapshotSpy.mockResolvedValue({
      metadata: { content_name: "capture.reu" },
      snapshotType: "reu",
    });
    reuWorkflowRestoreSnapshotSpy.mockResolvedValue(undefined);
    configWorkflowSaveSnapshotSpy.mockResolvedValue({
      fileName: "c64u-config-2026-03-29.cfg",
      createdAt: "2026-03-29T00:00:00.000Z",
      sizeBytes: 42,
      remoteFileName: "CONFIG.CFG",
      storage: { kind: "android-tree", treeUri: "content://cfg", path: "/c64u-config-2026-03-29.cfg" },
    });
    configWorkflowApplyLocalSnapshotSpy.mockResolvedValue({
      remoteFileName: "picked.cfg",
      remotePath: "/Temp/picked.cfg",
    });
    pickConfigSnapshotFileSpy.mockResolvedValue({
      name: "picked.cfg",
      sizeBytes: 16,
      modifiedAt: "2026-03-29T00:00:00.000Z",
      bytes: new Uint8Array([1, 2, 3]),
    });
    getCurrentPlaybackSnapshotLabelSpy.mockReturnValue(undefined);
    loadMemoryRangesSpy.mockResolvedValue(undefined);
    telnetState.isBusy = false;
    telnetState.activeActionId = null;
    telnetState.isAvailable = true;
    telnetState.getActionSupport.mockImplementation((actionId: string) => ({
      actionId,
      status: "supported",
      reason: null,
      target: {
        categoryLabel: actionId === "saveReuMemory" ? "C64 Machine" : "Power & Reset",
        actionLabel:
          actionId === "saveReuMemory"
            ? "Save REU Memory"
            : actionId === "saveConfigToFile"
              ? "Save to File"
              : actionId === "clearFlashConfig"
                ? "Clear Flash Config"
                : "Power Cycle",
        source: "initial",
      },
    }));
  });

  it("runs quick reboot through REST without telnet", async () => {
    renderHomePage();

    fireEvent.click(within(openPowerSheet()).getByTestId("home-power-action-reboot"));
    confirmMachineAction("Reboot");

    await waitFor(() => expect(rebootKeepRamSpy).toHaveBeenCalled(), { timeout: 5000 });
    expect(executeTelnetActionSpy).not.toHaveBeenCalled();
    await waitFor(
      () =>
        expect(toastSpy).toHaveBeenCalledWith({
          title: "Machine rebooting",
        }),
      { timeout: 5000 },
    );
    // HARD18-022 (M3): stop any armed Play session in place instead of
    // letting auto-advance relaunch content on the freshly reset machine.
    await waitFor(() =>
      expect(publishMachineTakeoverSpy).toHaveBeenCalledWith(expect.objectContaining({ reason: "home-reset" })),
    );
  }, 15000);

  it("keeps quick reboot and clear-ram reboot visibly distinct", async () => {
    featureFlagsRef.current.home_telnet_clear_ram_reboot_enabled = true;
    renderHomePage();

    const sheet = openPowerSheet();
    expect(within(sheet).getByTestId("home-power-action-reboot")).toBeInTheDocument();
    expect(within(sheet).getByTestId("home-power-action-rebootClearMemory")).toHaveTextContent(/^Reboot \(Clr Mem\)/);
  });

  it("disables the Power tile while a telnet action is already busy", () => {
    telnetState.isBusy = true;
    renderHomePage();

    // Every row of the Power sheet is disabled while Telnet is busy, so the tile that opens it is
    // disabled too rather than offering a sheet with nothing usable in it.
    const powerTile = screen.getByTestId("home-power-actions");
    expect(powerTile).toBeDisabled();

    fireEvent.click(powerTile);

    expect(screen.queryByTestId("home-power-sheet")).toBeNull();
    expect(executeTelnetActionSpy).not.toHaveBeenCalled();
    expect(rebootKeepRamSpy).not.toHaveBeenCalled();
  });

  it("runs power cycle through telnet", async () => {
    featureFlagsRef.current.home_telnet_power_cycle_enabled = true;
    renderHomePage();

    fireEvent.click(within(openPowerSheet()).getByTestId("home-power-action-power-cycle"));
    confirmMachineAction("Power Cycle");

    await waitFor(() => expect(executeTelnetActionSpy).toHaveBeenCalledWith("powerCycle"), { timeout: 5000 });
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: "Power cycled" }), { timeout: 5000 });
    // HARD18-022 (M3): see the quick-reboot test above.
    await waitFor(() =>
      expect(publishMachineTakeoverSpy).toHaveBeenCalledWith(expect.objectContaining({ reason: "home-reset" })),
    );
  });

  it("keeps telnet quick actions visible before capability discovery completes", () => {
    featureFlagsRef.current.home_telnet_power_cycle_enabled = true;
    featureFlagsRef.current.home_telnet_clear_ram_reboot_enabled = true;
    telnetState.getActionSupport.mockImplementation((actionId: string) => ({
      actionId,
      status: "unknown" as const,
      reason: "Discovering Telnet actions on the connected device.",
      target: null,
    }));

    renderHomePage();

    const sheet = openPowerSheet();
    expect(within(sheet).getByTestId("home-power-action-power-cycle")).toBeInTheDocument();
    expect(within(sheet).getByTestId("home-power-action-rebootClearMemory")).toBeInTheDocument();
  });

  it("runs clear-ram reboot through telnet when the flag is enabled", async () => {
    featureFlagsRef.current.home_telnet_clear_ram_reboot_enabled = true;
    renderHomePage();

    fireEvent.click(within(openPowerSheet()).getByTestId("home-power-action-rebootClearMemory"));
    confirmMachineAction("Reboot (Clr Mem)");

    await waitFor(() => expect(executeTelnetActionSpy).toHaveBeenCalledWith("rebootClearMemory"), { timeout: 5000 });
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: "Machine rebooting" }), { timeout: 5000 });
  });

  it("hides clear-ram reboot when the flag is off", () => {
    renderHomePage();

    expect(within(openPowerSheet()).queryByTestId("home-power-action-rebootClearMemory")).toBeNull();
  });

  it("hides clear-ram reboot when telnet is unavailable", () => {
    featureFlagsRef.current.home_telnet_clear_ram_reboot_enabled = true;
    telnetState.isAvailable = false;
    renderHomePage();

    expect(within(openPowerSheet()).queryByTestId("home-power-action-rebootClearMemory")).toBeNull();
  });

  it("hides telnet-only home controls when telnet is unavailable", () => {
    telnetState.isAvailable = false;
    renderHomePage();

    expect(within(openPowerSheet()).queryByTestId("home-power-action-power-cycle")).toBeNull();
    expect(screen.queryByTestId("home-config-clear-flash")).toBeNull();
  });

  it("hides Power Cycle when discovery marks it unsupported", () => {
    telnetState.getActionSupport.mockImplementation((actionId: string) => {
      if (actionId === "powerCycle") {
        return {
          actionId,
          status: "unsupported",
          reason: "Power Cycle is not available on Ultimate 64 Elite 3.14e.",
          target: null,
        };
      }
      return {
        actionId,
        status: "supported",
        reason: null,
        target: {
          categoryLabel: "C64 Machine",
          actionLabel: "Save REU Memory",
          source: "initial",
        },
      };
    });

    renderHomePage();

    expect(within(openPowerSheet()).queryByTestId("home-power-action-power-cycle")).toBeNull();
    expect(screen.queryByTestId("home-machine-note-powerCycle")).toBeNull();
  });

  it("opens the Backup dialog when the Backup button is clicked", async () => {
    renderHomePage();

    fireEvent.click(screen.getByTestId("home-save-ram"));

    await waitFor(() => expect(screen.getByTestId("save-ram-dialog")).toBeInTheDocument());
  }, 15000);

  it("saves config to a local file through the shared config workflow", async () => {
    featureFlagsRef.current.home_telnet_config_actions_enabled = true;
    renderHomePage();

    fireEvent.click(screen.getByTestId("home-config-save-file"));

    await waitFor(() => expect(configWorkflowSaveSnapshotSpy).toHaveBeenCalled(), { timeout: 5000 });
    expect(executeTelnetActionSpy).not.toHaveBeenCalledWith("saveConfigToFile");
    expect(toastSpy).toHaveBeenCalledWith({
      title: "Config saved to file",
      description: "c64u-config-2026-03-29.cfg",
    });
  });

  it("loads config from a local file through the shared config workflow", async () => {
    featureFlagsRef.current.home_telnet_config_actions_enabled = true;
    renderHomePage();

    fireEvent.click(screen.getByTestId("home-config-load-file"));

    await waitFor(() => expect(pickConfigSnapshotFileSpy).toHaveBeenCalled(), { timeout: 5000 });
    await waitFor(
      () => expect(configWorkflowApplyLocalSnapshotSpy).toHaveBeenCalledWith("picked.cfg", new Uint8Array([1, 2, 3])),
      { timeout: 5000 },
    );
    expect(toastSpy).toHaveBeenCalledWith({
      title: "Config loaded from file",
      description: "picked.cfg",
    });
  });

  it("saves program snapshot and shows toast when Program type is selected", async () => {
    renderHomePage();

    fireEvent.click(screen.getByTestId("home-save-ram"));
    await waitFor(() => expect(screen.getByTestId("save-ram-dialog")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("save-ram-type-program"));

    await waitFor(() =>
      expect(createSnapshotSpy).toHaveBeenCalledWith(expect.objectContaining({ getDeviceHost: expect.any(Function) }), {
        type: "program",
        customRanges: undefined,
        label: undefined,
        contentName: undefined,
        alreadyPaused: false,
      }),
    );
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Snapshot saved" }));
  }, 15000);

  it("captures a CPU+RAM snapshot when the CPU+RAM type is selected", async () => {
    renderHomePage();

    fireEvent.click(screen.getByTestId("home-save-ram"));
    await waitFor(() => expect(screen.getByTestId("save-ram-dialog")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("save-ram-type-cpu"));

    await waitFor(() => expect(createCpuSnapshotSpy).toHaveBeenCalled());
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "CPU + RAM snapshot saved" })),
    );
  }, 15000);

  it("opens Snapshot Manager dialog when the Restore button is clicked", async () => {
    renderHomePage();

    fireEvent.click(screen.getByTestId("home-load-ram"));

    await waitFor(() => expect(screen.getByTestId("snapshot-manager-dialog")).toBeInTheDocument());
  }, 15000);

  it("shows empty state in Snapshot Manager when no snapshots exist", async () => {
    renderHomePage();

    fireEvent.click(screen.getByTestId("home-load-ram"));

    await waitFor(() => expect(screen.getByTestId("snapshot-empty")).toBeInTheDocument());
  }, 15000);

  it("runs Save REU through the REU workflow instead of the generic Telnet action", async () => {
    renderHomePage();

    fireEvent.click(screen.getByTestId("home-machine-inline-saveReuMemory"));

    await waitFor(() => expect(reuWorkflowSaveSnapshotSpy).toHaveBeenCalled(), { timeout: 5000 });
    expect(executeTelnetActionSpy).not.toHaveBeenCalledWith("saveReuMemory");
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "REU snapshot saved",
      }),
    );
  });

  it("createHomeReuWorkflow's listRemoteStorageRoots lists top-level FTP directories (HARD18-014)", async () => {
    const { listFtpDirectory } = await import("@/lib/ftp/ftpClient");
    (listFtpDirectory as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      entries: [
        { type: "dir", name: "SD2" },
        { type: "dir", name: "Temp" },
        { type: "file", name: "readme.txt" },
      ],
    });

    renderHomePage();
    fireEvent.click(screen.getByTestId("home-machine-inline-saveReuMemory"));
    await waitFor(() => expect(reuWorkflowSaveSnapshotSpy).toHaveBeenCalled(), { timeout: 5000 });

    const deps = capturedReuWorkflowDepsRef.current;
    expect(deps).toBeTruthy();
    await expect(deps.listRemoteStorageRoots()).resolves.toEqual(["SD2", "Temp"]);
    expect(listFtpDirectory).toHaveBeenCalledWith(expect.objectContaining({ path: "/" }));
  });

  it("createHomeReuWorkflow's runRestoreRemoteReu delegates to restoreRemoteReu over the REU telnet session (HARD18-014)", async () => {
    const { restoreRemoteReu } = await import("@/lib/reu/reuTelnetWorkflow");
    const { createTelnetSession } = await import("@/lib/telnet/telnetSession");
    const fakeSession = {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
    };
    (createTelnetSession as ReturnType<typeof vi.fn>).mockReturnValue(fakeSession);
    telnetState.isAvailable = true;

    renderHomePage();
    fireEvent.click(screen.getByTestId("home-machine-inline-saveReuMemory"));
    await waitFor(() => expect(reuWorkflowSaveSnapshotSpy).toHaveBeenCalled(), { timeout: 5000 });

    const deps = capturedReuWorkflowDepsRef.current;
    expect(deps).toBeTruthy();
    await deps.runRestoreRemoteReu("c64commander-reu-preload.reu", "preload-on-startup", "SD2");

    expect(restoreRemoteReu).toHaveBeenCalledWith(
      fakeSession,
      "c64commander-reu-preload.reu",
      "preload-on-startup",
      "SD2",
    );
    expect(fakeSession.connect).toHaveBeenCalled();
    expect(fakeSession.disconnect).toHaveBeenCalled();
  });

  it("keeps every REU workflow step on the device selected when the workflow started", async () => {
    const { listFtpDirectory, readFtpFile } = await import("@/lib/ftp/ftpClient");
    (listFtpDirectory as ReturnType<typeof vi.fn>).mockResolvedValue({ entries: [] });
    (readFtpFile as ReturnType<typeof vi.fn>).mockResolvedValue({ data: "" });
    const { createTelnetSession } = await import("@/lib/telnet/telnetSession");
    const fakeSession = {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
    };
    (createTelnetSession as ReturnType<typeof vi.fn>).mockReturnValue(fakeSession);

    renderHomePage();
    fireEvent.click(screen.getByTestId("home-machine-inline-saveReuMemory"));
    await waitFor(() => expect(reuWorkflowSaveSnapshotSpy).toHaveBeenCalled(), { timeout: 5000 });
    selectedDeviceHostRef.current = "other-ultimate";

    const deps = capturedReuWorkflowDepsRef.current;
    await deps.listRemoteTempFiles();
    await deps.readRemoteFile("/Temp/capture.reu");
    await deps.runRestoreRemoteReu("capture.reu", "load-into-reu", "SD2");

    expect(listFtpDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ host: "c64u", password: "secret", path: "/Temp" }),
    );
    expect(readFtpFile).toHaveBeenCalledWith(
      expect.objectContaining({ host: "c64u", password: "secret", path: "/Temp/capture.reu" }),
    );
    expect(fakeSession.connect).toHaveBeenCalledWith("c64u", 23, "secret");
  });

  it("keeps every config file workflow step on the device selected when the workflow started", async () => {
    featureFlagsRef.current.home_telnet_config_actions_enabled = true;
    const { writeFtpFile } = await import("@/lib/ftp/ftpClient");
    (writeFtpFile as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const { createTelnetSession } = await import("@/lib/telnet/telnetSession");
    const fakeSession = {
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
    };
    (createTelnetSession as ReturnType<typeof vi.fn>).mockReturnValue(fakeSession);

    renderHomePage();
    fireEvent.click(screen.getByTestId("home-config-save-file"));
    await waitFor(() => expect(configWorkflowSaveSnapshotSpy).toHaveBeenCalled(), { timeout: 5000 });
    selectedDeviceHostRef.current = "other-ultimate";

    const deps = capturedConfigWorkflowDepsRef.current;
    await deps.writeRemoteFile("/Temp/picked.cfg", new Uint8Array([1]));
    await deps.runApplyRemoteConfig("picked.cfg");

    expect(writeFtpFile).toHaveBeenCalledWith(
      expect.objectContaining({ host: "c64u", password: "secret", path: "/Temp/picked.cfg" }),
    );
    expect(fakeSession.connect).toHaveBeenCalledWith("c64u", 23, "secret");
  });

  it("shows the REU progress dialog while save is running and closes it after success", async () => {
    let resolveSave: ((value: { metadata: { content_name: string }; snapshotType: "reu" }) => void) | undefined;
    reuWorkflowSaveSnapshotSpy.mockImplementationOnce((onProgress?: (state: any) => void) => {
      onProgress?.({
        step: "saving-reu",
        title: "Saving REU on the Ultimate",
        description: "The menu action is running in /Temp.",
        progress: 20,
      });
      return new Promise((resolve) => {
        resolveSave = resolve;
      });
    });

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-machine-inline-saveReuMemory"));

    const dialog = await screen.findByTestId("reu-progress-dialog");
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("Saving REU on the Ultimate")).toBeInTheDocument();
    expect(screen.getByText("This can take around 30 seconds.")).toBeInTheDocument();

    resolveSave?.({
      metadata: { content_name: "capture.reu" },
      snapshotType: "reu",
    });

    await waitFor(() => expect(screen.queryByTestId("reu-progress-dialog")).not.toBeInTheDocument());
  });

  it("closes the REU progress dialog and reports the error when save fails", async () => {
    reuWorkflowSaveSnapshotSpy.mockImplementationOnce(async (onProgress?: (state: any) => void) => {
      onProgress?.({
        step: "waiting-for-file",
        title: "Waiting for REU file",
        description: "The Ultimate can take around 30 seconds to finish saving the REU image.",
        progress: 40,
      });
      throw new Error("Timed out waiting for the new REU file in /Temp.");
    });

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-machine-inline-saveReuMemory"));

    await waitFor(() =>
      expect(reportUserErrorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "HOME_SAVE_REU",
          title: "Save REU failed",
          description: "Timed out waiting for the new REU file in /Temp.",
        }),
      ),
    );
    expect(screen.queryByTestId("reu-progress-dialog")).not.toBeInTheDocument();
  });
});
