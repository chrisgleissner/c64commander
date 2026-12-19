/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, render, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { HomeDiskManager } from "@/components/disks/HomeDiskManager";
import { ScreenActivityProvider } from "@/hooks/useScreenActivity";
import { useC64ConfigItems, useC64Connection, useC64Drives } from "@/hooks/useC64Connection";
import { useDiskLibrary } from "@/hooks/useDiskLibrary";
import { getC64API } from "@/lib/c64api";
import { toast } from "@/hooks/use-toast";
import { clearArchiveDiskCacheForTests, setCachedArchiveDiskBlob } from "@/lib/archive/archiveDiskCache";
import { reportUserError } from "@/lib/uiErrors";
import { DRIVE_CHANGED_EJECT_MESSAGE, DRIVE_CHANGED_ROTATE_MESSAGE } from "@/components/disks/driveMountSupport";
import { mountDiskToDrive, getMaterializedWorkPath, hasShownArchiveDiskWriteBackAdvisory } from "@/lib/disks/diskMount";
import { listFtpDirectory, readFtpFile, writeFtpFile } from "@/lib/ftp/ftpClient";
import { noteDiskMountOutcome, resetUploadMountsForTests } from "@/lib/disks/uploadMountRegistry";

// Helpers
const createMockDisk = (overrides: any = {}) => ({
  id: "test-disk",
  name: "disk.d64",
  path: "/disk.d64",
  location: "ultimate",
  group: null,
  importedAt: new Date().toISOString(),
  ...overrides,
});

const createMockDrive = (overrides: any = {}) => ({
  bus_id: 1,
  enabled: true,
  image_file: "",
  image_path: "",
  status: "ready",
  ...overrides,
});

// Mocks
const routingEpochRef = vi.hoisted(() => ({ current: 0 }));

vi.mock("@/hooks/useC64Connection", () => ({
  useConnectionRoutingEpoch: () => routingEpochRef.current,
  getC64DrivesQueryKey: () => ["c64-drives", routingEpochRef.current],
  VISIBLE_C64_QUERY_OPTIONS: {
    intent: "user",
    refetchOnMount: "always",
  },
  useC64Connection: vi.fn(),
  useC64ConfigItems: vi.fn(),
  useC64Drives: vi.fn(),
}));
vi.mock("@/hooks/useDiskLibrary");

const drivesQueryOf = (data: unknown) => ({
  data,
  dataUpdatedAt: 1,
  refetch: vi.fn(async () => ({ data, dataUpdatedAt: 2 })),
});
vi.mock("@/lib/c64api");
vi.mock("@/hooks/use-toast");
vi.mock("@/lib/uiErrors");
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: vi.fn(),
    cancelQueries: vi.fn(),
    fetchQuery: vi.fn().mockResolvedValue(undefined),
  }),
}));
vi.mock("@/lib/disks/diskMount", () => ({
  mountDiskToDrive: vi.fn(),
  finalizeDiskWriteBack: vi.fn().mockResolvedValue({ attempted: false }),
  discardDiskWriteBack: vi.fn(),
  hasShownDiskWriteBackAdvisory: vi.fn(() => true),
  markDiskWriteBackAdvisoryShown: vi.fn(),
  getMaterializedWorkPath: vi.fn(() => null),
  getMaterializedDiskId: vi.fn(() => null),
  hasShownArchiveDiskWriteBackAdvisory: vi.fn(() => true),
  markArchiveDiskWriteBackAdvisoryShown: vi.fn(),
  saveArchiveDiskCopyToLocalFolder: vi.fn().mockResolvedValue({ saved: true, uri: "tree://saved/game.d64" }),
}));
vi.mock("@/lib/ftp/ftpClient", () => ({
  listFtpDirectory: vi.fn(),
  readFtpFile: vi.fn(),
  writeFtpFile: vi.fn(),
}));
vi.mock("@/lib/ftp/ftpConfig", () => ({
  getStoredFtpPort: () => 21,
}));
vi.mock("@/hooks/useActionTrace", () => ({
  useActionTrace: () => (fn: any) => fn,
}));
vi.mock("@/pages/playFiles/hooks/useArchiveClientSettings", () => ({
  useArchiveClientSettings: () => ({
    commoserveEnabled: false,
    archiveConfig: {
      id: "archive-commoserve",
      name: "CommoServe",
      baseUrl: "http://commoserve.files.commodore.net",
      enabled: false,
    },
  }),
}));

