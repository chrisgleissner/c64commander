/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AvMirrorImmersive } from "@/components/streams/AvMirrorImmersive";

const mirror = vi.hoisted(() => ({
  video: { videoLive: true, video: { state: "live" } } as { videoLive: boolean; video: { state: string } },
}));
const screenshot = vi.hoisted(() => ({ taking: false, request: vi.fn() }));

vi.mock("@/hooks/useAvMirror", () => ({ useAvMirror: () => mirror.video, useAvMirrorCanvas: vi.fn() }));
vi.mock("@/hooks/useMirrorViewport", () => ({
  useMirrorViewport: () => ({
    viewport: { scale: 2, cx: 0.5, cy: 0.5 },
    lock: { state: "idle", subject: null, confidence: 0 },
    zoomBy: vi.fn(),
    panBy: vi.fn(),
    centerOn: vi.fn(),
    setScale: vi.fn(),
    reset: vi.fn(),
    lockOn: vi.fn(),
    releaseLock: vi.fn(),
  }),
}));
vi.mock("@/components/streams/AvMirrorMinimap", () => ({ AvMirrorMinimap: () => null }));
vi.mock("@/lib/screenshot/screenshotStore", () => ({ requestScreenshot: () => screenshot.request() }));
vi.mock("@/hooks/useScreenshotTaking", () => ({ useScreenshotTaking: () => screenshot.taking }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

describe("AvMirrorImmersive screenshot control", () => {
  beforeEach(() => {
    mirror.video = { videoLive: true, video: { state: "live" } };
    screenshot.taking = false;
    screenshot.request.mockReset().mockResolvedValue(undefined);
    localStorage.clear();
  });

  it("takes a screenshot of the C64, whatever part of the picture is shown", () => {
    render(<AvMirrorImmersive />);
    fireEvent.click(screen.getByTestId("av-immersive-screenshot"));
    expect(screenshot.request).toHaveBeenCalledTimes(1);
  });

  it("is a named control the size of the others", () => {
    render(<AvMirrorImmersive />);
    expect(screen.getByRole("button", { name: "Screenshot" }).className).toContain("h-11 w-11");
  });

  it("cannot be pressed again while a screenshot is on its way", () => {
    screenshot.taking = true;
    render(<AvMirrorImmersive />);
    expect(screen.getByTestId("av-immersive-screenshot")).toBeDisabled();
  });

  it("takes no focus, so a key that holds a direction is released where it was pressed", () => {
    render(<AvMirrorImmersive />);
    expect(fireEvent.pointerDown(screen.getByTestId("av-immersive-screenshot"))).toBe(false);
  });

  it("offers no joystick mode while only watching", () => {
    render(<AvMirrorImmersive viewOnly />);
    expect(screen.queryByTestId("av-mirror-mode-chip")).toBeNull();
    expect(screen.queryByTestId("av-immersive-mode-toggle")).toBeNull();
    expect(screen.getByTestId("av-immersive-zoom-in")).toBeInTheDocument();
  });

  it("is absent while there is no live picture", () => {
    mirror.video = { videoLive: false, video: { state: "off" } };
    render(<AvMirrorImmersive />);
    expect(screen.queryByTestId("av-immersive-screenshot")).not.toBeInTheDocument();
  });
});
