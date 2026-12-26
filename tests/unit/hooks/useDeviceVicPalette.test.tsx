/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  configItem: vi.fn(),
  connectionEpoch: vi.fn(),
  appVisible: vi.fn(),
  readFtpFile: vi.fn(),
  resolveFtpConnectionOptions: vi.fn(),
  addLog: vi.fn(),
  categories: { current: ["U64 Specific Settings"] as string[] },
  categoriesPlaceholder: { current: false },
}));

vi.mock("@/hooks/useC64Connection", () => ({
  useC64ConfigItem: mocks.configItem,
  useConnectionRoutingEpoch: mocks.connectionEpoch,
  useC64Categories: () => ({
    data: { categories: mocks.categories.current, errors: [] },
    isPlaceholderData: mocks.categoriesPlaceholder.current,
  }),
}));

vi.mock("@/hooks/useScreenActivity", () => ({
  useAppVisibilityState: mocks.appVisible,
}));

vi.mock("@/lib/ftp/ftpClient", () => ({
  readFtpFile: mocks.readFtpFile,
}));

vi.mock("@/lib/ftp/ftpConfig", () => ({
  resolveFtpConnectionOptions: mocks.resolveFtpConnectionOptions,
}));

vi.mock("@/lib/logging", () => ({
  addLog: mocks.addLog,
}));

import { useDeviceVicPalette } from "@/hooks/useDeviceVicPalette";
import { showPaletteOfDevice } from "@/lib/streams/devicePalette";
import {
  DEVICE_VIC_PALETTE_ID,
  __resetVicPalette,
  activeVicPalette,
  setActiveVicPalette,
} from "@/lib/streams/vicPalette";

const PALETTE_CATEGORY = "U64 Specific Settings";
const PALETTE_ITEM = "Palette Definition";

/**
 * `Palette Definition` holds a bare FILENAME, never a path.
 *
 * The firmware stores only the truncated file name (`FileTypePalette::executeFlash`) and lists the
 * contents of `/flash/data` as the permitted values (`U64Config::list_palettes`); a real c64u
 * reports e.g. `"mine.vpl"`. The fixtures below therefore use file names, and the assertions pin
 * the `/Flash/data` prefix the hook has to put back in front of them — reading the raw value as an
 * FTP path fails on every real device and silently falls back to the built-in palette.
 */
const deviceConfig = (filename: string) => ({
  [PALETTE_CATEGORY]: {
    items: {
      [PALETTE_ITEM]: { value: filename },
    },
  },
});

const deviceVpl = (description: string, red = "12 34 56") => `# NAME: Device palette
# DESC: ${description}
00 00 00
f7 f7 f7
${red}
6a d4 cd
98 35 a4
4c b4 42
2c 29 b1
ef ef 5d
98 4e 20
5b 38 00
d1 67 6d
4a 4a 4a
7b 7b 7b
9f ef 93
6d 6a ef
b2 b2 b2`;

const createWrapper = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
};