// Mock child components that are complex
vi.mock("@/components/itemSelection/ItemSelectionDialog", () => ({
  ItemSelectionDialog: ({ open }: any) =>
    open ? <div data-testid="item-selection-dialog">Item Selection Dialog</div> : null,
}));
vi.mock("@/components/itemSelection/AddItemsProgressOverlay", () => ({
  AddItemsProgressOverlay: ({ visible }: any) =>
    visible ? <div data-testid="progress-overlay">Progress Overlay</div> : null,
}));
vi.mock("@/components/lists/SelectableActionList", () => ({
  SelectableActionList: ({ items, headerActions, onRemoveSelected, onToggleSelectAll }: any) => (
    <div data-testid="mock-action-list">
      <div data-testid="header-actions">{headerActions}</div>
      <button onClick={onToggleSelectAll}>Select all</button>
      {onRemoveSelected && <button onClick={onRemoveSelected}>Remove selected items</button>}
      <ul>
        {items.map((item: any, i: number) => (
          <li key={item.id || i}>
            {item.variant === "header" ? (
              <span data-testid="list-header">{item.title}</span>
            ) : (
              <div data-testid={`disk-item-${item.id}`}>
                <span>{item.title}</span>
                {/* Render Menu Items to check formatting */}
                <div data-testid={`menu-${item.id}`}>
                  {item.menuItems?.map((m: any, idx: number) => (
                    <div key={idx} role="listitem">
                      <span>{m.label}</span>
                      <span>{m.value}</span>
                    </div>
                  ))}
                </div>
                {/* Render Action to click mount */}
                <button onClick={item.onAction}>{item.actionLabel}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  ),
}));

describe("HomeDiskManager UI & Interactions", () => {
  const mockApi = {
    driveOn: vi.fn(),
    driveOff: vi.fn(),
    resetDrive: vi.fn(),
    mountDisk: vi.fn(),
    unmountDrive: vi.fn(),
    getBaseUrl: () => "http://mock-host",
    getDeviceHost: () => "mock-host",
  };

  const mockRemoveDisk = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    (getC64API as any).mockReturnValue(mockApi);
    (useC64Connection as any).mockReturnValue({
      status: {
        isConnected: true,
        state: "ready",
        deviceInfo: { unique_id: "test-device" },
      },
    });
    (useDiskLibrary as any).mockReturnValue({
      disks: [],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });
    (useC64Drives as any).mockReturnValue({
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
    });
    (useC64ConfigItems as any).mockReturnValue({ data: undefined });
  });

  it("renders drive power toggle and handles error", async () => {
    const driveA = createMockDrive();
    driveA.enabled = true;
    (useC64Drives as any).mockReturnValue(drivesQueryOf({ drives: [{ a: driveA }, { b: createMockDrive() }] }));

    render(<HomeDiskManager />);

    const toggleBtn = screen.getByTestId("drive-status-toggle-a");
    expect(toggleBtn).toBeChecked();

    // Mock error
    mockApi.driveOff.mockRejectedValueOnce(new Error("Power error"));

    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(mockApi.driveOff).toHaveBeenCalledWith("a");
      expect(reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "DRIVE_POWER",
          title: "Drive power toggle failed",
        }),
      );
      // Should revert to 'Turn off' visually after error?
      // The state optimistic update happens, then catch block reverts it.
      expect(toggleBtn).not.toBeDisabled();
    });
  });

  it("resets an individual drive from its card control", async () => {
    render(<HomeDiskManager />);
    fireEvent.click(screen.getByTestId("drive-reset-a"));
    await waitFor(() => {
      expect(mockApi.resetDrive).toHaveBeenCalledWith("a");
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Drive A reset",
        }),
      );
    });
  });

  it("lists where each disk lives in its details, because compact rows hide the location icon", () => {
    (useDiskLibrary as any).mockReturnValue({
      disks: [
        createMockDisk({ id: "d-local", name: "l.d64", location: "local" }),
        createMockDisk({ id: "d-ultimate", name: "u.d64", location: "ultimate" }),
      ],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });
    render(<HomeDiskManager />);
    const locationRow = (id: string) => within(screen.getByTestId(`menu-${id}`)).getByText("Location").parentElement;
    expect(locationRow("d-local")).toHaveTextContent("LocationLocal");
    expect(locationRow("d-ultimate")).toHaveTextContent("LocationC64U");
  });

  it("clears a stale mounted override when reset refresh shows no disk", async () => {
    const disk = createMockDisk({
      id: "mounted-disk",
      name: "mounted.d64",
      path: "/mounted.d64",
    });
    const mountedDrive = createMockDrive({
      image_file: "mounted.d64",
      image_path: "/",
    });

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });
    (useC64Drives as any).mockReturnValue({
      data: { drives: [{ a: mountedDrive }, { b: createMockDrive() }] },
    });
    mockApi.resetDrive.mockImplementationOnce(async () => {
      (useC64Drives as any).mockReturnValue({
        data: {
          drives: [{ a: createMockDrive({ image_file: "", image_path: "" }) }, { b: createMockDrive() }],
        },
      });
    });

    const view = render(<HomeDiskManager />);

    expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("mounted.d64");

    fireEvent.click(screen.getByTestId("drive-reset-a"));

    await waitFor(() => {
      expect(mockApi.resetDrive).toHaveBeenCalledWith("a");
    });

    view.rerender(<HomeDiskManager />);

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("No disk mounted");
    });
  });

  it("ignores stale mount completions when a drive reset wins the race", async () => {
    const disk = createMockDisk({
      id: "race-disk",
      name: "race.d64",
      path: "/race.d64",
    });

    let releaseMount!: () => void;
    const mountGate = new Promise<void>((resolve) => {
      releaseMount = resolve;
    });

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });
    (useC64Drives as any).mockReturnValue({
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
    });
    (mountDiskToDrive as any).mockImplementationOnce(() => mountGate);
    mockApi.resetDrive.mockImplementationOnce(async () => {
      (useC64Drives as any).mockReturnValue({
        data: {
          drives: [{ a: createMockDrive({ image_file: "", image_path: "" }) }, { b: createMockDrive() }],
        },
      });
    });

    const view = render(<HomeDiskManager />);

    fireEvent.click(screen.getByRole("button", { name: "Mount" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));

    await waitFor(() => {
      // HARD18-025: mountDiskToDrive is now also handed write-back FTP
      // dependencies so writable-source disks can be materialized instead
      // of buffer-mounted.
      expect(mountDiskToDrive).toHaveBeenCalledWith(mockApi, "a", disk, undefined, {
        archiveConfigs: {},
        writeBack: {
          listRemoteStorageRoots: expect.any(Function),
          writeRemoteFile: expect.any(Function),
          readRemoteFile: expect.any(Function),
        },
        deviceHost: "mock-host",
      });
    });

    fireEvent.click(screen.getByTestId("drive-reset-a"));

    await waitFor(() => {
      expect(mockApi.resetDrive).toHaveBeenCalledWith("a");
    });

    await act(async () => {
      releaseMount();
      await Promise.resolve();
    });

    view.rerender(<HomeDiskManager />);

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("No disk mounted");
    });
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Disk mounted" }));
  });

  it("clears a mounted override when fresh drive data after the mount reports a different state", async () => {
    const disk = createMockDisk({
      id: "optimistic-disk",
      name: "optimistic.d64",
      path: "/optimistic.d64",
    });
    let drivesResult = {
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
      dataUpdatedAt: 1,
    };

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });
    (useC64Drives as any).mockImplementation(() => drivesResult);
    (mountDiskToDrive as any).mockResolvedValue(undefined);

    const view = render(<HomeDiskManager />);

    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("optimistic.d64");
    });

    drivesResult = {
      data: { drives: [{ a: createMockDrive({ image_file: "", image_path: "" }) }, { b: createMockDrive() }] },
      dataUpdatedAt: Date.now() + 1000,
    };
    view.rerender(<HomeDiskManager />);

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("No disk mounted");
    });
  });

  it("keeps a local disk's mounted override while the poll still shows the same uploaded filename (HARD9-038)", async () => {
    // Display name deliberately differs from the path basename: once the
    // override is (correctly or incorrectly) cleared, resolveMountedDiskId's
    // poll fallback can never resolve a "local"-location disk, so the label
    // falls back to the raw polled image_file string instead of disk.name.
    // Asserting on the display name - not the path basename that also
    // happens to be the polled filename - is what actually distinguishes
    // "override kept" from "override cleared, coincidentally same text".
    const disk = createMockDisk({
      id: "local-optimistic-disk",
      name: "Local Optimistic Disk",
      path: "/local-optimistic.d64",
      location: "local",
    });
    let drivesResult = {
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
      dataUpdatedAt: 1,
    };

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });
    (useC64Drives as any).mockImplementation(() => drivesResult);
    (mountDiskToDrive as any).mockResolvedValue(undefined);

    const view = render(<HomeDiskManager />);

    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("Local Optimistic Disk");
    });

    // The firmware never reports "local"-location disks by path (only
    // "ultimate" ones), but it does echo back the uploaded filename. A poll
    // landing after the mount that still shows that same filename must not
    // clear the override - only a poll showing something else (or empty)
    // should.
    drivesResult = {
      data: {
        drives: [
          { a: createMockDrive({ image_file: "local-optimistic.d64", image_path: "/" }) },
          { b: createMockDrive() },
        ],
      },
      dataUpdatedAt: Date.now() + 1000,
    };
    view.rerender(<HomeDiskManager />);

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("Local Optimistic Disk");
    });

    // A later poll that genuinely shows a different (or no) image still clears it.
    drivesResult = {
      data: { drives: [{ a: createMockDrive({ image_file: "", image_path: "" }) }, { b: createMockDrive() }] },
      dataUpdatedAt: Date.now() + 2000,
    };
    view.rerender(<HomeDiskManager />);

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("No disk mounted");
    });
  });

  it("warns that archive-disk changes are kept only for the session (HARD19-014)", async () => {
    const disk = createMockDisk({
      id: "archive-disk",
      name: "Archive Game",
      path: "/archive.d64",
      location: "local",
    });
    (hasShownArchiveDiskWriteBackAdvisory as any).mockReturnValue(false);
    // The mount materializes, but only into the short-lived archive cache.
    (mountDiskToDrive as any).mockResolvedValue({
      persistence: "materialized",
      writeBackTarget: { kind: "archive-cache", archiveRef: {} },
    });
    (useDiskLibrary as any).mockReturnValue({ disks: [disk], runtimeFiles: {}, removeDisk: mockRemoveDisk });
    (useC64Drives as any).mockReturnValue({
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
    });

    render(<HomeDiskManager />);
    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Changes are kept only for this session" }));
    });
    (hasShownArchiveDiskWriteBackAdvisory as any).mockReturnValue(true);
  });

  it("keeps a materialized local disk's override when the poll reports the internal work filename (HARD19-007)", async () => {
    const disk = createMockDisk({
      id: "materialized-disk",
      name: "Materialized Disk",
      path: "/materialized.d64",
      location: "local",
    });
    // The mount is materialized (path-mounts an internal work file).
    (getMaterializedWorkPath as any).mockReturnValue("/Usb0/c64commander-disk-work-a.d64");
    let drivesResult = {
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
      dataUpdatedAt: 1,
    };
    (useDiskLibrary as any).mockReturnValue({ disks: [disk], runtimeFiles: {}, removeDisk: mockRemoveDisk });
    (useC64Drives as any).mockImplementation(() => drivesResult);
    (mountDiskToDrive as any).mockResolvedValue(undefined);

    const view = render(<HomeDiskManager />);

    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("Materialized Disk");
    });

    // A poll lands reporting the internal work filename (never the disk name).
    // The override must be kept so the card still shows the disk's name.
    drivesResult = {
      data: {
        drives: [
          { a: createMockDrive({ image_file: "c64commander-disk-work-a.d64", image_path: "/Usb0" }) },
          { b: createMockDrive() },
        ],
      },
      dataUpdatedAt: Date.now() + 1000,
    };
    view.rerender(<HomeDiskManager />);

    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("Materialized Disk");
    });
    expect(screen.getByTestId("drive-mounted-label-a")).not.toHaveTextContent("c64commander-disk-work");

    (getMaterializedWorkPath as any).mockReturnValue(null);
  });

  it("keeps an upload-mounted disk's name and group on the card after the drive reports its temporary upload path, across a page remount", async () => {
    resetUploadMountsForTests();
    const disks = [
      createMockDisk({ id: "game-1", name: "Game disk one", path: "/game-1.d64", location: "local", group: "Game" }),
      createMockDisk({ id: "game-2", name: "Game disk two", path: "/game-2.d64", location: "local", group: "Game" }),
    ];
    let drivesResult = {
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
      dataUpdatedAt: 1,
    };
    (useDiskLibrary as any).mockReturnValue({ disks, runtimeFiles: {}, removeDisk: mockRemoveDisk });
    (useC64Drives as any).mockImplementation(() => drivesResult);
    (mountDiskToDrive as any).mockImplementation(
      async (api: { getDeviceHost: () => string }, drive: "a" | "b", disk: { id: string; name: string }) => {
        noteDiskMountOutcome(api.getDeviceHost(), drive, disk.id, "transient", disk.name, Date.now());
        return { persistence: "transient", writeBackTarget: { kind: "unavailable" } };
      },
    );

    const view = render(<HomeDiskManager />);
    fireEvent.click(screen.getAllByRole("button", { name: "Mount" })[0]);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));
    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("Game disk one");
    });

    drivesResult = {
      data: {
        drives: [
          { a: createMockDrive({ image_file: "/Temp/cache/upload/temp0082", image_path: "" }) },
          { b: createMockDrive() },
        ],
      },
      dataUpdatedAt: Date.now() + 1000,
    };
    view.rerender(<HomeDiskManager />);
    await waitFor(() => {
      expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("Game disk one");
    });
    expect(screen.getByRole("button", { name: "Drive A next disk" })).toBeInTheDocument();

    view.unmount();
    render(<HomeDiskManager />);
    expect(screen.getByTestId("drive-mounted-label-a")).toHaveTextContent("Game disk one");
    expect(screen.getByRole("button", { name: "Drive A next disk" })).toBeInTheDocument();
    resetUploadMountsForTests();
  });

  it("marks an off drive in the mount dialog and turns it on before mounting onto it", async () => {
    const disk = createMockDisk({ id: "game", name: "Game", path: "/game.d64" });
    const calls: string[] = [];
    mockApi.driveOn.mockImplementation(async () => calls.push("driveOn"));
    (mountDiskToDrive as any).mockImplementation(async () => calls.push("mount"));
    (useDiskLibrary as any).mockReturnValue({ disks: [disk], runtimeFiles: {}, removeDisk: mockRemoveDisk });
    (useC64Drives as any).mockReturnValue({
      data: { drives: [{ a: createMockDrive({ bus_id: 8 }) }, { b: createMockDrive({ bus_id: 9, enabled: false }) }] },
    });

    render(<HomeDiskManager />);
    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: /Drive A/i })).not.toHaveTextContent("off");
    const driveB = within(dialog).getByRole("button", { name: /Drive B/i });
    expect(driveB).toHaveTextContent("Drive B (#9, 1541) • off");
    fireEvent.click(driveB);

    await waitFor(() => expect(calls).toEqual(["driveOn", "mount"]));
    expect(mockApi.driveOn).toHaveBeenCalledWith("b");
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ description: "Game mounted in Drive B, which was off and is now on" }),
      ),
    );
    mockApi.driveOn.mockReset();
    (mountDiskToDrive as any).mockReset();
  });

  it("turns nothing on and mounts nothing when the device changes before the drive is turned on", async () => {
    const disk = createMockDisk({ id: "game", name: "Game", path: "/game.d64" });
    const originalHost = mockApi.getDeviceHost;
    mockApi.driveOn.mockResolvedValue(undefined);
    (useDiskLibrary as any).mockReturnValue({ disks: [disk], runtimeFiles: {}, removeDisk: mockRemoveDisk });
    (useC64Drives as any).mockReturnValue({
      data: { drives: [{ a: createMockDrive({ bus_id: 8, enabled: false }) }, { b: createMockDrive({ bus_id: 9 }) }] },
      dataUpdatedAt: 1,
    });

    render(<HomeDiskManager />);
    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    mockApi.getDeviceHost = vi.fn().mockReturnValueOnce("mock-host").mockReturnValue("other-host");
    try {
      fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(mockApi.driveOn).not.toHaveBeenCalled();
      expect(mountDiskToDrive).not.toHaveBeenCalled();
    } finally {
      mockApi.getDeviceHost = originalHost;
    }
    mockApi.driveOn.mockReset();
  });

  it("shows a drive that a mount turned on as on before the next drive poll reports it", async () => {
    const disk = createMockDisk({ id: "game", name: "Game", path: "/game.d64" });
    mockApi.driveOn.mockResolvedValue(undefined);
    (mountDiskToDrive as any).mockResolvedValue({ persistence: "device-native" });
    (useDiskLibrary as any).mockReturnValue({ disks: [disk], runtimeFiles: {}, removeDisk: mockRemoveDisk });
    (useC64Drives as any).mockReturnValue({
      data: { drives: [{ a: createMockDrive({ bus_id: 8, enabled: false }) }, { b: createMockDrive({ bus_id: 9 }) }] },
      dataUpdatedAt: 1,
    });

    render(<HomeDiskManager />);
    expect(screen.getByTestId("drive-status-toggle-a")).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));

    await waitFor(() => expect(screen.getByTestId("drive-status-toggle-a")).toBeChecked());
    mockApi.driveOn.mockReset();
    (mountDiskToDrive as any).mockReset();
  });

  it("does not carry a drive the last device's mount turned on over to the next device", async () => {
    const disk = createMockDisk({ id: "game", name: "Game", path: "/game.d64" });
    mockApi.driveOn.mockResolvedValue(undefined);
    (mountDiskToDrive as any).mockResolvedValue({ persistence: "device-native" });
    (useDiskLibrary as any).mockReturnValue({ disks: [disk], runtimeFiles: {}, removeDisk: mockRemoveDisk });
    let drivesResult: { data?: unknown; dataUpdatedAt: number } = {
      data: { drives: [{ a: createMockDrive({ bus_id: 8, enabled: false }) }, { b: createMockDrive({ bus_id: 9 }) }] },
      dataUpdatedAt: 1,
    };
    (useC64Drives as any).mockImplementation(() => drivesResult);

    const view = render(<HomeDiskManager />);
    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /Drive A/i }));
    await waitFor(() => expect(screen.getByTestId("drive-status-toggle-a")).toBeChecked());

    routingEpochRef.current = 1;
    drivesResult = { data: undefined, dataUpdatedAt: 0 };
    view.rerender(<HomeDiskManager />);

    await waitFor(() => expect(screen.getByTestId("drive-status-toggle-a")).toBeDisabled());
    expect(screen.getByTestId("drive-status-toggle-a")).not.toBeChecked();
    routingEpochRef.current = 0;
    mockApi.driveOn.mockReset();
    (mountDiskToDrive as any).mockReset();
  });

  it("clears a drive power override when fresh drive data after the toggle disagrees", async () => {
    let drivesResult = {
      data: { drives: [{ a: createMockDrive({ enabled: true }) }, { b: createMockDrive() }] },
      dataUpdatedAt: 1,
    };
    (useC64Drives as any).mockImplementation(() => drivesResult);
    mockApi.driveOff.mockResolvedValueOnce(undefined);

    const view = render(<HomeDiskManager />);

    const toggleBtn = screen.getByTestId("drive-status-toggle-a");
    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(mockApi.driveOff).toHaveBeenCalledWith("a");
      expect(toggleBtn).not.toBeChecked();
    });

    drivesResult = {
      data: { drives: [{ a: createMockDrive({ enabled: true }) }, { b: createMockDrive() }] },
      dataUpdatedAt: Date.now() + 1000,
    };
    view.rerender(<HomeDiskManager />);

    await waitFor(() => {
      expect(screen.getByTestId("drive-status-toggle-a")).toBeChecked();
    });
  });

  it("displays formated keys and dates in disk details", async () => {
    const disk = createMockDisk({
      id: "disk-1",
      name: "Game.d64",
      path: "/Game.d64",
      sizeBytes: 150000, // ~146 KB
      modifiedAt: "2023-01-01T12:00:00Z",
    });

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });

    render(<HomeDiskManager />);

    // Instead of clicking menu, we just inspect the rendered mock menu items
    const menuContainer = screen.getByTestId(`menu-${disk.id}`);

    // KB check
    expect(within(menuContainer).getByText(/146(.5)? KB/)).toBeInTheDocument();
    // Date check - flexible matching
    expect(within(menuContainer).getByText(/Jan/)).toBeInTheDocument();
    expect(within(menuContainer).getByText(/2023/)).toBeInTheDocument();
  });

  it("handles bulk delete of disks", async () => {
    const disk1 = createMockDisk({ id: "d1", name: "Disk 1" });
    const disk2 = createMockDisk({ id: "d2", name: "Disk 2" });

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk1, disk2],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });

    render(<HomeDiskManager />);

    // Select both disks
    // Assuming ActionList exposes selection checkboxes.
    // Need to find the checkboxes. They are usually labeled or in the list item.
    // The implementation uses `SelectableActionList`.

    // Find toggle select all
    const selectAll = screen.getByText("Select all");
    fireEvent.click(selectAll);

    // Click remove selected
    const removeSelected = screen.getByText("Remove selected items");
    fireEvent.click(removeSelected);

    // Should be in dialog now
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/This removes 2 disk\(s\)/)).toBeInTheDocument();

    // Confirm
    const confirmBtn = within(dialog).getByRole("button", { name: "Remove" });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockRemoveDisk).toHaveBeenCalledTimes(2);
      expect(mockRemoveDisk).toHaveBeenCalledWith("d1");
      expect(mockRemoveDisk).toHaveBeenCalledWith("d2");
    });
  });

  it("handles bulk delete with mounted disks (auto-eject)", async () => {
    const disk1 = createMockDisk({
      id: "d1",
      name: "Disk 1",
      path: "/disk1. d64",
    }); // Note spacing/chars must match normalization logic usually
    // Using strict simple path for safety
    const disk1Clean = createMockDisk({
      id: "d1",
      name: "Disk 1",
      path: "/disk1.d64",
    });

    // Drive A has this disk mounted
    const driveA = createMockDrive();
    driveA.image_file = "disk1.d64";
    driveA.image_path = "/";

    (useC64Drives as any).mockReturnValue(drivesQueryOf({ drives: [{ a: driveA }, { b: createMockDrive() }] }));

    // Need to mock resolveMountedDiskId logic by having the disk in library match the drive path
    // library disk1 path is /disk1.d64. Drive path is / + disk1.d64. Matches.
    // So disk1 is considered mounted on A.

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk1Clean],
      runtimeFiles: {},
      removeDisk: mockRemoveDisk,
    });

    render(<HomeDiskManager />);

    // Select disk
    const selectAll = screen.getByText("Select all");
    fireEvent.click(selectAll);

    // Click remove
    const removeSelected = screen.getByText("Remove selected items");
    fireEvent.click(removeSelected);

    // Confirm
    const dialog = screen.getByRole("dialog");
    const confirmBtn = within(dialog).getByRole("button", { name: "Remove" });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockApi.unmountDrive).toHaveBeenCalledWith("a");
      expect(mockRemoveDisk).toHaveBeenCalledWith("d1");
    });
  });

  it("displays folder headers in disk list", () => {
    const disk1 = createMockDisk({
      id: "d1",
      name: "File1",
      path: "/folder/File1",
    });
    const disk2 = createMockDisk({
      id: "d2",
      name: "File2",
      path: "/other/File2",
    });

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk1, disk2],
      runtimeFiles: {},
    });

    render(<HomeDiskManager />);

    expect(screen.getByText("/folder/")).toBeInTheDocument();
    expect(screen.getByText("/other/")).toBeInTheDocument();
  });

  it("gives a folder that recurs in the sorted disk list a header with its own key", () => {
    const disks = ["/a/A.d64", "/a/b/x.d64", "/a/c.d64"].map((path, index) =>
      createMockDisk({ id: `d${index + 1}`, name: path.split("/").pop(), path }),
    );
    (useDiskLibrary as any).mockReturnValue({ disks, runtimeFiles: {} });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(<HomeDiskManager />);

    expect(screen.getAllByTestId("list-header").map((header) => header.textContent)).toEqual(["/a/", "/a/b/", "/a/"]);
    const duplicateKeyWarnings = consoleError.mock.calls.filter((call) =>
      String(call[0]).includes("Encountered two children with the same key"),
    );
    consoleError.mockRestore();
    expect(duplicateKeyWarnings).toEqual([]);
  });

  it("handles mount failure with error report", async () => {
    const disk = createMockDisk({ id: "d1", name: "Disk 1" });

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
    });

    render(<HomeDiskManager />);

    (mountDiskToDrive as any).mockRejectedValueOnce(new Error("Mount failed"));

    // Click mount button via the mocked list item action
    const mountBtn = screen.getByRole("button", { name: `Mount` });
    fireEvent.click(mountBtn);

    // It sets activeDisk. Since we clicked "Mount" on the item,
    // HomeDiskManager sets activeDisk(entry).
    // This opens the dialog "Mount {disk.name}".

    // Wait for dialog
    const dialog = await screen.findByRole("dialog");
    const driveABtn = within(dialog).getByRole("button", { name: /Drive A/ });
    fireEvent.click(driveABtn);

    await waitFor(() => {
      expect(reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "DISK_MOUNT",
          title: "Mount failed",
        }),
      );
    });
  });

  it("HARD18-025: shows the write-back advisory once for a transient (unmaterialized) mount", async () => {
    const { hasShownDiskWriteBackAdvisory, markDiskWriteBackAdvisoryShown } = await import("@/lib/disks/diskMount");
    (hasShownDiskWriteBackAdvisory as any).mockReturnValue(false);
    (mountDiskToDrive as any).mockResolvedValueOnce({
      persistence: "transient",
      writeBackTarget: { kind: "unavailable" },
    });

    const disk = createMockDisk({ id: "d1", name: "Disk 1", location: "local" });
    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
    });

    render(<HomeDiskManager />);

    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/ }));

    await waitFor(() => {
      expect(markDiskWriteBackAdvisoryShown).toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Changes to this disk won't be saved back" }),
      );
    });
  });

  it("HARD18-025: does not repeat the write-back advisory once already shown", async () => {
    const { hasShownDiskWriteBackAdvisory, markDiskWriteBackAdvisoryShown } = await import("@/lib/disks/diskMount");
    (hasShownDiskWriteBackAdvisory as any).mockReturnValue(true);
    (mountDiskToDrive as any).mockResolvedValueOnce({
      persistence: "transient",
      writeBackTarget: { kind: "unavailable" },
    });

    const disk = createMockDisk({ id: "d1", name: "Disk 1", location: "local" });
    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
    });

    render(<HomeDiskManager />);

    fireEvent.click(screen.getByRole("button", { name: "Mount" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/ }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Disk mounted" }));
    });
    expect(markDiskWriteBackAdvisoryShown).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Changes to this disk won't be saved back" }),
    );
  });

  it("does not eject when the drive, read again on Eject, holds a disk another app mounted", async () => {
    const shownDrive = { ...createMockDrive(), image_file: "mine.d64", image_path: "/USB2" };
    const otherDrive = { ...createMockDrive(), image_file: "theirs.d64", image_path: "/USB2" };
    const query = drivesQueryOf({ drives: [{ a: shownDrive }, { b: createMockDrive() }] });
    query.refetch.mockResolvedValue({
      data: { drives: [{ a: otherDrive }, { b: createMockDrive() }] },
      dataUpdatedAt: 2,
    });
    (useC64Drives as any).mockReturnValue(query);

    render(<HomeDiskManager />);
    fireEvent.click(screen.getByRole("button", { name: "Drive A Eject disk" }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Drive A changed", description: DRIVE_CHANGED_EJECT_MESSAGE }),
      );
    });
    expect(mockApi.unmountDrive).not.toHaveBeenCalled();
  });

  describe("when another app changed the drive after the card was drawn", () => {
    const shownDrive = { ...createMockDrive(), image_file: "one.d64", image_path: "/USB2/" };
    const otherDrive = { ...createMockDrive(), image_file: "theirs.d64", image_path: "/USB2/" };
    const groupDisks = [
      createMockDisk({ id: "one", name: "one.d64", path: "/USB2/one.d64", group: "Game" }),
      createMockDisk({ id: "two", name: "two.d64", path: "/USB2/two.d64", group: "Game" }),
    ];
    const useDrivesReadingAgain = (fresh: unknown) => {
      const query = drivesQueryOf({ drives: [{ a: shownDrive }, { b: createMockDrive() }] });
      query.refetch.mockResolvedValue({ data: { drives: [{ a: fresh }, { b: createMockDrive() }] }, dataUpdatedAt: 2 });
      (useC64Drives as any).mockReturnValue(query);
      (useDiskLibrary as any).mockReturnValue({ disks: groupDisks, runtimeFiles: {}, removeDisk: mockRemoveDisk });
    };

    it("does not insert the group's next disk over the other app's disk", async () => {
      useDrivesReadingAgain(otherDrive);
      render(<HomeDiskManager />);

      fireEvent.click(screen.getByRole("button", { name: "Drive A next disk" }));

      await waitFor(() =>
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({ title: "Drive A changed", description: DRIVE_CHANGED_ROTATE_MESSAGE }),
        ),
      );
      expect(mountDiskToDrive).not.toHaveBeenCalled();
    });

    it("inserts the group's next disk while the drive still holds the disk shown", async () => {
      useDrivesReadingAgain(shownDrive);
      (mountDiskToDrive as any).mockResolvedValue({ persistence: "device-native" });
      render(<HomeDiskManager />);

      fireEvent.click(screen.getByRole("button", { name: "Drive A next disk" }));

      await waitFor(() =>
        expect(mountDiskToDrive).toHaveBeenCalledWith(
          expect.anything(),
          "a",
          expect.objectContaining({ id: "two" }),
          undefined,
          expect.anything(),
        ),
      );
    });

    it("removes the disk from the collection without ejecting the other app's disk", async () => {
      useDrivesReadingAgain(otherDrive);
      render(<HomeDiskManager />);

      fireEvent.click(screen.getByText("Select all"));
      fireEvent.click(screen.getByText("Remove selected items"));
      fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

      await waitFor(() => expect(mockRemoveDisk).toHaveBeenCalledWith("one"));
      expect(mockApi.unmountDrive).not.toHaveBeenCalled();
    });
  });

  it("still ejects when the drive, read again on Eject, is empty, so this phone's write-back runs", async () => {
    const { finalizeDiskWriteBack } = await import("@/lib/disks/diskMount");
    const shownDrive = { ...createMockDrive(), image_file: "mine.d64", image_path: "/USB2" };
    const query = drivesQueryOf({ drives: [{ a: shownDrive }, { b: createMockDrive() }] });
    query.refetch.mockResolvedValue({
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
      dataUpdatedAt: 2,
    });
    (useC64Drives as any).mockReturnValue(query);

    render(<HomeDiskManager />);
    fireEvent.click(screen.getByRole("button", { name: "Drive A Eject disk" }));

    await waitFor(() => expect(mockApi.unmountDrive).toHaveBeenCalledWith("a"));
    expect(finalizeDiskWriteBack).toHaveBeenCalled();
  });

  it("HARD18-025: surfaces a destructive toast when the eject write-back fails", async () => {
    const { finalizeDiskWriteBack } = await import("@/lib/disks/diskMount");
    (finalizeDiskWriteBack as any).mockResolvedValueOnce({
      attempted: true,
      success: false,
      error: new Error("FTP read-back timed out"),
    });

    const driveA = createMockDrive();
    driveA.image_file = "test.d64";
    (useC64Drives as any).mockReturnValue(drivesQueryOf({ drives: [{ a: driveA }, { b: createMockDrive() }] }));

    render(<HomeDiskManager />);

    const ejectBtn = screen.getByRole("button", { name: "Drive A Eject disk" });
    fireEvent.click(ejectBtn);

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Drive A ejected, but changes weren't saved",
          description: "FTP read-back timed out",
          variant: "destructive",
        }),
      );
    });
  });

  it("HARD19-014 (D2): offers 'Save a local copy' on eject of an archive-cache disk", async () => {
    const { finalizeDiskWriteBack, saveArchiveDiskCopyToLocalFolder } = await import("@/lib/disks/diskMount");
    const offer = { archiveRef: { sourceId: "commoserve-1" } as any, fileName: "game.d64" };
    (finalizeDiskWriteBack as any).mockResolvedValueOnce({ attempted: true, success: true, archiveCopyOffer: offer });
    (toast as any).mockReturnValueOnce({ id: "1", dismiss: vi.fn(), update: vi.fn() });
    setCachedArchiveDiskBlob(offer.archiveRef, new Blob(["disk"]));

    const driveA = createMockDrive();
    driveA.image_file = "game.d64";
    (useC64Drives as any).mockReturnValue(drivesQueryOf({ drives: [{ a: driveA }, { b: createMockDrive() }] }));

    render(<HomeDiskManager />);
    fireEvent.click(screen.getByRole("button", { name: "Drive A Eject disk" }));

    // The eject toast carries a "Save a local copy" action.
    let action: any;
    await waitFor(() => {
      const call = (toast as any).mock.calls.find(([arg]: [any]) => arg?.title === "Disk ejected" && arg?.action);
      expect(call).toBeTruthy();
      action = call[0].action;
      expect(call[0].alwaysVisible, "shown also when notifications are set to errors only").toBe(true);
    });

    // Invoking the action saves the copy and confirms with a toast.
    await action.props.onClick();
    expect(saveArchiveDiskCopyToLocalFolder).toHaveBeenCalledWith(offer);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Saved a local copy" })));
  });

  it("takes the 'Save a local copy' offer away when the cached disk expires, counted from when it was cached", async () => {
    const { finalizeDiskWriteBack } = await import("@/lib/disks/diskMount");
    const offer = {
      archiveRef: { sourceId: "commoserve-1", resultId: "r1", category: 1, entryId: 2 } as any,
      fileName: "game.d64",
    };
    (finalizeDiskWriteBack as any).mockResolvedValueOnce({ attempted: true, success: true, archiveCopyOffer: offer });
    const dismiss = vi.fn();
    (toast as any).mockReturnValueOnce({ id: "1", dismiss, update: vi.fn() });
    clearArchiveDiskCacheForTests();
    setCachedArchiveDiskBlob(offer.archiveRef, new Blob(["disk"]));
    const fourMinutesLater = Date.now() + 4 * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(fourMinutesLater);
    const scheduled = vi.spyOn(globalThis, "setTimeout");

    const driveA = createMockDrive();
    driveA.image_file = "game.d64";
    (useC64Drives as any).mockReturnValue(drivesQueryOf({ drives: [{ a: driveA }, { b: createMockDrive() }] }));

    render(<HomeDiskManager />);
    fireEvent.click(screen.getByRole("button", { name: "Drive A Eject disk" }));

    const sixMinutes = 6 * 60_000;
    await waitFor(() => expect(scheduled.mock.calls.some(([, delay]) => delay === sixMinutes)).toBe(true));
    expect(dismiss).not.toHaveBeenCalled();
    scheduled.mock.calls.find(([, delay]) => delay === sixMinutes)![0]();

    expect(dismiss).toHaveBeenCalledTimes(1);
    scheduled.mockRestore();
    vi.mocked(Date.now).mockRestore();
    clearArchiveDiskCacheForTests();
  });

  it("HARD18-025: buildDiskWriteBackDependencies wires the real FTP read/write callbacks used during eject write-back", async () => {
    const { finalizeDiskWriteBack } = await import("@/lib/disks/diskMount");
    (listFtpDirectory as any).mockResolvedValue({
      path: "/",
      entries: [{ type: "dir", name: "Temp", path: "/Temp" }],
    });
    (readFtpFile as any).mockResolvedValue({ data: btoa("disk-bytes"), sizeBytes: 10 });
    (writeFtpFile as any).mockResolvedValue({ sizeBytes: 10 });
    (finalizeDiskWriteBack as any).mockImplementationOnce(async (_drive: string, deps: any) => {
      const roots = await deps.listRemoteStorageRoots();
      const bytes = await deps.readRemoteFile("/Temp/disk.d64");
      await deps.writeRemoteFile("/Temp/disk.d64", bytes);
      return { attempted: true, success: true, roots };
    });

    const driveA = createMockDrive();
    driveA.image_file = "test.d64";
    (useC64Drives as any).mockReturnValue(drivesQueryOf({ drives: [{ a: driveA }, { b: createMockDrive() }] }));

    render(<HomeDiskManager />);

    const ejectBtn = screen.getByRole("button", { name: "Drive A Eject disk" });
    fireEvent.click(ejectBtn);

    await waitFor(() => {
      expect(listFtpDirectory).toHaveBeenCalledWith(expect.objectContaining({ path: "/" }));
    });
    expect(readFtpFile).toHaveBeenCalledWith(expect.objectContaining({ path: "/Temp/disk.d64" }));
    expect(writeFtpFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/Temp/disk.d64", data: btoa("disk-bytes") }),
    );
  });

  it("ignores stale mount failures after unmount", async () => {
    const disk = createMockDisk({ id: "stale-d1", name: "Disk 1" });

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
    });

    let rejectMount!: (error: Error) => void;
    const mountGate = new Promise<never>((_, reject) => {
      rejectMount = reject;
    });
    (mountDiskToDrive as any).mockImplementationOnce(() => mountGate);

    const view = render(<HomeDiskManager />);

    fireEvent.click(screen.getByRole("button", { name: "Mount" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));

    await waitFor(() => {
      // HARD18-025: mountDiskToDrive is now also handed write-back FTP
      // dependencies so writable-source disks can be materialized instead
      // of buffer-mounted.
      expect(mountDiskToDrive).toHaveBeenCalledWith(mockApi, "a", disk, undefined, {
        archiveConfigs: {},
        writeBack: {
          listRemoteStorageRoots: expect.any(Function),
          writeRemoteFile: expect.any(Function),
          readRemoteFile: expect.any(Function),
        },
        deviceHost: "mock-host",
      });
    });

    view.unmount();

    await act(async () => {
      rejectMount(new Error("Host unreachable"));
      await Promise.resolve();
    });

    expect(reportUserError).not.toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "DISK_MOUNT",
        title: "Mount failed",
      }),
    );
  });

  it("ignores stale mount failures after the screen becomes inactive", async () => {
    const disk = createMockDisk({ id: "inactive-d1", name: "Disk 1" });

    (useDiskLibrary as any).mockReturnValue({
      disks: [disk],
      runtimeFiles: {},
    });

    let rejectMount!: (error: Error) => void;
    const mountGate = new Promise<never>((_, reject) => {
      rejectMount = reject;
    });
    (mountDiskToDrive as any).mockImplementationOnce(() => mountGate);

    const view = render(
      <ScreenActivityProvider active={true}>
        <HomeDiskManager />
      </ScreenActivityProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Mount" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Drive A/i }));

    await waitFor(() => {
      // HARD18-025: mountDiskToDrive is now also handed write-back FTP
      // dependencies so writable-source disks can be materialized instead
      // of buffer-mounted.
      expect(mountDiskToDrive).toHaveBeenCalledWith(mockApi, "a", disk, undefined, {
        archiveConfigs: {},
        writeBack: {
          listRemoteStorageRoots: expect.any(Function),
          writeRemoteFile: expect.any(Function),
          readRemoteFile: expect.any(Function),
        },
        deviceHost: "mock-host",
      });
    });

    view.rerender(
      <ScreenActivityProvider active={false}>
        <HomeDiskManager />
      </ScreenActivityProvider>,
    );

    await act(async () => {
      rejectMount(new Error("Host unreachable"));
      await Promise.resolve();
    });

    expect(reportUserError).not.toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "DISK_MOUNT",
        title: "Mount failed",
      }),
    );
  });

  it("reads the drives again when Disks is shown after another tab, as remounting the page used to", async () => {
    const refetch = vi.fn().mockResolvedValue({});
    (useC64Drives as any).mockReturnValue({
      data: { drives: [{ a: createMockDrive() }, { b: createMockDrive() }] },
      refetch,
    });
    const inDisksSlot = (onScreen: boolean) => (
      <ScreenActivityProvider active={onScreen}>
        <HomeDiskManager />
      </ScreenActivityProvider>
    );

    const view = render(inDisksSlot(true));
    view.rerender(inDisksSlot(false));
    expect(refetch).not.toHaveBeenCalled();

    view.rerender(inDisksSlot(true));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledWith({ cancelRefetch: false });

    view.rerender(inDisksSlot(true));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("eject failure reports error", async () => {
    const driveA = createMockDrive();
    driveA.image_file = "test.d64";

    (useC64Drives as any).mockReturnValue(drivesQueryOf({ drives: [{ a: driveA }, { b: createMockDrive() }] }));

    render(<HomeDiskManager />);

    mockApi.unmountDrive.mockRejectedValueOnce(new Error("Eject failed"));

    const ejectBtn = screen.getByRole("button", { name: "Drive A Eject disk" });
    fireEvent.click(ejectBtn);

    await waitFor(() => {
      expect(reportUserError).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: "DISK_EJECT",
          title: "Eject failed",
        }),
      );
    });
  });
});
