/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { flushLazyConnectionHelp } from "../components/flushLazyConnectionHelp";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterProvider, createMemoryRouter } from "react-router-dom";
import HomePage from "../../../src/pages/HomePage";
import { resetSavedDevicesCacheForTests } from "@/lib/savedDevices/store";
import { readSectionStates } from "@/lib/ui/collapsibleSectionStore";
import {
  recordManualHost,
  recordProbeOutcome,
  resetConnectionHelpStateForTests,
} from "@/lib/connection/connectionHelpState";
import { clearRamDumpFolderConfig, saveRamDumpFolderConfig } from "../../../src/lib/config/ramDumpFolderStore";
import * as ramDumpStorage from "../../../src/lib/machine/ramDumpStorage";
import {
  getMachineExecutionSnapshot,
  resetMachineExecution,
  setMachineExecutionPaused,
} from "../../../src/lib/deviceInteraction/machineExecutionStore";

const featureFlagsRef = vi.hoisted(() => ({
  current: {
    lighting_studio_enabled: true,
    home_telnet_config_actions_enabled: false,
    home_telnet_drive_actions_enabled: false,
    home_telnet_printer_actions_enabled: false,
    home_telnet_power_cycle_enabled: false,
    home_telnet_clear_ram_reboot_enabled: false,
    home_telnet_reu_snapshot_enabled: true,
    ram_snapshots_enabled: true,
  } as Record<string, boolean>,
}));

vi.mock("@/hooks/useFeatureFlags", () => ({
  useFeatureFlag: (key: string) => ({ value: featureFlagsRef.current[key] ?? true }),
  useFeatureFlagValue: (key: string) => featureFlagsRef.current[key] ?? true,
  // Read by Home's Listen and play block, which resolves its tiles through the search registry.
  useFeatureFlags: () => ({ flags: featureFlagsRef.current }),
}));