describe("useDeviceVicPalette", () => {
  beforeEach(() => {
    localStorage.clear();
    __resetVicPalette();
    mocks.connectionEpoch.mockReturnValue(0);
    mocks.appVisible.mockReturnValue(true);
    mocks.configItem.mockReturnValue({ data: deviceConfig("device.vpl") });
    mocks.resolveFtpConnectionOptions.mockResolvedValue({ host: "u64" });
    mocks.readFtpFile.mockResolvedValue({ data: btoa(deviceVpl("From the configured device VPL")) });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("loads the configured VPL while automatic mode is selected", async () => {
    renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

    await waitFor(() => expect(activeVicPalette().description).toBe("From the configured device VPL"));
    expect(mocks.readFtpFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/Flash/data/device.vpl", timeoutMs: 3_000, __c64uIntent: "background" }),
    );
  });

  it("reads palette configuration returned without an items wrapper", async () => {
    mocks.configItem.mockReturnValue({
      data: {
        [PALETTE_CATEGORY]: {
          [PALETTE_ITEM]: { value: "direct.vpl" },
        },
      },
    });
    mocks.readFtpFile.mockResolvedValue({ data: btoa(deviceVpl("Direct configuration")) });

    renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

    await waitFor(() => expect(activeVicPalette().description).toBe("Direct configuration"));
    expect(mocks.readFtpFile).toHaveBeenCalledWith(expect.objectContaining({ path: "/Flash/data/direct.vpl" }));
  });

  it("refreshes the same configured VPL after returning from a manual palette", async () => {
    mocks.readFtpFile.mockResolvedValueOnce({ data: btoa(deviceVpl("Original device VPL")) });
    mocks.readFtpFile.mockResolvedValueOnce({ data: btoa(deviceVpl("Refreshed device VPL", "ab cd ef")) });
    renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

    await waitFor(() => expect(activeVicPalette().description).toBe("Original device VPL"));
    act(() => setActiveVicPalette("monochrome"));
    expect(activeVicPalette().id).toBe("monochrome");
    act(() => setActiveVicPalette(DEVICE_VIC_PALETTE_ID));

    await waitFor(() => expect(activeVicPalette().description).toBe("Refreshed device VPL"));
    expect(mocks.readFtpFile).toHaveBeenCalledTimes(2);
  });

  it("waits until the app is visible before refreshing the device palette", async () => {
    mocks.appVisible.mockReturnValue(false);
    const hook = renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

    await waitFor(() => expect(activeVicPalette().description).toBe("From the configured device VPL"));
    expect(mocks.readFtpFile).toHaveBeenCalledTimes(1);
    mocks.appVisible.mockReturnValue(true);
    hook.rerender();

    await waitFor(() => expect(mocks.readFtpFile).toHaveBeenCalledTimes(2));
  });

  describe("a palette pinned from the machine", () => {
    /**
     * Storage only holds an id. For a palette that came off the machine there is nothing behind
     * that id in the built-in table, so it has to be read again on every cold start — otherwise the
     * app paints Default while the UI still shows the device palette as the chosen one.
     */
    it("re-reads its file on a cold start, so the choice survives closing the app", async () => {
      localStorage.setItem("c64u_vic_palette", "device:mine.vpl");
      mocks.readFtpFile.mockResolvedValue({ data: btoa(deviceVpl("Pinned from the machine")) });

      renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

      await waitFor(() => expect(activeVicPalette().description).toBe("Pinned from the machine"));
      expect(mocks.readFtpFile).toHaveBeenCalledWith(expect.objectContaining({ path: "/Flash/data/mine.vpl" }));
    });

    it("does not ask the machine which palette IT is set to", async () => {
      localStorage.setItem("c64u_vic_palette", "device:mine.vpl");
      mocks.readFtpFile.mockResolvedValue({ data: btoa(deviceVpl("Pinned from the machine")) });

      renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

      await waitFor(() => expect(activeVicPalette().description).toBe("Pinned from the machine"));
      // The pinned choice is the user's, not the machine's; following it would overwrite theirs.
      expect(mocks.configItem).toHaveBeenCalledWith(expect.anything(), expect.anything(), false, expect.anything());
    });

    it("falls back to the built-in palette when its file has since been deleted", async () => {
      localStorage.setItem("c64u_vic_palette", "device:gone.vpl");
      mocks.readFtpFile.mockRejectedValue(new Error("FTP request failed"));

      renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

      await waitFor(() => expect(activeVicPalette().description).toBe("C64 Ultimate Default Palette"));
    });

    it("leaves a built-in palette alone, without touching FTP", async () => {
      localStorage.setItem("c64u_vic_palette", "monochrome");

      renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

      await waitFor(() => expect(activeVicPalette().id).toBe("monochrome"));
      expect(mocks.readFtpFile).not.toHaveBeenCalled();
    });
  });

  // An Ultimate II+L has no VIC and no U64 settings; asking it for the palette earned a 404 and an error.
  it("does not ask a machine without U64 settings for its palette", async () => {
    mocks.categories.current = ["Audio Output Settings"];
    mocks.configItem.mockReturnValue({});
    try {
      renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

      expect(mocks.configItem).toHaveBeenCalledWith(
        "U64 Specific Settings",
        "Palette Definition",
        false,
        expect.anything(),
      );
      expect(mocks.configItem).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), true, expect.anything());
    } finally {
      mocks.categories.current = ["U64 Specific Settings"];
    }
  });

  // Switching from a C64 Ultimate to an Ultimate II+L, the old device's list stood in and the palette was asked for.
  it("does not take the previous device's category list as the answer for a new device", async () => {
    mocks.categoriesPlaceholder.current = true;
    mocks.configItem.mockReturnValue({});
    try {
      renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

      expect(mocks.configItem).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), true, expect.anything());
    } finally {
      mocks.categoriesPlaceholder.current = false;
    }
  });

  it("does not paint another C64 with the colors that a stream of the previous one brought", async () => {
    mocks.configItem.mockReturnValue({});
    const hook = renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });
    act(() => showPaletteOfDevice(new Uint8Array(48).fill(9)));
    expect(activeVicPalette().rgb[0]).toEqual([9, 9, 9]);
    mocks.connectionEpoch.mockReturnValue(1);
    hook.rerender();
    await waitFor(() => expect(activeVicPalette().description).toBe("C64 Ultimate Default Palette"));
  });

  it("uses the firmware fallback and records why the device configuration is unavailable", async () => {
    mocks.configItem.mockReturnValue({ error: new Error("configuration request failed") });
    renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

    await waitFor(() =>
      expect(mocks.addLog).toHaveBeenCalledWith("warn", "Device palette configuration unavailable; using Default", {
        message: "configuration request failed",
      }),
    );
    expect(activeVicPalette().description).toBe("C64 Ultimate Default Palette");
    expect(mocks.readFtpFile).not.toHaveBeenCalled();
  });

  it("uses the firmware fallback and records an unreadable configured VPL", async () => {
    mocks.readFtpFile.mockRejectedValue(new Error("FTP request failed"));
    renderHook(() => useDeviceVicPalette(), { wrapper: createWrapper() });

    await waitFor(() =>
      expect(mocks.addLog).toHaveBeenCalledWith("warn", "Device palette unavailable; using Default", {
        filename: "device.vpl",
        message: "FTP request failed",
      }),
    );
    expect(activeVicPalette().description).toBe("C64 Ultimate Default Palette");
  });
});