const {
  toastSpy,
  reportUserErrorSpy,
  c64ApiMockRef,
  queryClientMockRef,
  sidSocketsPayloadRef,
  sidAddressingPayloadRef,
  audioMixerPayloadRef,
  streamPayloadRef,
  driveASettingsPayloadRef,
  driveBSettingsPayloadRef,
  u64SettingsPayloadRef,
  c64CartridgePayloadRef,
  ledStripPayloadRef,
  userInterfacePayloadRef,
  keyboardLightingPayloadRef,
  statusPayloadRef,
  drivesPayloadRef,
  machineControlPayloadRef,
  appConfigStatePayloadRef,
  deviceControlPayloadRef,
  interactiveWriteMockRef,
  enabledConfigReadsRef,
} = vi.hoisted(() => ({
  enabledConfigReadsRef: { current: new Set<string>() },
  toastSpy: vi.fn(),
  reportUserErrorSpy: vi.fn(),
  c64ApiMockRef: {
    current: {
      setConfigValue: vi.fn().mockResolvedValue({}),
      resetDrive: vi.fn().mockResolvedValue({}),
      writeMemory: vi.fn().mockResolvedValue({}),
    },
  },
  queryClientMockRef: {
    current: {
      invalidateQueries: vi.fn().mockResolvedValue(undefined),
      fetchQuery: vi.fn().mockResolvedValue(undefined),
    },
  },
  sidSocketsPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  sidAddressingPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  audioMixerPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  streamPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  driveASettingsPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  driveBSettingsPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  u64SettingsPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  c64CartridgePayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  ledStripPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  userInterfacePayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  keyboardLightingPayloadRef: {
    current: undefined as Record<string, unknown> | undefined,
  },
  statusPayloadRef: {
    current: {
      isConnected: true,
      isConnecting: false,
      deviceInfo: null as null | {
        product: string;
        hostname: string;
        firmware_version: string;
        fpga_version: string;
        // Integrated computers (U64 family / C64U) report core_version; U2 cartridges omit it.
        core_version?: string;
        unique_id: string;
      },
    },
  },
  drivesPayloadRef: {
    current: {
      drives: [] as Array<
        Record<
          string,
          {
            enabled?: boolean;
            image_file?: string;
            bus_id?: number;
            type?: string;
          }
        >
      >,
    },
  },
  machineControlPayloadRef: {
    current: {
      reset: { mutateAsync: vi.fn(), isPending: false },
      reboot: { mutateAsync: vi.fn(), isPending: false },
      pause: { mutateAsync: vi.fn(), isPending: false },
      resume: { mutateAsync: vi.fn(), isPending: false },
      powerOff: { mutateAsync: vi.fn(), isPending: false },
      menuButton: { mutateAsync: vi.fn(), isPending: false },
      saveConfig: { mutateAsync: vi.fn(), isPending: false },
      loadConfig: { mutateAsync: vi.fn(), isPending: false },
      resetConfig: { mutateAsync: vi.fn(), isPending: false },
    },
  },
  appConfigStatePayloadRef: {
    current: {
      appConfigs: [] as Array<{ id: string; name: string; savedAt: string }>,
      hasChanges: false,
      isApplying: false,
      isSaving: false,
      captureInitialSnapshot: vi.fn(),
      revertToInitial: vi.fn(),
      saveCurrentConfig: vi.fn().mockResolvedValue({ entry: {}, failedCategories: [] }),
      loadAppConfig: vi.fn(),
      renameAppConfig: vi.fn(),
      deleteAppConfig: vi.fn(),
    },
  },
  deviceControlPayloadRef: {
    current: {
      toggleMenu: vi.fn().mockResolvedValue({
        operation: "toggleMenu",
        transport: "REST",
        endpoint: "PUT /v1/machine:menu_button",
        request: { endpoint: "/v1/machine:menu_button" },
        response: { errors: [] },
        menuOpen: true,
      }),
      rebootKeepRam: vi.fn().mockResolvedValue({
        operation: "rebootKeepRam",
        transport: "REST",
        endpoint: "PUT /v1/machine:reboot",
        request: { endpoint: "/v1/machine:reboot" },
        response: { errors: [] },
        menuOpen: false,
      }),
      resetMenuState: vi.fn(),
      getMenuState: vi.fn().mockReturnValue(false),
    },
  },
  interactiveWriteMockRef: {
    current: vi.fn().mockResolvedValue(undefined),
  },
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
 * Home is now a set of collapsible cards (mirrors Settings), so a card's controls are not
 * in the DOM until its section is opened. These tests are about what those controls do, not
 * about the collapse itself — CollapsibleSection.test.tsx covers that generically — so every
 * section is opened right after render.
 */
/**
 * Opens the Save RAM dialog, which is where the RAM folder row lives.
 *
 * Where snapshots are written is a property of saving and loading them, not a Quick Action of its
 * own, so the row moved into the two dialogs that use it.
 */
const openSaveRamDialog = () => {
  fireEvent.click(screen.getByTestId("home-save-ram"));
};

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

const HDMI_RESOLUTION_OPTIONS = [
  "SD (480p/576p)",
  "HD (720p)",
  "FullHD (1080p)",
  "PC 800 x 600",
  "PC 1024 x 768",
  "PC 1280 x 1024",
];

const JOYSTICK_SWAPPER_OPTIONS = ["Normal", "Swapped", "WASD Port 2", "WASD Port 1"];
const SERIAL_BUS_MODE_OPTIONS = ["All Connected", "C64 <-> Internal", "Ext. <-> Int.", "C64 <-> External"];
const CARTRIDGE_PREFERENCE_OPTIONS = ["Auto", "Internal", "External", "Manual"];
const RAM_EXPANSION_OPTIONS = ["Disabled", "Enabled", "GeoRAM Mode"];
const REU_SIZE_OPTIONS = ["128 KB", "256 KB", "512 KB", "1 MB", "2 MB", "4 MB", "8 MB", "16 MB"];

const CPU_SPEED_OPTIONS = ["1", "2", "3", "4", "6", "8", "10", "12", "14", "16", "20", "24", "32", "40", "48", "64"];

const COLOR_SCHEME_OPTIONS = ["Commodore Blue", "Ultimate Black", "Commodore 1", "Commodore 2", "Commodore 3"];

const buildLightingPayload = ({
  autoSidMode = "Enabled",
  autoSidModeOptions = ["Disabled", "Enabled"],
  mode = "Fixed Color",
  modeOptions = ["Off", "Fixed Color", "Rainbow"],
  pattern = "SingleColor",
  patternOptions = ["SingleColor", "Outward"],
  fixedColor = "Red",
  fixedColorOptions = ["Red", "Green", "Blue"],
  intensity = "15",
  sidSelect = "SID 1",
  sidSelectOptions = ["SID 1", "SID 2"],
  tint = "Pure",
  tintOptions = ["Pure", "Warm"],
}: {
  autoSidMode?: string;
  autoSidModeOptions?: string[];
  fixedColor?: string;
  fixedColorOptions?: string[];
  intensity?: string;
  mode?: string;
  modeOptions?: string[];
  pattern?: string;
  patternOptions?: string[];
  sidSelect?: string;
  sidSelectOptions?: string[];
  tint?: string;
  tintOptions?: string[];
} = {}) => ({
  items: {
    "LedStrip Mode": {
      selected: mode,
      options: modeOptions,
    },
    "LedStrip Auto SID Mode": {
      selected: autoSidMode,
      options: autoSidModeOptions,
    },
    "LedStrip Pattern": {
      selected: pattern,
      options: patternOptions,
    },
    "Fixed Color": {
      selected: fixedColor,
      options: fixedColorOptions,
    },
    "Strip Intensity": {
      selected: intensity,
      min: 0,
      max: 31,
    },
    "LedStrip SID Select": {
      selected: sidSelect,
      options: sidSelectOptions,
    },
    "Color tint": {
      selected: tint,
      options: tintOptions,
    },
  },
});

const buildU64SettingsPayload = ({
  analogVideoMode = "CVBS + SVideo",
  analogVideoModeOptions = ["CVBS + SVideo", "RGB"],
  badlineTiming = "Enabled",
  badlineTimingOptions = ["Disabled", "Enabled"],
  cpuSpeed = "1",
  cpuSpeedOptions = CPU_SPEED_OPTIONS,
  digitalVideoMode = "Auto",
  digitalVideoModeOptions = ["Auto", "HDMI", "DVI"],
  hdmiResolution = "SD (480p/576p)",
  hdmiResolutionOptions = HDMI_RESOLUTION_OPTIONS,
  hdmiScanLines = "Disabled",
  hdmiScanLinesOptions = ["Disabled", "Enabled"],
  joystickSwapper = "Normal",
  joystickSwapperOptions = JOYSTICK_SWAPPER_OPTIONS,
  serialBusMode = "All Connected",
  serialBusModeOptions = SERIAL_BUS_MODE_OPTIONS,
  superCpuDetect = "Disabled",
  superCpuDetectOptions = ["Disabled", "Enabled"],
  systemMode = "PAL",
  systemModeOptions = ["PAL", "NTSC"],
  turboControl = "Off",
  turboControlOptions = ["Off", "Manual", "C64U Turbo Registers", "TurboEnable Bit"],
  userPortPower = "Enabled",
  userPortPowerOptions = ["Disabled", "Enabled"],
}: {
  analogVideoMode?: string;
  analogVideoModeOptions?: string[];
  badlineTiming?: string;
  badlineTimingOptions?: string[];
  cpuSpeed?: string;
  cpuSpeedOptions?: string[];
  digitalVideoMode?: string;
  digitalVideoModeOptions?: string[];
  hdmiResolution?: string;
  hdmiResolutionOptions?: string[];
  hdmiScanLines?: string;
  hdmiScanLinesOptions?: string[];
  joystickSwapper?: string;
  joystickSwapperOptions?: string[];
  serialBusMode?: string;
  serialBusModeOptions?: string[];
  superCpuDetect?: string;
  superCpuDetectOptions?: string[];
  systemMode?: string;
  systemModeOptions?: string[];
  turboControl?: string;
  turboControlOptions?: string[];
  userPortPower?: string;
  userPortPowerOptions?: string[];
} = {}) => ({
  "U64 Specific Settings": {
    items: {
      "CPU Speed": { selected: cpuSpeed, options: cpuSpeedOptions },
      "System Mode": { selected: systemMode, options: systemModeOptions },
      "HDMI Scan Resolution": { selected: hdmiResolution, options: hdmiResolutionOptions },
      "Turbo Control": { selected: turboControl, options: turboControlOptions },
      "Badline Timing": { selected: badlineTiming, options: badlineTimingOptions },
      "SuperCPU Detect (D0BC)": { selected: superCpuDetect, options: superCpuDetectOptions },
      "Analog Video Mode": { selected: analogVideoMode, options: analogVideoModeOptions },
      "Digital Video Mode": { selected: digitalVideoMode, options: digitalVideoModeOptions },
      "Serial Bus Mode": { selected: serialBusMode, options: serialBusModeOptions },
      "HDMI Scan lines": {
        selected: hdmiScanLines,
        options: hdmiScanLinesOptions,
      },
      "Joystick Swapper": {
        selected: joystickSwapper,
        options: joystickSwapperOptions,
      },
      "UserPort Power Enable": {
        selected: userPortPower,
        options: userPortPowerOptions,
      },
    },
  },
});

const buildCartridgeSettingsPayload = ({
  cartridgePreference = "Auto",
  cartridgePreferenceOptions = CARTRIDGE_PREFERENCE_OPTIONS,
  ramExpansionUnit = "Disabled",
  ramExpansionUnitOptions = RAM_EXPANSION_OPTIONS,
  reuSize = "512 KB",
  reuSizeOptions = REU_SIZE_OPTIONS,
}: {
  cartridgePreference?: string;
  cartridgePreferenceOptions?: string[];
  ramExpansionUnit?: string;
  ramExpansionUnitOptions?: string[];
  reuSize?: string;
  reuSizeOptions?: string[];
} = {}) => ({
  "C64 and Cartridge Settings": {
    items: {
      "Cartridge Preference": {
        selected: cartridgePreference,
        options: cartridgePreferenceOptions,
      },
      "RAM Expansion Unit": {
        selected: ramExpansionUnit,
        options: ramExpansionUnitOptions,
      },
      "REU Size": {
        selected: reuSize,
        options: reuSizeOptions,
      },
    },
  },
});

const buildUserInterfacePayload = ({
  colorScheme = "Commodore Blue",
  colorSchemeOptions = COLOR_SCHEME_OPTIONS,
  interfaceType = "Overlay on HDMI",
  interfaceTypeOptions = ["Freeze", "Overlay on HDMI"],
  navigationStyle = "WASD Cursors",
  navigationStyleOptions = ["Quick Search", "WASD Cursors"],
}: {
  colorScheme?: string;
  colorSchemeOptions?: string[];
  interfaceType?: string;
  interfaceTypeOptions?: string[];
  navigationStyle?: string;
  navigationStyleOptions?: string[];
} = {}) => ({
  "User Interface Settings": {
    items: {
      "Interface Type": {
        selected: interfaceType,
        options: interfaceTypeOptions,
      },
      "Navigation Style": {
        selected: navigationStyle,
        options: navigationStyleOptions,
      },
      "Color Scheme": {
        selected: colorScheme,
        options: colorSchemeOptions,
      },
    },
  },
});

const expectLightingControls = (prefix: string, title: string) => {
  const section = screen.getByTestId(`${prefix}-summary`);
  expect(within(section).getByText(title)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-mode`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-auto-sid`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-pattern`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-color`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-color-slider`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-intensity-slider`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-intensity-value`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-sid-select`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-tint`)).toBeTruthy();

  const labels = Array.from(section.querySelectorAll(".text-muted-foreground")).map((node) => node.textContent);
  expect(labels).toEqual(["Mode", "Music Detect", "Pattern", "Color", "Brightness", "Tint", "SID Select"]);
};

const expectUserInterfaceControls = (prefix: string) => {
  const section = screen.getByTestId(`${prefix}-summary`);
  expect(within(section).getByText("User Interface")).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-overlay`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-wasd-cursors`)).toBeTruthy();
  expect(screen.getByTestId(`${prefix}-color-scheme`)).toBeTruthy();
};

const expectCpuControls = () => {
  const section = screen.getByTestId("home-cpu-summary");
  expect(within(section).getByText("CPU & RAM")).toBeTruthy();
  expect(screen.getByTestId("home-cpu-turbo-control")).toBeTruthy();
  expect(screen.getByTestId("home-cpu-speed-slider")).toBeTruthy();
  expect(screen.getByTestId("home-cpu-speed-value")).toBeTruthy();
  expect(within(section).getByText("CPU Speed").className).toContain("text-muted-foreground");
  expect(screen.getByTestId("home-cpu-speed-value").className).toContain("text-foreground");
  expect(screen.getByTestId("home-cpu-badline-timing")).toBeTruthy();
  expect(screen.getByTestId("home-cpu-supercpu-detect")).toBeTruthy();
  expect(screen.getByTestId("quickconfig-ram-expansion")).toBeTruthy();
  expect(screen.getByTestId("quickconfig-ram-size")).toBeTruthy();

  // Scoped to the section's body, not its header: the header's own chevron icon carries
  // "text-muted-foreground" too, and an SVG's textContent is "", which would otherwise show
  // up as a leading blank entry that has nothing to do with the control labels below.
  const body = document.getElementById("home-section-body-cpu-ram");
  const labels = Array.from(body?.querySelectorAll(".text-muted-foreground") ?? []).map((node) => node.textContent);
  expect(labels).toEqual([
    "Turbo Control",
    "CPU Speed",
    "Badline Timing",
    "SuperCPU Detect",
    "RAM Expansion",
    "RAM Size (REU)",
  ]);
};

const expectVideoControls = () => {
  const section = screen.getByTestId("home-video-summary");
  expect(within(section).getByText("Video")).toBeTruthy();
  expect(screen.getByTestId("home-video-mode")).toBeTruthy();
  expect(screen.getByTestId("home-video-hdmi-resolution")).toBeTruthy();
  expect(screen.getByTestId("home-video-scanlines")).toBeTruthy();
  expect(screen.getByTestId("home-video-analog")).toBeTruthy();
  expect(screen.getByTestId("home-video-digital")).toBeTruthy();
};

const expectPortsControls = () => {
  const section = screen.getByTestId("home-ports-summary");
  expect(within(section).getByText("Ports")).toBeTruthy();
  expect(within(section).getByText("Joystick Input")).toBeTruthy();
  expect(screen.getByTestId("home-joystick-swapper")).toBeTruthy();
  expect(screen.getByTestId("home-serial-bus-mode")).toBeTruthy();
  expect(screen.getByTestId("home-cartridge-preference")).toBeTruthy();
  expect(screen.getByTestId("home-user-port-power")).toBeTruthy();
};

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => queryClientMockRef.current,
}));

const deviceCategories = vi.hoisted(() => ({ keyboardLighting: true }));
vi.mock("@/hooks/useDeviceHasConfigCategory", () => ({
  useDeviceHasConfigCategory: (category: string) =>
    category === "Keyboard Lighting" ? deviceCategories.keyboardLighting : true,
}));

vi.mock("@/hooks/useC64Connection", () => ({
  VISIBLE_C64_QUERY_OPTIONS: {
    intent: "user",
    refetchOnMount: "always",
  },
  useC64Categories: () => ({ data: undefined, isPlaceholderData: false }),
  useC64Connection: () => ({
    status: statusPayloadRef.current,
  }),
  useConnectionRoutingEpoch: () => 0,
  useC64Drives: () => ({
    data: drivesPayloadRef.current,
    refetch: vi.fn().mockImplementation(() => queryClientMockRef.current.fetchQuery()),
  }),
  useC64ConfigItem: () => ({ data: undefined, isLoading: false }),
  // isFetched is what the Home summary cards use to tell "the device does not have this"
  // from "the read has not come back yet". A disabled query has not fetched; every mocked
  // payload here stands for a completed read.
  useC64ConfigItems: (category: string, items: string[] = [], enabled = true) => {
    if (!enabled) {
      return { data: undefined, isFetched: false };
    }
    enabledConfigReadsRef.current.add(`${category}|${items.join("|")}`);
    if (category === "SID Sockets Configuration") {
      return { data: sidSocketsPayloadRef.current, isFetched: true };
    }
    if (category === "SID Addressing") {
      return { data: sidAddressingPayloadRef.current, isFetched: true };
    }
    if (category === "Audio Mixer") {
      return { data: audioMixerPayloadRef.current, isFetched: true };
    }
    if (category === "Data Streams") {
      return { data: streamPayloadRef.current, isFetched: true };
    }
    if (category === "Drive A Settings") {
      return { data: driveASettingsPayloadRef.current, isFetched: true };
    }
    if (category === "Drive B Settings") {
      return { data: driveBSettingsPayloadRef.current, isFetched: true };
    }
    if (category === "U64 Specific Settings") {
      return { data: u64SettingsPayloadRef.current, isFetched: true };
    }
    if (category === "C64 and Cartridge Settings") {
      return { data: c64CartridgePayloadRef.current, isFetched: true };
    }
    if (category === "LED Strip Settings") {
      return { data: ledStripPayloadRef.current, isFetched: true };
    }
    if (category === "User Interface Settings") {
      return { data: userInterfacePayloadRef.current, isFetched: true };
    }
    if (category === "Keyboard Lighting") {
      return { data: keyboardLightingPayloadRef.current, isFetched: true };
    }
    return { data: null, isFetched: true };
  },
  useC64MachineControl: () => machineControlPayloadRef.current,
}));

vi.mock("@/hooks/useAppConfigState", () => ({
  useAppConfigState: () => appConfigStatePayloadRef.current,
}));

vi.mock("@/hooks/useActionTrace", () => ({
  useActionTrace: () => Object.assign((fn: (...args: any[]) => any) => fn, { scope: vi.fn() }),
}));

vi.mock("@/hooks/use-toast", () => ({
  toast: toastSpy,
  useToast: () => ({ toasts: [], dismiss: vi.fn() }),
}));

vi.mock("framer-motion", () => ({
  motion: {
    div: ({ children, ...props }: any) => {
      // Filter out framer-motion props to avoid React warnings in tests and ensure clean DOM
      const { initial, animate, exit, transition, variants, ...validProps } = props;
      return <div {...validProps}>{children}</div>;
    },
    button: ({ children, ...props }: any) => {
      const { initial, animate, exit, transition, variants, ...validProps } = props;
      return <button {...validProps}>{children}</button>;
    },
    span: ({ children, ...props }: any) => {
      const { initial, animate, exit, transition, variants, ...validProps } = props;
      return <span {...validProps}>{children}</span>;
    },
    section: ({ children, ...props }: any) => {
      const { initial, animate, exit, transition, variants, ...validProps } = props;
      return <section {...validProps}>{children}</section>;
    },
  },
  AnimatePresence: ({ children }: any) => <>{children}</>,
}));

vi.mock("@/lib/deviceControl/deviceControl", () => ({
  useDeviceControl: () => deviceControlPayloadRef.current,
  isDeviceControlError: (error: unknown) =>
    error instanceof Error && "operation" in error && "transport" in error && "endpoint" in error,
}));

vi.mock("@/lib/diagnostics/diagnosticsOverlayState", () => ({
  isDiagnosticsOverlayActive: () => false,
  subscribeDiagnosticsOverlay: () => () => {},
  shouldSuppressDiagnosticsSideEffects: () => false,
  subscribeDiagnosticsSuppression: () => () => {},
  isDiagnosticsOverlaySuppressionArmed: () => false,
}));

vi.mock("@/lib/uiErrors", () => ({
  reportUserError: reportUserErrorSpy,
}));

vi.mock("@/lib/c64api", () => ({
  getC64API: () => c64ApiMockRef.current,
  resolveDeviceHostFromStorage: () => "u64",
  getC64APIConfigSnapshot: () => ({ deviceHost: "u64" }),
}));

vi.mock("@/hooks/useInteractiveConfigWrite", () => ({
  useInteractiveConfigWrite: () => ({ write: interactiveWriteMockRef.current, isPending: false }),
}));

/**
 * A device that has connected before, so Home draws its CONNECTED arrangement even while the
 * status says disconnected. The offline arrangement needs either an untouched bootstrap default or
 * eight continuous seconds unreachable (spec.md section 7.2), and every test here but the offline
 * ones is about the connected page.
 */
const seedPreviouslyConnectedDevice = () => {
  localStorage.setItem(
    "c64u_saved_devices:v1",
    JSON.stringify({
      version: 1,
      selectedDeviceId: "seeded",
      devices: [
        {
          id: "seeded",
          name: "Test C64",
          nameSource: "USER",
          host: "192.0.2.64",
          type: "",
          typeSource: "USER",
          httpPort: 80,
          ftpPort: 21,
          telnetPort: 23,
          lastKnownProduct: null,
          lastKnownHostname: null,
          lastKnownUniqueId: null,
          lastSuccessfulConnectionAt: "2026-01-01T00:00:00.000Z",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
          hasPassword: false,
        },
      ],
      summaries: {},
      summaryLru: [],
      hasEverHadMultipleDevices: false,
    }),
  );
};

// At module scope: the saved-devices store caches its snapshot on the FIRST read, and that read
// happens inside the first render, so seeding from beforeEach would be too late for a store that
// another module had already touched at import time.
seedPreviouslyConnectedDevice();
resetSavedDevicesCacheForTests();

beforeEach(() => {
  window.localStorage.removeItem("c64u_open_sections");
  resetMachineExecution();
  toastSpy.mockReset();
  reportUserErrorSpy.mockReset();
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
  queryClientMockRef.current = {
    invalidateQueries: vi.fn().mockResolvedValue(undefined),
    fetchQuery: vi.fn().mockResolvedValue(undefined),
    refetchQueries: vi.fn().mockResolvedValue(undefined),
    getQueryCache: () => ({ findAll: () => [] }),
  };
  enabledConfigReadsRef.current = new Set();
  sidSocketsPayloadRef.current = undefined;
  sidAddressingPayloadRef.current = undefined;
  audioMixerPayloadRef.current = undefined;
  streamPayloadRef.current = undefined;
  driveASettingsPayloadRef.current = undefined;
  driveBSettingsPayloadRef.current = undefined;
  u64SettingsPayloadRef.current = undefined;
  c64CartridgePayloadRef.current = undefined;
  ledStripPayloadRef.current = undefined;
  userInterfacePayloadRef.current = undefined;
  keyboardLightingPayloadRef.current = undefined;
  deviceCategories.keyboardLighting = true;
  c64ApiMockRef.current = {
    getDeviceHost: () => "c64u",
    setConfigValue: vi.fn().mockResolvedValue({}),
    resetDrive: vi.fn().mockResolvedValue({}),
    writeMemory: vi.fn().mockResolvedValue({}),
    startStream: vi.fn().mockResolvedValue({}),
    stopStream: vi.fn().mockResolvedValue({}),
    getBaseUrl: () => "http://c64u",
    getAllConfigCategories: vi.fn().mockResolvedValue({ errors: [] }),
    selectConfigItems: vi.fn().mockReturnValue(null),
  };
  interactiveWriteMockRef.current = vi.fn().mockResolvedValue(undefined);
  statusPayloadRef.current = {
    isConnected: true,
    isConnecting: false,
    deviceInfo: null,
  };
  drivesPayloadRef.current = { drives: [] };
  machineControlPayloadRef.current = {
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
  };
  appConfigStatePayloadRef.current = {
    appConfigs: [],
    hasChanges: false,
    isApplying: false,
    isSaving: false,
    captureInitialSnapshot: vi.fn().mockResolvedValue(null),
    revertToInitial: vi.fn().mockResolvedValue({ status: "reverted" }),
    saveCurrentConfig: vi.fn().mockResolvedValue({ entry: {}, failedCategories: [] }),
    loadAppConfig: vi.fn().mockResolvedValue(undefined),
    renameAppConfig: vi.fn(),
    deleteAppConfig: vi.fn(),
  };
  (globalThis as any).__APP_VERSION__ = "test";
  (globalThis as any).__GIT_SHA__ = "deadbeef";
  (globalThis as any).__BUILD_TIME__ = "";
});

describe("HomePage config refresh", () => {
  it("replaces the 14 config reads Home loads with one wildcard read on focus", async () => {
    renderHomePage();
    expect(enabledConfigReadsRef.current.size).toBe(14);
    const readAll = c64ApiMockRef.current.getAllConfigCategories as ReturnType<typeof vi.fn>;
    expect(readAll).not.toHaveBeenCalled();

    fireEvent(window, new Event("focus"));

    await waitFor(() => expect(readAll).toHaveBeenCalledTimes(1));
    expect(queryClientMockRef.current.refetchQueries).not.toHaveBeenCalled();
  });

  it("does not refresh a demo device", () => {
    statusPayloadRef.current = { ...statusPayloadRef.current, isDemo: true };
    renderHomePage();
    fireEvent(window, new Event("focus"));
    expect(c64ApiMockRef.current.getAllConfigCategories).not.toHaveBeenCalled();
  });
});

describe("HomePage SID status", () => {
  vi.setConfig({ testTimeout: 30000 });

  it("names the Config card's Save, Load and Reset tiles by what they act on", () => {
    renderHomePage();
    expect(screen.getByTestId("home-config-save-app")).toHaveAttribute("aria-label", "Save config to app");
    expect(screen.getByTestId("home-config-load-app")).toHaveAttribute("aria-label", "Load config from app");
    expect(screen.getByRole("button", { name: "Save config to flash" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reset config to default" })).toBeInTheDocument();
  });

  it("does not render a visible Home subtitle", () => {
    renderHomePage();
    expect(screen.queryByTestId("home-header-subtitle")).not.toBeInTheDocument();
    expect(screen.queryByText("C64 Commander")).not.toBeInTheDocument();
  });

  it("renders SID layout and updates on config changes", () => {
    (globalThis as any).__BUILD_TIME__ = new Date().toISOString();
    sidSocketsPayloadRef.current = {
      "SID Sockets Configuration": {
        items: {
          "SID Socket 1": { selected: "Enabled" },
          "SID Socket 2": { selected: "Disabled" },
        },
      },
    };
    sidAddressingPayloadRef.current = {
      "SID Addressing": {
        items: {
          "UltiSID 1 Address": { selected: "Unmapped" },
          "UltiSID 2 Address": { selected: "$D400" },
        },
      },
    };

    audioMixerPayloadRef.current = { "Audio Mixer": { items: {} } };
    const { rerender } = renderHomePage();

    expect(within(screen.getByTestId("home-sid-status")).getAllByText("SID").length).toBeGreaterThan(0);
    const sidSocket1 = screen.getByText("SID Socket 1");
    const sidSocket2 = screen.getByText("SID Socket 2");
    const ultiSid1 = screen.getByText("UltiSID 1");
    const ultiSid2 = screen.getByText("UltiSID 2");
    expect(sidSocket1).toBeTruthy();
    expect(sidSocket2).toBeTruthy();
    expect(ultiSid1).toBeTruthy();
    expect(ultiSid2).toBeTruthy();

    expect(screen.getByTestId("home-sid-toggle-socket1")).toBeChecked();
    expect(screen.getByTestId("home-sid-toggle-socket2")).not.toBeChecked();

    sidSocketsPayloadRef.current = {
      "SID Sockets Configuration": {
        items: {
          "SID Socket 1": { selected: "Disabled" },
          "SID Socket 2": { selected: "Enabled" },
        },
      },
    };
    sidAddressingPayloadRef.current = {
      "SID Addressing": {
        items: {
          "UltiSID 1 Address": { selected: "$D400" },
          "UltiSID 2 Address": { selected: "Unmapped" },
        },
      },
    };

    rerender(
      <RouterProvider
        router={buildRouter(<HomePage />)}
        future={{
          v7_startTransition: true,
          v7_relativeSplatPath: true,
        }}
      />,
    );

    expect(screen.getByTestId("home-sid-toggle-socket1")).not.toBeChecked();
    expect(screen.getByTestId("home-sid-toggle-socket2")).toBeChecked();
    expect(screen.getByTestId("home-sid-toggle-ultiSid1")).toBeChecked();
    expect(screen.getByTestId("home-sid-toggle-ultiSid2")).not.toBeChecked();
  });

  it("renders stream rows with full IP:PORT endpoint values from Data Streams config", () => {
    streamPayloadRef.current = {
      "Data Streams": {
        items: {
          "Stream VIC to": { selected: "239.0.1.64:11000" },
          "Stream Audio to": { selected: "off" },
          "Stream Debug to": { selected: "239.0.1.66" },
        },
      },
    };

    renderHomePage();

    const streamSection = screen.getByTestId("home-stream-status");
    expect(within(streamSection).getByText("Streams")).toBeTruthy();
    expect(within(streamSection).getAllByTestId(/^home-stream-row-/)).toHaveLength(3);
    expect(within(streamSection).getByText("VIC")).toBeTruthy();
    expect(within(streamSection).getByText("AUDIO")).toBeTruthy();
    expect(within(streamSection).getByText("DEBUG")).toBeTruthy();
    expect(within(streamSection).getAllByText("Start").length).toBe(3);
    expect(within(streamSection).getAllByText("Stop").length).toBe(3);
    expect(within(streamSection).queryByTestId("home-stream-endpoint-vic")).toBeNull();
    expect(within(streamSection).getByTestId("home-stream-endpoint-display-vic").textContent).toBe("239.0.1.64:11000");
    expect(within(streamSection).getByTestId("home-stream-endpoint-display-debug").textContent).toBe(
      "239.0.1.66:11002",
    );
  });

  it("resets all connected drives from Home drives section", async () => {
    drivesPayloadRef.current = {
      drives: [
        { a: { enabled: true, image_file: "disk-a.d64" } },
        { b: { enabled: true } },
        { "IEC Drive": { enabled: true, bus_id: 11, type: "DOS emulation" } },
      ],
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-drives-reset"));

    await waitFor(() => expect(c64ApiMockRef.current.resetDrive).toHaveBeenCalledTimes(3));
    expect(c64ApiMockRef.current.resetDrive).toHaveBeenCalledWith("a");
    expect(c64ApiMockRef.current.resetDrive).toHaveBeenCalledWith("b");
    expect(c64ApiMockRef.current.resetDrive).toHaveBeenCalledWith("softiec");
    expect(queryClientMockRef.current.fetchQuery).toHaveBeenCalled();
  });

  it("resets printer only from Home printer section", async () => {
    drivesPayloadRef.current = {
      drives: [
        { a: { enabled: true, image_file: "disk-a.d64" } },
        { b: { enabled: true } },
        { "IEC Drive": { enabled: true, bus_id: 11, type: "DOS emulation" } },
        { "Printer Emulation": { enabled: true, bus_id: 4 } },
      ],
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-printer-reset"));

    await waitFor(() => expect(c64ApiMockRef.current.resetDrive).toHaveBeenCalledTimes(1));
    expect(c64ApiMockRef.current.resetDrive).toHaveBeenCalledWith("printer");
    expect(queryClientMockRef.current.fetchQuery).toHaveBeenCalled();
  });

  it("writes SID silence registers when SID reset is pressed", async () => {
    sidAddressingPayloadRef.current = {
      "SID Addressing": {
        items: {
          "SID Socket 1 Address": { selected: "$D400" },
          "SID Socket 2 Address": { selected: "Unmapped" },
          "UltiSID 1 Address": { selected: "$D420" },
          "UltiSID 2 Address": { selected: "Unmapped" },
        },
      },
    };

    renderHomePage();

    const sidSection = screen.getByTestId("home-sid-status");
    fireEvent.click(screen.getByTestId("home-sid-reset"));

    await waitFor(() => expect(c64ApiMockRef.current.writeMemory).toHaveBeenCalledTimes(20));
    expect(c64ApiMockRef.current.writeMemory).toHaveBeenCalledWith("D404", new Uint8Array([0]));
    expect(c64ApiMockRef.current.writeMemory).toHaveBeenCalledWith("D424", new Uint8Array([0]));
  });

  it("rejects invalid stream host input safely", async () => {
    streamPayloadRef.current = {
      "Data Streams": {
        items: {
          "Stream VIC to": { selected: "239.0.1.64:11000" },
          "Stream Audio to": { selected: "off" },
          "Stream Debug to": { selected: "239.0.1.66:11002" },
        },
      },
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-stream-edit-toggle-vic"));
    const endpointInput = screen.getByTestId("home-stream-endpoint-vic");
    fireEvent.change(endpointInput, { target: { value: "bad host!:11000" } });
    fireEvent.click(screen.getByTestId("home-stream-confirm-vic"));

    await waitFor(() =>
      expect(reportUserErrorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "STREAM_VALIDATE",
        }),
      ),
    );
    expect(screen.getByTestId("home-stream-error-vic").textContent).toContain("Enter a valid IPv4 address");
    expect(c64ApiMockRef.current.setConfigValue).not.toHaveBeenCalled();
  });

  it("supports inline stream edit with explicit confirm", async () => {
    streamPayloadRef.current = {
      "Data Streams": {
        items: {
          "Stream VIC to": { selected: "239.0.1.64:11000" },
          "Stream Audio to": { selected: "239.0.1.65:11001" },
          "Stream Debug to": { selected: "off" },
        },
      },
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-stream-edit-toggle-vic"));
    fireEvent.change(screen.getByTestId("home-stream-endpoint-vic"), {
      target: { value: "239.0.1.90:12000" },
    });
    fireEvent.click(screen.getByTestId("home-stream-confirm-vic"));

    await waitFor(() =>
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "Data Streams",
        "Stream VIC to",
        "239.0.1.90:12000",
      ),
    );
    expect(screen.queryByTestId("home-stream-endpoint-vic")).toBeNull();
  });

  it("renders two-line drives rows with explicit labels and supports dropdown interaction", async () => {
    drivesPayloadRef.current = {
      drives: [
        { a: { enabled: true, bus_id: 8, type: "1541" } },
        { b: { enabled: true, bus_id: 9, type: "1571" } },
        { "IEC Drive": { enabled: false, bus_id: 11, type: "DOS emulation" } },
      ],
    };
    driveASettingsPayloadRef.current = {
      "Drive A Settings": {
        items: {
          Drive: { selected: "Enabled" },
          "Drive Bus ID": { selected: "8", options: ["8", "9", "10", "11"] },
          "Drive Type": { selected: "1541", options: ["1541", "1571", "1581"] },
        },
      },
    };
    driveBSettingsPayloadRef.current = {
      "Drive B Settings": {
        items: {
          Drive: { selected: "Enabled" },
          "Drive Bus ID": { selected: "9", options: ["8", "9", "10", "11"] },
          "Drive Type": { selected: "1571", options: ["1541", "1571", "1581"] },
        },
      },
    };

    renderHomePage();

    const drivesGroup = screen.getByTestId("home-drives-group");
    expect(within(drivesGroup).getByTestId("home-drive-row-a")).toBeTruthy();
    expect(within(drivesGroup).getByTestId("home-drive-row-b")).toBeTruthy();
    expect(within(drivesGroup).getByTestId("home-drive-row-soft-iec")).toBeTruthy();
    for (const suffix of ["a", "b", "soft-iec"]) {
      fireEvent.click(within(drivesGroup).getByTestId(`home-drive-details-toggle-${suffix}`));
    }
    expect(within(drivesGroup).getByTestId("home-drive-link-a")).toHaveTextContent(/^A\s·\s#8\s·\s1541/);
    expect(within(drivesGroup).getByTestId("home-drive-link-b")).toHaveTextContent(/^B\s·\s#9\s·\s1571/);
    expect(within(drivesGroup).getByTestId("home-drive-link-soft-iec")).toHaveTextContent(/^IEC\s·\s#11/);
    expect(within(drivesGroup).getAllByText("Bus ID").length).toBeGreaterThanOrEqual(3);
    expect(within(drivesGroup).getAllByText("Type").length).toBeGreaterThanOrEqual(2);
    expect(within(drivesGroup).getByText("Path")).toBeTruthy();

    const driveBusSelect = screen.getByTestId("home-drive-bus-a");
    fireEvent.click(driveBusSelect);
    await waitFor(() => expect(document.body.getAttribute("data-scroll-locked")).toBe("1"));
    fireEvent.keyDown(document.activeElement ?? driveBusSelect, {
      key: "Escape",
    });

    const driveTypeSelect = screen.getByTestId("home-drive-type-a");
    fireEvent.click(driveTypeSelect);
    await waitFor(() => expect(document.body.getAttribute("data-scroll-locked")).toBe("1"));
    fireEvent.keyDown(document.activeElement ?? driveTypeSelect, {
      key: "Escape",
    });
  });

  it("shows concise drive DOS status on Home for Drive A and Soft IEC", () => {
    drivesPayloadRef.current = {
      drives: [
        {
          a: {
            enabled: true,
            bus_id: 8,
            type: "1541",
            last_error: "74,DRIVE NOT READY,00,00",
          },
        },
        { b: { enabled: true, bus_id: 9, type: "1541" } },
        {
          "IEC Drive": {
            enabled: true,
            bus_id: 11,
            type: "DOS emulation",
            last_error: "73,U64IEC ULTIMATE DOS V1.1,00,00",
          },
        },
      ],
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-drive-details-toggle-a"));
    fireEvent.click(screen.getByTestId("home-drive-details-toggle-soft-iec"));
    expect(screen.getByTestId("home-drive-status-a")).toHaveTextContent("DRIVE NOT READY");
    expect(screen.getByTestId("home-drive-status-soft-iec").textContent).toMatch(/^(OK|DOS MISMATCH)$/);
  });

  it("shows the connection help card on Home while no C64 answers, and clears it once none is wrong", async () => {
    resetConnectionHelpStateForTests();
    statusPayloadRef.current = { isConnected: false, isConnecting: false, deviceInfo: null };
    recordManualHost("192.0.2.5");
    recordProbeOutcome("192.0.2.5", "refused", null);
    try {
      renderHomePage();
      expect(await screen.findByTestId("home-connection-help-card")).toHaveAttribute(
        "data-situation",
        "c64-remote-control-off",
      );
    } finally {
      resetConnectionHelpStateForTests();
    }
  });

  it("shows no connection help card on Home when nothing is wrong", async () => {
    resetConnectionHelpStateForTests();
    renderHomePage();
    await flushLazyConnectionHelp();
    expect(screen.queryByTestId("home-connection-help-card")).toBeNull();
  });

  it("shows explicit disconnected build info values and offline message", () => {
    (globalThis as any).__APP_VERSION__ = "";
    (globalThis as any).__GIT_SHA__ = "";
    (globalThis as any).__BUILD_TIME__ = "";
    statusPayloadRef.current = {
      isConnected: false,
      isConnecting: false,
      deviceInfo: null,
    };

    renderHomePage();

    const systemInfo = screen.getByTestId("home-system-info-toggle");
    fireEvent.click(systemInfo);

    expect(screen.getByTestId("home-system-version").textContent).toContain("—");
    expect(screen.getByTestId("home-system-device").textContent).toContain("Not connected");
    expect(screen.getByTestId("home-system-firmware").textContent).toContain("Not connected");
    expect(screen.getByTestId("home-system-git").textContent).toContain("Not available");
    expect(screen.getByTestId("home-system-build-time").textContent).toContain("2026-01-01 12:00:00 UTC");
    expect(screen.getByText(/unable to connect to c64u/i)).toBeTruthy();
  });

  it("renders device info and the inline RAM folder picker", () => {
    statusPayloadRef.current = {
      isConnected: true,
      isConnecting: false,
      deviceInfo: {
        product: "C64U",
        hostname: "c64u.local",
        firmware_version: "1.0.0",
        fpga_version: "2.0.0",
        core_version: "3.0.0",
        unique_id: "abc123",
      },
    };
    drivesPayloadRef.current = {
      drives: [{ a: { enabled: true, image_file: "disk.d64" }, b: { enabled: false } }],
    };
    (globalThis as any).__APP_VERSION__ = "1.2.3";
    (globalThis as any).__GIT_SHA__ = "deadbeefcafefeed";
    (globalThis as any).__BUILD_TIME__ = "2024-03-20T12:34:00.000Z";

    renderHomePage();

    const systemInfo = screen.getByTestId("home-system-info-toggle");
    fireEvent.click(systemInfo);

    expect(screen.getByTestId("home-system-version").textContent).toContain("1.2.3");
    expect(screen.getByTestId("home-system-device").textContent).toContain("c64u.local");
    expect(screen.getByTestId("home-system-firmware").textContent).toContain("1.0.0");
    expect(screen.getByTestId("home-system-git").textContent).toContain("deadbeef");
    expect(screen.getByTestId("home-system-build-time").textContent).toContain("2024-03-20 12:34:00 UTC");
    expect(screen.getByText("Quick actions")).toBeTruthy();
    expect(screen.queryByTestId("home-drive-summary")).toBeNull();
    openSaveRamDialog();
    expect(screen.getByTestId("home-ram-folder-row").textContent).toContain("RAM folder:");
    expect(screen.getByTestId("ram-dump-folder-trigger").textContent).toContain("...");
  });

  it('shows "No disk" on Home when drive A has no mounted image', () => {
    statusPayloadRef.current = {
      isConnected: true,
      isConnecting: false,
      deviceInfo: null,
    };
    drivesPayloadRef.current = {
      drives: [{ a: { enabled: true }, b: { enabled: true } }],
    };

    renderHomePage();

    expect(screen.getByTestId("home-drive-link-a")).toHaveTextContent(/No disk$/);
    fireEvent.click(screen.getByTestId("home-drive-details-toggle-a"));
    expect(screen.getByTestId("home-drive-mounted-a")).toHaveTextContent("No disk mounted");
  });

  it("handles machine actions and reports errors", async () => {
    const menuError = Object.assign(new Error("menu failed"), {
      operation: "toggleMenu",
      transport: "REST",
      endpoint: "PUT /v1/machine:menu_button",
      request: { endpoint: "/v1/machine:menu_button" },
      response: { error: "menu failed" },
    });
    deviceControlPayloadRef.current.toggleMenu = vi.fn().mockRejectedValue(menuError);

    renderHomePage();

    fireEvent.click(screen.getAllByRole("button", { name: /^Reset$/ })[0]);
    expect(machineControlPayloadRef.current.reset.mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^Confirm$/ }));
    await waitFor(() => expect(machineControlPayloadRef.current.reset.mutateAsync).toHaveBeenCalled());
    expect(toastSpy).toHaveBeenCalledWith({ title: "Machine reset" });

    fireEvent.click(screen.getByRole("button", { name: /^Menu$/ }));
    await waitFor(() => expect(reportUserErrorSpy).toHaveBeenCalled());
    expect(reportUserErrorSpy.mock.calls[0][0]).toMatchObject({
      operation: "HOME_MENU_TOGGLE",
      title: "Menu toggle failed",
      context: {
        deviceControlOperation: "toggleMenu",
        transport: "REST",
        endpoint: "PUT /v1/machine:menu_button",
      },
    });
  });

  it("HARD20-009: mirrors a successful menu open and close into the Play pause timeline", async () => {
    deviceControlPayloadRef.current.toggleMenu = vi
      .fn()
      .mockResolvedValueOnce({ menuOpen: true })
      .mockResolvedValueOnce({ menuOpen: false });
    renderHomePage();

    fireEvent.click(screen.getByRole("button", { name: /^Menu$/ }));
    await waitFor(() => expect(getMachineExecutionSnapshot().state).toBe("paused"));

    fireEvent.click(screen.getByRole("button", { name: /^Menu$/ }));
    await waitFor(() => expect(getMachineExecutionSnapshot().state).toBe("running"));
  });

  it("HARD21-004: opening then closing the menu does not resume a user-initiated pause", async () => {
    // The user has already paused playback (from Play) before touching the menu.
    setMachineExecutionPaused({ pausedBy: "play" });
    deviceControlPayloadRef.current.toggleMenu = vi
      .fn()
      .mockResolvedValueOnce({ menuOpen: true })
      .mockResolvedValueOnce({ menuOpen: false });
    renderHomePage();

    // Open the menu: the machine is already paused, so the handler must NOT
    // overwrite the pause source to "menu".
    fireEvent.click(screen.getByRole("button", { name: /^Menu$/ }));
    await waitFor(() => expect(deviceControlPayloadRef.current.toggleMenu).toHaveBeenCalledTimes(1));
    expect(getMachineExecutionSnapshot().state).toBe("paused");
    expect(getMachineExecutionSnapshot().pausedBy).toBe("play");

    // Close the menu: the gated resume must be a no-op (pausedBy is not "menu"),
    // so the user's pause survives (pre-fix: an unconditional resume ran it).
    fireEvent.click(screen.getByRole("button", { name: /^Menu$/ }));
    await waitFor(() => expect(deviceControlPayloadRef.current.toggleMenu).toHaveBeenCalledTimes(2));
    expect(getMachineExecutionSnapshot().state).toBe("paused");
    expect(getMachineExecutionSnapshot().pausedBy).toBe("play");
  });

  it("requires explicit confirmation before power off", async () => {
    // Power Off (REST machine:poweroff) is U64-family only; gated on core_version presence.
    statusPayloadRef.current.deviceInfo = {
      product: "Ultimate 64 Elite",
      hostname: "u64",
      firmware_version: "3.14e",
      fpga_version: "122",
      core_version: "1.4B",
      unique_id: "ID",
    };
    renderHomePage();

    // Power Off is a row of the Power sheet now, not a tile of its own.
    fireEvent.click(screen.getByTestId("home-power-actions"));
    fireEvent.click(screen.getByTestId("home-power-action-power-off"));
    expect(machineControlPayloadRef.current.powerOff.mutateAsync).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/cannot be powered on again via software/i)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /^cancel$/i }));
    expect(machineControlPayloadRef.current.powerOff.mutateAsync).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("home-power-actions"));
    fireEvent.click(screen.getByTestId("home-power-action-power-off"));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^power off$/i,
      }),
    );
    await waitFor(() => expect(machineControlPayloadRef.current.powerOff.mutateAsync).toHaveBeenCalled());
  });

  it("renders the machine controls and the promoted actions in one grid, with one pause-resume control", async () => {
    featureFlagsRef.current.home_telnet_reu_snapshot_enabled = false;
    // remote_input_enabled is default-on in the real registry (Remote Input is no
    // longer developer-only); force it off here so the Remote Control overflow
    // action doesn't perturb this machine-controls count.
    featureFlagsRef.current.remote_input_enabled = false;
    // Integrated computer (core_version present) → Power Off is part of the quick actions.
    statusPayloadRef.current.deviceInfo = {
      product: "Ultimate 64 Elite",
      hostname: "u64",
      firmware_version: "3.14e",
      fpga_version: "122",
      core_version: "1.4B",
      unique_id: "ID",
    };
    renderHomePage();

    const machineControls = screen.getByTestId("home-machine-controls");
    /*
     * Watch, listen, operate, careful. Live View leads with Game and Input — all three are ways to
     * use the machine from here — then the music trio, then the operational tiles, then the ones
     * that interrupt the machine. Radio stands immediately before Last and Recent, which is
     * what makes those two readable without a longer label.
     *
     * Game and Input are absent here: remote_input_enabled is forced off above so the count is
     * about the machine controls rather than the Remote Input pair.
     */
    expect(
      within(machineControls)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "LiveLive View is turned off in Settings",
      "Radio",
      "Last",
      "Recent",
      "Menu",
      "Pause",
      "Backup",
      "Restore",
      "Reset",
      "Power",
    ]);
    expect(within(machineControls).getAllByRole("button", { name: /^pause$/i })).toHaveLength(1);
    expect(within(machineControls).queryByRole("button", { name: /^resume$/i })).toBeNull();
    // Reboot, Power Cycle and Power Off are rows of the Power sheet the last tile opens.
    fireEvent.click(within(machineControls).getByTestId("home-power-actions"));
    const powerRows = Array.from(
      screen.getByTestId("home-power-sheet").querySelectorAll("button[data-testid^='home-power-action-']"),
    ).map((button) => button.getAttribute("data-testid"));
    expect(powerRows).toEqual(["home-power-action-reboot", "home-power-action-power-off"]);
    fireEvent.keyDown(document.body, { key: "Escape" });

    fireEvent.click(within(machineControls).getByRole("button", { name: /^pause$/i }));

    await waitFor(() => expect(machineControlPayloadRef.current.pause.mutateAsync).toHaveBeenCalledTimes(1));
    expect(within(machineControls).queryByRole("button", { name: /^pause$/i })).toBeNull();
    expect(within(machineControls).getAllByRole("button", { name: /^resume$/i })).toHaveLength(1);

    fireEvent.click(within(machineControls).getByRole("button", { name: /^resume$/i }));
    await waitFor(() => expect(machineControlPayloadRef.current.resume.mutateAsync).toHaveBeenCalledTimes(1));
    expect(within(machineControls).getAllByRole("button", { name: /^pause$/i })).toHaveLength(1);
  }, 20000);

  it("hides experimental RAM actions when the feature flag is disabled", () => {
    featureFlagsRef.current.ram_snapshots_enabled = false;

    renderHomePage();

    const machineControls = screen.getByTestId("home-machine-controls");
    expect(within(machineControls).queryByRole("button", { name: /^save ram$/i })).toBeNull();
    expect(within(machineControls).queryByRole("button", { name: /^load ram$/i })).toBeNull();
    // With the flag off there is no Save RAM dialog to open, so the folder row has nowhere to be.
    expect(screen.queryByTestId("home-ram-folder-row")).toBeNull();
  });

  it("keeps app config management visible while gating advanced Home config actions", () => {
    statusPayloadRef.current.deviceInfo = {
      product: "C64 Ultimate",
      hostname: "c64u",
      firmware_version: "1.1.0",
      fpga_version: "122",
      core_version: "1.49",
      unique_id: "c64u-test",
    };
    const initialRender = renderHomePage();

    expect(screen.getByTestId("home-config-manage-app")).toBeInTheDocument();
    expect(screen.queryByTestId("home-config-save-file")).toBeNull();
    expect(screen.queryByTestId("home-config-load-file")).toBeNull();
    expect(screen.queryByTestId("home-config-clear-flash")).toBeNull();

    initialRender.unmount();
    featureFlagsRef.current.home_telnet_config_actions_enabled = true;
    renderHomePage();

    expect(screen.getByTestId("home-config-manage-app")).toBeInTheDocument();
  });

  it("manages app configs via dialogs", async () => {
    featureFlagsRef.current.home_telnet_config_actions_enabled = true;
    const savedAt = new Date("2024-01-01T00:00:00.000Z").toISOString();
    appConfigStatePayloadRef.current = {
      ...appConfigStatePayloadRef.current,
      appConfigs: [
        { id: "config-a", name: "Config A", savedAt },
        { id: "config-b", name: "Config B", savedAt },
      ],
      hasChanges: true,
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-config-revert-changes"));
    await waitFor(() => expect(appConfigStatePayloadRef.current.revertToInitial).toHaveBeenCalled());
    expect(toastSpy).toHaveBeenCalledWith({
      title: "Config reverted",
      description: "Verified against the initial snapshot.",
    });

    fireEvent.click(screen.getByTestId("home-config-save-app"));
    const saveDialog = screen.getByRole("dialog");
    fireEvent.click(within(saveDialog).getByRole("button", { name: /^save$/i }));
    expect(toastSpy).toHaveBeenCalledWith({
      title: "Name required",
      description: "Enter a config name first.",
    });

    fireEvent.change(within(saveDialog).getByPlaceholderText(/config name/i), {
      target: { value: "Config A" },
    });
    fireEvent.click(within(saveDialog).getByRole("button", { name: /^save$/i }));
    expect(toastSpy).toHaveBeenCalledWith({
      title: "Name already used",
      description: "Choose a unique config name.",
    });

    fireEvent.change(within(saveDialog).getByPlaceholderText(/config name/i), {
      target: { value: "Config C" },
    });
    fireEvent.click(within(saveDialog).getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(appConfigStatePayloadRef.current.saveCurrentConfig).toHaveBeenCalledWith("Config C"));
    expect(toastSpy).toHaveBeenCalledWith({
      title: "Saved to app",
      description: "Config C",
    });

    fireEvent.click(screen.getByTestId("home-config-load-app"));
    const loadDialog = screen.getByRole("dialog");
    fireEvent.click(within(loadDialog).getByRole("button", { name: /config a/i }));
    await waitFor(() => expect(appConfigStatePayloadRef.current.loadAppConfig).toHaveBeenCalled());
    expect(appConfigStatePayloadRef.current.loadAppConfig).toHaveBeenCalledWith({
      id: "config-a",
      name: "Config A",
      savedAt,
    });

    fireEvent.click(screen.getByTestId("home-config-manage-app"));
    const manageSheet = screen.getByTestId("manage-configs-sheet");
    expect(within(manageSheet).getByText("Config A")).toBeTruthy();

    fireEvent.click(
      within(manageSheet).getAllByRole("button", {
        name: /^rename$/i,
      })[0],
    );
    const renameDialog = screen.getByTestId("manage-configs-rename-dialog");
    fireEvent.change(within(renameDialog).getByDisplayValue("Config A"), {
      target: { value: "  New Name  " },
    });
    fireEvent.click(
      within(renameDialog).getByRole("button", {
        name: /^save$/i,
      }),
    );
    expect(appConfigStatePayloadRef.current.renameAppConfig).toHaveBeenCalledWith("config-a", "New Name");

    fireEvent.click(
      within(manageSheet).getAllByRole("button", {
        name: /^delete$/i,
      })[0],
    );
    const deleteDialog = screen.getByTestId("manage-configs-delete-dialog");
    fireEvent.click(
      within(deleteDialog).getByRole("button", {
        name: /^delete$/i,
      }),
    );
    expect(appConfigStatePayloadRef.current.deleteAppConfig).toHaveBeenCalledWith("config-a");
  }, 30000);

  it("reports revert verification failures with targeted error details", async () => {
    appConfigStatePayloadRef.current = {
      ...appConfigStatePayloadRef.current,
      hasChanges: true,
      revertToInitial: vi.fn().mockResolvedValue({
        status: "verification-failed",
        message: "Revert applied, but 2 settings did not match the initial snapshot.",
        mismatchCount: 2,
        mismatches: [
          { category: "Audio", item: "Vol", expected: "7", actual: "5" },
          { category: "Video", item: "Mode", expected: "PAL", actual: "NTSC" },
        ],
      }),
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-config-revert-changes"));

    await waitFor(() =>
      expect(reportUserErrorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "Config revert",
          title: "Config revert verification failed",
          description: "Revert applied, but 2 settings did not match the initial snapshot.",
          context: expect.objectContaining({ mismatchCount: 2 }),
        }),
      ),
    );
  });

  it("shows the unavailable toast when initial snapshot capture is requested but fails", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    appConfigStatePayloadRef.current = {
      ...appConfigStatePayloadRef.current,
      hasChanges: true,
      revertToInitial: vi.fn().mockResolvedValue({
        status: "missing-snapshot",
      }),
      captureInitialSnapshot: vi.fn().mockResolvedValue(null),
    };

    try {
      renderHomePage();

      fireEvent.click(screen.getByTestId("home-config-revert-changes"));

      await waitFor(() => expect(appConfigStatePayloadRef.current.captureInitialSnapshot).toHaveBeenCalled());
      expect(toastSpy).toHaveBeenCalledWith({
        title: "Initial snapshot unavailable",
        description: "Capture the current device config first, then run Revert again.",
      });
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it("shows Turbo Control and CPU Speed as not available on a device without them", () => {
    // An Ultimate-II+ cartridge has no U64 Specific Settings category at all.
    u64SettingsPayloadRef.current = undefined;
    c64CartridgePayloadRef.current = buildCartridgeSettingsPayload({ ramExpansionUnit: "Disabled", reuSize: "2 MB" });

    renderHomePage();

    expect(screen.getByTestId("home-cpu-turbo-control")).toHaveTextContent("Not available");
    expect(screen.getByTestId("home-cpu-speed-value")).toHaveTextContent("Not available");
    expect(screen.getByTestId("home-joystick-swapper")).toHaveTextContent("Not available");
  });

  it("renders CPU, Ports, and Video cards with the expected controls in page order", async () => {
    u64SettingsPayloadRef.current = buildU64SettingsPayload();
    c64CartridgePayloadRef.current = buildCartridgeSettingsPayload({
      ramExpansionUnit: "Enabled",
      reuSize: "512 KB",
    });
    userInterfacePayloadRef.current = buildUserInterfacePayload();

    renderHomePage();

    // CPU & RAM, Ports and Video are each their own top-level CollapsibleSection now,
    // rather than sharing a "Quick Config" column wrapper, so these query the page directly.
    expect(screen.getByTestId("home-cpu-speed-value").textContent).toBe("1");
    expectCpuControls();
    expectVideoControls();
    expectPortsControls();

    const cpuCard = screen.getByTestId("home-cpu-summary");
    const portsCard = screen.getByTestId("home-ports-summary");
    const videoCard = screen.getByTestId("home-video-summary");
    expect(cpuCard.getAttribute("data-section-label")).toBe("CPU & RAM");
    expect(portsCard.getAttribute("data-section-label")).toBe("Ports");
    expect(videoCard.getAttribute("data-section-label")).toBe("Video");
    expect(cpuCard.compareDocumentPosition(portsCard) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(portsCard.compareDocumentPosition(videoCard) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

    const slider = screen.getByTestId("home-cpu-speed-slider");
    const thumb = slider.querySelector('[role="slider"]');
    expect(thumb).toBeTruthy();
    fireEvent.keyDown(thumb!, { key: "ArrowRight" });

    expect(screen.getByTestId("home-cpu-speed-value").textContent).toBe("2");

    await waitFor(() =>
      expect(interactiveWriteMockRef.current).toHaveBeenCalledWith({
        "Turbo Control": "Manual",
        "CPU Speed": "2",
      }),
    );
  });

  it("shows RAM Size (REU) only for REU-capable RAM expansion modes", () => {
    c64CartridgePayloadRef.current = buildCartridgeSettingsPayload({
      ramExpansionUnit: "Disabled",
      reuSize: "512 KB",
    });

    const { rerender } = renderHomePage();

    expect(screen.getByTestId("quickconfig-ram-expansion")).toBeTruthy();
    expect(screen.queryByTestId("quickconfig-ram-size")).toBeNull();

    c64CartridgePayloadRef.current = buildCartridgeSettingsPayload({
      ramExpansionUnit: "Enabled",
      reuSize: "2 MB",
    });

    rerender(
      <RouterProvider
        router={buildRouter(<HomePage />)}
        future={{
          v7_startTransition: true,
          v7_relativeSplatPath: true,
        }}
      />,
    );

    expect(screen.getByTestId("quickconfig-ram-size")).toBeTruthy();
    expect(screen.getByTestId("quickconfig-ram-size")).toHaveTextContent("2 MB");

    c64CartridgePayloadRef.current = buildCartridgeSettingsPayload({
      ramExpansionUnit: "GeoRAM Mode",
      reuSize: "2 MB",
    });

    rerender(
      <RouterProvider
        router={buildRouter(<HomePage />)}
        future={{
          v7_startTransition: true,
          v7_relativeSplatPath: true,
        }}
      />,
    );

    expect(screen.queryByTestId("quickconfig-ram-size")).toBeNull();

    const unavailableRamExpansionPayload = buildCartridgeSettingsPayload({
      reuSize: "2 MB",
    });
    delete unavailableRamExpansionPayload["C64 and Cartridge Settings"].items["RAM Expansion Unit"];
    c64CartridgePayloadRef.current = unavailableRamExpansionPayload;

    rerender(
      <RouterProvider
        router={buildRouter(<HomePage />)}
        future={{
          v7_startTransition: true,
          v7_relativeSplatPath: true,
        }}
      />,
    );

    expect(screen.getByTestId("quickconfig-ram-expansion")).toHaveTextContent("Not available");
    expect(screen.queryByTestId("quickconfig-ram-size")).toBeNull();
  });

  it("uses the derived RAM dump folder path when no label metadata exists", () => {
    saveRamDumpFolderConfig({
      treeUri: "content://com.android.externalstorage.documents/tree/primary%3AC64%2Fdumps",
      rootName: null,
      selectedAt: "2024-01-01T00:00:00.000Z",
    });

    renderHomePage();

    openSaveRamDialog();
    expect(screen.getByTestId("ram-dump-folder-trigger").textContent).toContain("Internal storage/C64/dumps");

    clearRamDumpFolderConfig();
  });

  it("prefers an explicit RAM dump folder displayPath when one is stored", () => {
    saveRamDumpFolderConfig({
      treeUri: "content://com.android.externalstorage.documents/tree/primary%3AC64%2Fdumps",
      rootName: null,
      displayPath: "Pinned/Dumps",
      selectedAt: "2024-01-01T00:00:00.000Z",
    });

    renderHomePage();

    openSaveRamDialog();
    expect(screen.getByTestId("ram-dump-folder-trigger").textContent).toContain("Pinned/Dumps");

    clearRamDumpFolderConfig();
  });

  it("shows a pending RAM dump folder label while folder selection is in flight", async () => {
    const selectFolderSpy = vi.spyOn(ramDumpStorage, "selectRamDumpFolder").mockReturnValue(new Promise(() => {}));

    renderHomePage();
    openSaveRamDialog();
    fireEvent.click(screen.getByTestId("ram-dump-folder-trigger"));

    await waitFor(() => expect(screen.getByTestId("ram-dump-folder-trigger").textContent).toContain("Changing…"));

    selectFolderSpy.mockRestore();
  });

  it("updates CPU speed without touching turbo control when turbo options are unavailable", async () => {
    u64SettingsPayloadRef.current = buildU64SettingsPayload({
      cpuSpeed: "1",
      turboControlOptions: [],
    });

    renderHomePage();

    const slider = screen.getByTestId("home-cpu-speed-slider");
    const thumb = slider.querySelector('[role="slider"]');
    expect(thumb).toBeTruthy();

    fireEvent.keyDown(thumb!, { key: "ArrowRight" });

    // CPU speed commit goes via interactive write; setConfigValue is not used for CPU Speed changes.
    // With no turbo options, no setConfigValue call of any kind should happen.
    await waitFor(() => expect(screen.getByTestId("home-cpu-speed-value").textContent).toBe("2"));
    expect(c64ApiMockRef.current.setConfigValue).not.toHaveBeenCalledWith(
      "U64 Specific Settings",
      "Turbo Control",
      expect.anything(),
    );
  });

  it("preserves C64U padded CPU speed option tokens when committing from the Home slider", async () => {
    u64SettingsPayloadRef.current = buildU64SettingsPayload({
      cpuSpeed: " 1",
      cpuSpeedOptions: [" 1", " 2", " 4"],
      turboControl: "Off",
      turboControlOptions: ["Off", "Manual", "C64U Turbo Registers", "TurboEnable Bit"],
    });

    renderHomePage();

    const slider = screen.getByTestId("home-cpu-speed-slider");
    const thumb = slider.querySelector('[role="slider"]');
    expect(thumb).toBeTruthy();

    fireEvent.keyDown(thumb!, { key: "ArrowRight" });

    await waitFor(() =>
      expect(interactiveWriteMockRef.current).toHaveBeenCalledWith({
        "Turbo Control": "Manual",
        "CPU Speed": " 2",
      }),
    );
  });

  it("avoids redundant turbo-control writes when the desired turbo mode is already active", async () => {
    u64SettingsPayloadRef.current = buildU64SettingsPayload({
      cpuSpeed: "2",
      turboControl: "Manual",
      turboControlOptions: ["Manual", "Off"],
    });

    renderHomePage();

    const slider = screen.getByTestId("home-cpu-speed-slider");
    const thumb = slider.querySelector('[role="slider"]');
    expect(thumb).toBeTruthy();

    fireEvent.keyDown(thumb!, { key: "ArrowRight" });

    // CPU speed commit goes via interactive write; only Turbo Control auto-adjust uses setConfigValue.
    // Turbo is already "Manual", so no redundant write should happen.
    await waitFor(() => expect(screen.getByTestId("home-cpu-speed-value").textContent).toBe("3"));
    expect(interactiveWriteMockRef.current).toHaveBeenCalledWith({
      "CPU Speed": "3",
    });
    expect(c64ApiMockRef.current.setConfigValue).not.toHaveBeenCalledWith(
      "U64 Specific Settings",
      "Turbo Control",
      expect.anything(),
    );
  });

  it("rolls back the CPU speed preview when the interactive commit fails", async () => {
    interactiveWriteMockRef.current = vi.fn().mockRejectedValue(new Error("CPU write failed"));
    u64SettingsPayloadRef.current = buildU64SettingsPayload({
      cpuSpeed: "1",
      turboControl: "Manual",
      turboControlOptions: ["Manual", "Off"],
    });

    renderHomePage();

    const slider = screen.getByTestId("home-cpu-speed-slider");
    const thumb = slider.querySelector('[role="slider"]');
    expect(thumb).toBeTruthy();

    fireEvent.keyDown(thumb!, { key: "ArrowRight" });

    await waitFor(() => expect(screen.getByTestId("home-cpu-speed-value")).toHaveTextContent("1"));
    expect(interactiveWriteMockRef.current).toHaveBeenCalledWith({
      "CPU Speed": "2",
    });
    expect(c64ApiMockRef.current.setConfigValue).not.toHaveBeenCalledWith(
      "U64 Specific Settings",
      "Turbo Control",
      expect.anything(),
    );
  });

  it("shows no Keyboard Light card and reads no Keyboard Lighting on a device without that category", async () => {
    deviceCategories.keyboardLighting = false;
    ledStripPayloadRef.current = { "LED Strip Settings": buildLightingPayload() };

    renderHomePage();

    expectLightingControls("home-led", "Case Light");
    expect(screen.queryByTestId("home-keyboard-lighting-summary")).toBeNull();
    expect([...enabledConfigReadsRef.current].some((read) => read.startsWith("Keyboard Lighting|"))).toBe(false);
  });

  it("renders the quick actions RAM folder row and LED lighting case + keyboard cards in order", async () => {
    userInterfacePayloadRef.current = buildUserInterfacePayload();
    ledStripPayloadRef.current = {
      "LED Strip Settings": buildLightingPayload(),
    };
    keyboardLightingPayloadRef.current = {
      "Keyboard Lighting": buildLightingPayload({
        fixedColor: "Magenta",
        fixedColorOptions: ["Magenta", "Fuchsia", "White"],
        intensity: "8",
        pattern: "Single Color",
        patternOptions: ["Single Color", "Circular"],
      }),
    };

    renderHomePage();

    expectUserInterfaceControls("home-user-interface");
    // "LED lighting" no longer has its own sub-heading inside the group: the merged
    // "Lighting" card's own CollapsibleSection title already says so, and repeating it a
    // second time immediately below would be redundant.
    expect(within(screen.getByTestId("home-lighting-group")).getByText("Lighting")).toBeTruthy();
    expectLightingControls("home-led", "Case Light");
    expect(screen.getByTestId("home-led-pattern")).toHaveTextContent("Single Color");
    expect(screen.getByTestId("home-keyboard-lighting-summary")).toBeInTheDocument();
    expect(screen.getByTestId("home-keyboard-lighting-pattern")).toHaveTextContent("Single Color");
    expect(screen.queryByTestId("home-keyboard-lighting-deferred")).toBeNull();
    expect(screen.queryByTestId("home-keyboard-lighting-load")).toBeNull();

    // The RAM folder row is no longer a Quick Action: it is shown inside the Save RAM and Load RAM
    // dialogs, where the folder it names is about to be used.
    const machineSection = screen.getByTestId("home-machine-controls").closest('[data-section-label="Quick actions"]');
    expect(machineSection).toBeTruthy();
    // Not opened here: this test is about the order of the cards on the page, and a dialog left
    // open changes the scroll-lock state a later assertion reads. That the row is inside the
    // dialog is covered by the RAM-folder tests above.
    expect(screen.queryByTestId("home-ram-folder-row")).toBeNull();

    // Each of these is now its own top-level CollapsibleSection rather than a shared
    // "secondary cards" column, so the order check below runs against the page directly.
    // "home-user-interface-summary" is the outer CollapsibleSection - it is what carries
    // data-section-label, since the inner card's own label is hidden in favor of it.
    const userInterfaceCard = screen.getByTestId("home-user-interface-summary");
    const lightingGroup = screen.getByTestId("home-lighting-group");
    const caseLightingCard = screen.getByTestId("home-led-summary");
    const keyboardLightingCard = screen.getByTestId("home-keyboard-lighting-summary");
    expect(userInterfaceCard.getAttribute("data-section-label")).toBe("User Interface");
    expect(caseLightingCard.getAttribute("data-section-label")).toBe("Case Light");
    expect(keyboardLightingCard.getAttribute("data-section-label")).toBe("Keyboard Light");
    expect(screen.queryByTestId("home-ram-dump-folder")).toBeNull();
    expect(userInterfaceCard.compareDocumentPosition(lightingGroup) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(lightingGroup.compareDocumentPosition(caseLightingCard) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(caseLightingCard.compareDocumentPosition(keyboardLightingCard) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    );

    const ledModeSelect = screen.getByTestId("home-led-mode");
    fireEvent.click(ledModeSelect);
    await waitFor(() => expect(document.body.getAttribute("data-scroll-locked")).toBe("1"));
    fireEvent.keyDown(document.activeElement ?? ledModeSelect, {
      key: "Escape",
    });
  });

  it("keeps the lighting header calm when no profile automation or manual lock chip is active", () => {
    ledStripPayloadRef.current = {
      "LED Strip Settings": buildLightingPayload(),
    };
    keyboardLightingPayloadRef.current = {
      "Keyboard Lighting": buildLightingPayload(),
    };

    renderHomePage();

    expect(screen.getByTestId("home-lighting-profile-chip")).toHaveTextContent("Device look");
    expect(screen.queryByTestId("home-lighting-automation-chip")).toBeNull();
    expect(screen.queryByTestId("home-lighting-lock-chip")).toBeNull();
    expect(screen.getByTestId("home-lighting-lock-toggle")).toHaveTextContent("Hold look");
  });

  it("shows Single Color for lighting patterns while sending the raw API value", async () => {
    ledStripPayloadRef.current = {
      "LED Strip Settings": buildLightingPayload({
        pattern: "Outward",
        patternOptions: ["SingleColor", "Outward"],
      }),
    };
    keyboardLightingPayloadRef.current = {
      "Keyboard Lighting": buildLightingPayload({
        pattern: "Single Color",
        patternOptions: ["Single Color", "Circular"],
      }),
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-led-pattern"));
    fireEvent.click(await screen.findByRole("option", { name: /^Single Color$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("home-led-pattern")).toHaveTextContent("Single Color");
      expect(screen.getByTestId("home-keyboard-lighting-pattern")).toHaveTextContent("Single Color");
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "LED Strip Settings",
        "LedStrip Pattern",
        "SingleColor",
      );
    });
  });

  it("updates CPU, Video, Ports, user interface, and lighting controls from the Home page", async () => {
    u64SettingsPayloadRef.current = buildU64SettingsPayload({
      analogVideoMode: "CVBS + SVideo",
      analogVideoModeOptions: ["CVBS + SVideo", "RGB"],
      badlineTiming: "Enabled",
      cpuSpeed: "1",
      digitalVideoMode: "Auto",
      digitalVideoModeOptions: ["Auto", "HDMI", "DVI"],
      hdmiResolution: "SD (480p/576p)",
      joystickSwapper: "Normal",
      serialBusMode: "All Connected",
      superCpuDetect: "Disabled",
      systemMode: "PAL",
      turboControl: "Off",
      userPortPower: "Enabled",
    });
    c64CartridgePayloadRef.current = buildCartridgeSettingsPayload({
      cartridgePreference: "Auto",
      ramExpansionUnit: "Enabled",
      reuSize: "512 KB",
    });
    userInterfacePayloadRef.current = buildUserInterfacePayload({
      colorScheme: "Commodore Blue",
      interfaceType: "Overlay on HDMI",
      navigationStyle: "WASD Cursors",
    });

    ledStripPayloadRef.current = {
      "LED Strip Settings": buildLightingPayload({
        intensity: "10",
      }),
    };
    keyboardLightingPayloadRef.current = {
      "Keyboard Lighting": buildLightingPayload({
        fixedColor: "Magenta",
        fixedColorOptions: ["Magenta", "Fuchsia", "White"],
        intensity: "8",
        pattern: "Single Color",
        patternOptions: ["Single Color", "Circular"],
      }),
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-cpu-turbo-control"));
    fireEvent.click(await screen.findByRole("option", { name: /C64U Turbo Registers/i }));

    const cpuSliderThumb = screen.getByTestId("home-cpu-speed-slider").querySelector('[role="slider"]');
    expect(cpuSliderThumb).toBeTruthy();
    fireEvent.keyDown(cpuSliderThumb!, { key: "ArrowRight" });

    fireEvent.click(screen.getByTestId("home-cpu-badline-timing"));
    fireEvent.click(screen.getByTestId("home-cpu-supercpu-detect"));

    fireEvent.click(screen.getByTestId("home-video-mode"));
    fireEvent.click(await screen.findByRole("option", { name: /NTSC/i }));

    fireEvent.click(screen.getByTestId("home-video-analog"));
    fireEvent.click(await screen.findByRole("option", { name: /^RGB$/i }));

    fireEvent.click(screen.getByTestId("home-video-hdmi-resolution"));
    fireEvent.click(await screen.findByRole("option", { name: /FullHD \(1080p\)/i }));

    fireEvent.click(screen.getByTestId("home-video-digital"));
    fireEvent.click(await screen.findByRole("option", { name: /^DVI$/i }));

    fireEvent.click(screen.getByTestId("home-video-scanlines"));

    fireEvent.click(screen.getByTestId("home-joystick-swapper"));
    fireEvent.click(await screen.findByRole("option", { name: /WASD Port 2/i }));

    fireEvent.click(screen.getByTestId("home-serial-bus-mode"));
    fireEvent.click(await screen.findByRole("option", { name: /C64 <-> External/i }));

    fireEvent.click(screen.getByTestId("home-cartridge-preference"));
    fireEvent.click(await screen.findByRole("option", { name: /^Manual$/i }));

    fireEvent.click(screen.getByTestId("quickconfig-ram-size"));
    fireEvent.click(await screen.findByRole("option", { name: /^2 MB$/i }));

    fireEvent.click(screen.getByTestId("quickconfig-ram-expansion"));
    fireEvent.click(await screen.findByRole("option", { name: /^GeoRAM Mode$/i }));

    expect(screen.queryByTestId("quickconfig-ram-size")).toBeNull();

    fireEvent.click(screen.getByTestId("home-user-port-power"));

    fireEvent.click(screen.getByTestId("home-user-interface-overlay"));
    fireEvent.click(screen.getByTestId("home-user-interface-wasd-cursors"));

    fireEvent.click(screen.getByTestId("home-user-interface-color-scheme"));
    fireEvent.click(await screen.findByRole("option", { name: /Ultimate Black/i }));

    fireEvent.click(screen.getByTestId("home-led-mode"));
    fireEvent.click(await screen.findByRole("option", { name: /Rainbow/i }));

    fireEvent.click(screen.getByTestId("home-led-auto-sid"));

    fireEvent.click(screen.getByTestId("home-led-pattern"));
    fireEvent.click(await screen.findByRole("option", { name: /Outward/i }));

    fireEvent.click(screen.getByTestId("home-led-color"));
    fireEvent.click(await screen.findByRole("option", { name: /Green/i }));

    fireEvent.click(screen.getByTestId("home-led-sid-select"));
    fireEvent.click(await screen.findByRole("option", { name: /SID 2/i }));

    fireEvent.click(screen.getByTestId("home-led-tint"));
    fireEvent.click(await screen.findByRole("option", { name: /Warm/i }));

    const colorSliderThumb = screen.getByTestId("home-led-color-slider").querySelector('[role="slider"]');
    const intensitySliderThumb = screen.getByTestId("home-led-intensity-slider").querySelector('[role="slider"]');
    const keyboardColorSliderThumb = screen
      .getByTestId("home-keyboard-lighting-color-slider")
      .querySelector('[role="slider"]');
    const keyboardIntensitySliderThumb = screen
      .getByTestId("home-keyboard-lighting-intensity-slider")
      .querySelector('[role="slider"]');
    expect(colorSliderThumb).toBeTruthy();
    expect(intensitySliderThumb).toBeTruthy();
    expect(keyboardColorSliderThumb).toBeTruthy();
    expect(keyboardIntensitySliderThumb).toBeTruthy();
    fireEvent.keyDown(colorSliderThumb!, { key: "ArrowRight" });
    fireEvent.keyDown(intensitySliderThumb!, { key: "ArrowRight" });

    fireEvent.click(screen.getByTestId("home-keyboard-lighting-mode"));
    fireEvent.click(await screen.findByRole("option", { name: /Rainbow/i }));

    fireEvent.click(screen.getByTestId("home-keyboard-lighting-auto-sid"));

    fireEvent.click(screen.getByTestId("home-keyboard-lighting-pattern"));
    fireEvent.click(await screen.findByRole("option", { name: /Circular/i }));

    fireEvent.click(screen.getByTestId("home-keyboard-lighting-color"));
    fireEvent.click(await screen.findByRole("option", { name: /Fuchsia/i }));

    fireEvent.click(screen.getByTestId("home-keyboard-lighting-sid-select"));
    fireEvent.click(await screen.findByRole("option", { name: /SID 2/i }));

    fireEvent.click(screen.getByTestId("home-keyboard-lighting-tint"));
    fireEvent.click(await screen.findByRole("option", { name: /Warm/i }));

    fireEvent.keyDown(keyboardColorSliderThumb!, { key: "ArrowRight" });
    fireEvent.keyDown(keyboardIntensitySliderThumb!, { key: "ArrowRight" });

    await waitFor(() => {
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "Turbo Control",
        "C64U Turbo Registers",
      );
      expect(interactiveWriteMockRef.current).toHaveBeenCalledWith({
        "Turbo Control": "Manual",
        "CPU Speed": "2",
      });
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "Badline Timing",
        "Disabled",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "SuperCPU Detect (D0BC)",
        "Enabled",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith("U64 Specific Settings", "System Mode", "NTSC");
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "Analog Video Mode",
        "RGB",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "HDMI Scan Resolution",
        "FullHD (1080p)",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "Digital Video Mode",
        "DVI",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "HDMI Scan lines",
        "Enabled",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "Joystick Swapper",
        "WASD Port 2",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "Serial Bus Mode",
        "C64 <-> External",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "C64 and Cartridge Settings",
        "Cartridge Preference",
        "Manual",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "C64 and Cartridge Settings",
        "RAM Expansion Unit",
        "GeoRAM Mode",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "C64 and Cartridge Settings",
        "REU Size",
        "2 MB",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "UserPort Power Enable",
        "Disabled",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "User Interface Settings",
        "Interface Type",
        "Freeze",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "User Interface Settings",
        "Navigation Style",
        "Quick Search",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "User Interface Settings",
        "Color Scheme",
        "Ultimate Black",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "LED Strip Settings",
        "LedStrip Mode",
        "Rainbow",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "LED Strip Settings",
        "LedStrip Auto SID Mode",
        "Disabled",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "LED Strip Settings",
        "LedStrip Pattern",
        "Outward",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith("LED Strip Settings", "Fixed Color", "Green");
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "LED Strip Settings",
        "LedStrip SID Select",
        "SID 2",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith("LED Strip Settings", "Color tint", "Warm");
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "Keyboard Lighting",
        "LedStrip Mode",
        "Rainbow",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "Keyboard Lighting",
        "LedStrip Auto SID Mode",
        "Disabled",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "Keyboard Lighting",
        "LedStrip Pattern",
        "Circular",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith("Keyboard Lighting", "Fixed Color", "Fuchsia");
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith(
        "Keyboard Lighting",
        "LedStrip SID Select",
        "SID 2",
      );
      expect(c64ApiMockRef.current.setConfigValue).toHaveBeenCalledWith("Keyboard Lighting", "Color tint", "Warm");
    });
  }, 90000);

  it("renders keyboard lighting controls by default on the Home card without requiring a Load action", async () => {
    keyboardLightingPayloadRef.current = {
      "Keyboard Lighting": buildLightingPayload({
        fixedColor: "Magenta",
        fixedColorOptions: ["Magenta", "Fuchsia", "White"],
        intensity: "8",
        pattern: "Single Color",
        patternOptions: ["Single Color", "Circular"],
      }),
    };

    renderHomePage();

    expect(screen.getByTestId("home-keyboard-lighting-summary")).toBeInTheDocument();
    expect(screen.queryByTestId("home-keyboard-lighting-deferred")).toBeNull();
    expect(screen.queryByTestId("home-keyboard-lighting-load")).toBeNull();
    expect(screen.getByTestId("home-keyboard-lighting-pattern")).toHaveTextContent("Single Color");
  });

  it("handles save-to-app error path", async () => {
    const savedAt = new Date("2024-01-01T00:00:00.000Z").toISOString();
    appConfigStatePayloadRef.current = {
      ...appConfigStatePayloadRef.current,
      appConfigs: [{ id: "config-a", name: "Config A", savedAt }],
      hasChanges: true,
      saveCurrentConfig: vi.fn().mockRejectedValue(new Error("save boom")),
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-config-save-app"));
    const saveDialog = screen.getByRole("dialog");
    fireEvent.change(within(saveDialog).getByPlaceholderText(/config name/i), {
      target: { value: "New Config" },
    });
    fireEvent.click(within(saveDialog).getByRole("button", { name: /^save$/i }));

    await waitFor(() =>
      expect(reportUserErrorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "APP_CONFIG_SAVE",
        }),
      ),
    );
  }, 30000);

  it("handles load-from-app error path", async () => {
    const savedAt = new Date("2024-01-01T00:00:00.000Z").toISOString();
    appConfigStatePayloadRef.current = {
      ...appConfigStatePayloadRef.current,
      appConfigs: [
        { id: "config-a", name: "Config A", savedAt },
        { id: "config-b", name: "Config B", savedAt },
      ],
      loadAppConfig: vi.fn().mockRejectedValue(new Error("load boom")),
    };

    renderHomePage();

    fireEvent.click(screen.getByTestId("home-config-load-app"));
    const loadDialog = screen.getByRole("dialog");
    fireEvent.click(within(loadDialog).getByRole("button", { name: /config a/i }));

    await waitFor(() =>
      expect(reportUserErrorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "APP_CONFIG_LOAD",
        }),
      ),
    );
  }, 30000);
});

describe("HomePage streaming capability gate", () => {
  // Integrated computers report core_version; a U2 cartridge does not (pass null).
  const connectDevice = (product: string, coreVersion: string | null = "1") => {
    statusPayloadRef.current.deviceInfo = {
      product,
      hostname: "device",
      firmware_version: "1.0.0",
      fpga_version: "1",
      ...(coreVersion ? { core_version: coreVersion } : {}),
      unique_id: "ID",
    };
  };

  it("hides the Streams section for a U2 (Ultimate II) device — no core_version / no /v1/streams", () => {
    connectDevice("Ultimate II+", null);
    renderHomePage();
    expect(screen.queryByTestId("home-stream-status")).toBeNull();
  });

  it("shows the Streams section for a C64U device", () => {
    connectDevice("C64 Ultimate");
    renderHomePage();
    expect(screen.getByTestId("home-stream-status")).toBeTruthy();
  });

  it("shows the Streams section for a U64 device", () => {
    connectDevice("Ultimate 64 Elite");
    renderHomePage();
    expect(screen.getByTestId("home-stream-status")).toBeTruthy();
  });

  it("offers no Game tile on a U2, which has neither a picture to stream nor joystick relay", () => {
    connectDevice("Ultimate II+", null);
    renderHomePage();
    expect(screen.queryByTestId("home-machine-inline-openGameMode")).toBeNull();
    expect(screen.getByTestId("home-machine-inline-openRemoteInput")).toBeTruthy();
  });

  it("offers the Game tile on a C64U", () => {
    connectDevice("C64 Ultimate");
    renderHomePage();
    expect(screen.getByTestId("home-machine-inline-openGameMode")).toBeTruthy();
  });

  it("shows streaming on a U2 when its REST config advertises VIC/audio (capability-driven, not family-driven)", () => {
    connectDevice("Ultimate II+", null);
    streamPayloadRef.current = {
      "Data Streams": {
        items: {
          "Stream VIC to": { selected: "239.0.1.64:11000" },
          "Stream Audio to": { selected: "off" },
        },
      },
    };
    renderHomePage();
    expect(screen.getByTestId("home-stream-status")).toBeTruthy();
  });
});

describe("HomePage offline arrangement", () => {
  /*
   * With nothing connected and the selected device never yet set up, Home is not a wall of
   * "Not available": it leads with search and with what works on this device alone, offers the one
   * thing there is to do, and draws the machine cards as headers with no bodies.
   */
  const seedUntouchedBootstrapDefault = () => {
    localStorage.setItem(
      "c64u_saved_devices:v1",
      JSON.stringify({
        version: 1,
        selectedDeviceId: "bootstrap",
        devices: [
          {
            id: "bootstrap",
            name: "c64u",
            nameSource: "INFERRED",
            host: "c64u",
            type: "",
            typeSource: "INFERRED",
            httpPort: 80,
            ftpPort: 21,
            telnetPort: 23,
            lastKnownProduct: null,
            lastKnownHostname: null,
            lastKnownUniqueId: null,
            lastSuccessfulConnectionAt: null,
            lastUsedAt: null,
            hasPassword: false,
          },
        ],
        summaries: {},
        summaryLru: [],
        hasEverHadMultipleDevices: false,
      }),
    );
    resetSavedDevicesCacheForTests();
  };

  it("keeps the Home search field visible outside all cards", () => {
    renderWithRouter(<HomePage />);

    const searchField = screen.getByRole("button", { name: "Search the app" });
    expect(searchField).toBeVisible();
    expect(searchField.closest("[data-section-scope]")).toBeNull();
    expect(screen.queryByTestId("home-search-card")).toBeNull();
    expect(screen.queryByTestId("home-section-toggle-search")).not.toBeInTheDocument();
  });

  beforeEach(() => {
    seedUntouchedBootstrapDefault();
    statusPayloadRef.current = { isConnected: false, isConnecting: false, deviceInfo: null };
  });

  afterEach(() => {
    seedPreviouslyConnectedDevice();
    resetSavedDevicesCacheForTests();
  });

  // Search first, then the actions. The promoted actions live in the machine's grid rather than a
  // section of their own: this app is a remote control first, and a banner over the standalone
  // player over-weighted it — and with Live View among them the banner's claim was not even true.
  it("leads with the search field, then the promoted actions", () => {
    renderWithRouter(<HomePage />);
    expect(screen.getByTestId("home-search-field")).toBeInTheDocument();
    expect(screen.queryByTestId("home-listen-and-play")).toBeNull();
    expect(screen.getByTestId("home-tile-action.sid-radio")).toBeInTheDocument();
  });

  it("offers the Connect a C64 card in place of the machine quick actions", () => {
    renderWithRouter(<HomePage />);
    expect(screen.getByTestId("home-connect-c64")).toBeInTheDocument();
    expect(screen.getByTestId("home-connect-c64-wizard")).toBeInTheDocument();
  });

  it("puts the Connect a C64 card after the tiles that work without one, as its copy says", () => {
    // The card reads "Everything above works without one" and was drawn above those tiles.
    renderWithRouter(<HomePage />);
    const tiles = screen.getByTestId("home-promoted-actions");
    const card = screen.getByTestId("home-connect-c64");
    expect(tiles.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the app version only, not two rows both saying Not connected", () => {
    renderWithRouter(<HomePage />);
    expect(screen.getByTestId("home-system-version")).toBeInTheDocument();
    expect(screen.queryByTestId("home-system-device")).toBeNull();
    expect(screen.queryByTestId("home-system-firmware")).toBeNull();
  });

  it("renders the device section HEADERS, with their bodies closed", () => {
    renderWithRouter(<HomePage />);
    for (const sectionId of ["cpu-ram", "ports", "video", "drives", "printers", "config-actions"]) {
      expect(screen.getByTestId(`home-section-toggle-${sectionId}`), sectionId).toBeInTheDocument();
      expect(document.getElementById(`home-section-body-${sectionId}`), sectionId).toBeNull();
    }
  });

  it("says once, above the closed cards, why they are closed", () => {
    renderWithRouter(<HomePage />);
    expect(screen.getByTestId("home-connect-c64").textContent).toContain(
      "Connect a C64 Ultimate to reach its settings",
    );
  });

  it("does not write to the section store while the cards are drawn closed", () => {
    renderWithRouter(<HomePage />);
    // A user who had Drives open must find it open again when their machine comes back.
    expect(readSectionStates("home").get("drives")).toBeUndefined();
    expect(readSectionStates("home").get("cpu-ram")).toBeUndefined();
  });

  it("offers the four promoted tiles, each disabled with its reason where it cannot run", () => {
    renderWithRouter(<HomePage />);
    for (const entryId of ["action.sid-radio", "action.resume-session", "action.recently-played"]) {
      expect(screen.getByTestId(`home-tile-${entryId}`), entryId).toBeInTheDocument();
    }
    /*
     * Greyed with no sentence under it. "Nothing has been played yet" restates a tile already
     * labelled Resume and names nothing to act on, and it ran past the bottom of the card. A
     * reason that DOES point somewhere — a device to connect, a switch to turn on — is still
     * shown, which the Live View assertions below cover.
     */
    const resume = screen.getByTestId("home-tile-action.resume-session");
    expect(resume).toBeDisabled();
    expect(resume.textContent).toBe("Last");

    // Disabled, but with no line of its own: "Nothing has been opened yet" only restates a greyed
    // tile labelled Recent, and a line under every tile is what made this row look heavier than
    // the machine's actions. A reason that says something — a device, or a switch — is still shown.
    const recent = screen.getByTestId("home-tile-action.recently-played");
    expect(recent).toBeDisabled();
    expect(recent.textContent).toBe("Recent");
  });

  it("names the last tune without its file extension, so the name fits the tile on one line", () => {
    localStorage.setItem(
      "c64u_playback_session:v1",
      JSON.stringify({
        playlistKey: "c64u_playlist:v2:shared",
        currentItemId: "ultimate:x:/Chess.sid",
        currentItemLabel: "Chess.sid",
      }),
    );
    try {
      renderWithRouter(<HomePage />);
      expect(screen.getByTestId("home-tile-action.resume-session").textContent).toBe("LastChess");
    } finally {
      localStorage.removeItem("c64u_playback_session:v1");
    }
  });

  it("keeps the Live View tile listed, disabled and without a connection sentence, like the other greyed tiles", () => {
    featureFlagsRef.current.live_view_enabled = true;
    renderWithRouter(<HomePage />);
    const tile = screen.getByTestId("home-tile-home.section.live-view");
    expect(tile).toBeDisabled();
    expect(tile.textContent).toBe("Live");
  });

  it("names the switch on the Live View tile when Live View itself is turned off", () => {
    featureFlagsRef.current.live_view_enabled = false;
    renderWithRouter(<HomePage />);
    const tile = screen.getByTestId("home-tile-home.section.live-view");
    expect(tile).toBeDisabled();
    expect(tile.textContent).toContain("turned off in Settings");
  });
});
