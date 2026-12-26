/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { openAllCards, resetCardMemory } from "../../helpers/cards";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LiveViewCard } from "@/components/streams/LiveViewCard";
import { recordStreamStartResult, resetConnectionHelpStateForTests } from "@/lib/connection/connectionHelpState";

const mirror = vi.hoisted(() => ({ state: { video: { state: "off" }, audio: { state: "off" } } }));

const isLive = (s: string) => s === "live" || s === "connecting";

vi.mock("@/hooks/useAvMirror", () => ({
  useAvMirror: () => ({
    video: mirror.state.video,
    audio: mirror.state.audio,
    anyLive: isLive(mirror.state.video.state),
    anyStoppable: mirror.state.video.state !== "off",
  }),
}));

vi.mock("@/components/streams/StreamStatsPanel", () => ({
  StreamStatsPanel: () => <div data-testid="stream-stats" />,
}));

vi.mock("@/components/streams/AvMirrorControls", () => ({
  AvMirrorControls: ({ showAudio, showVideo }: { showAudio?: boolean; showVideo?: boolean }) => (
    <div data-testid="controls" data-audio={String(showAudio)} data-video={String(showVideo)} />
  ),
}));

vi.mock("@/components/streams/AvMirrorPreview", () => ({
  AvMirrorPreview: ({ size }: { size?: string }) => <div data-testid="preview" data-size={size} />,
}));

vi.mock("@/components/streams/LiveViewFullScreen", () => ({
  LiveViewFullScreen: ({ onClose }: { onClose: () => void }) => <button data-testid="full-screen" onClick={onClose} />,
}));

vi.mock("@/components/streams/AvSyncPanel", () => ({
  AvSyncPanel: () => <div data-testid="av-sync-panel" />,
}));

describe("LiveViewCard", () => {
  beforeEach(() => {
    resetConnectionHelpStateForTests();
    resetCardMemory();
    mirror.state = { video: { state: "off" }, audio: { state: "off" } };
  });

  it("renders controls without an introductory sentence, with no preview or Stats while nothing is live", () => {
    render(<LiveViewCard />);
    openAllCards();
    expect(screen.getByTestId("live-view-card")).toBeInTheDocument();
    expect(screen.getByTestId("controls")).toBeInTheDocument();
    expect(screen.queryByTestId("preview")).toBeNull();
    expect(screen.queryByTestId("live-view-expand")).toBeNull();
    expect(screen.queryByTestId("stream-stats")).toBeNull();
  });

  it("explains a stream start the device refused for want of a network cable", () => {
    mirror.state = { video: { state: "error" }, audio: { state: "off" } };
    recordStreamStartResult(
      "video",
      Object.assign(new Error("HTTP 500"), {
        c64uHttpStatus: 500,
        c64uResponseBodyIsJson: true,
        c64uFirmwareErrors: ["No Operational Network Interface"],
      }),
    );
    render(<LiveViewCard />);
    openAllCards();

    expect(screen.getByTestId("live-view-connection-help-card")).toHaveAttribute(
      "data-situation",
      "live-view-needs-cable",
    );
  });

  it("shows no connection help card while the feeds are healthy", () => {
    render(<LiveViewCard />);
    openAllCards();
    expect(screen.queryByTestId("live-view-connection-help-card")).toBeNull();
  });

  it("mounts the Stats panel while a stream is live", () => {
    mirror.state = { video: { state: "live" }, audio: { state: "off" } };
    render(<LiveViewCard />);
    openAllCards();
    expect(screen.getByTestId("stream-stats")).toBeInTheDocument();
  });

  it("passes audio/video enablement to the controls", () => {
    render(<LiveViewCard audioEnabled videoEnabled={false} />);
    openAllCards();
    const controls = screen.getByTestId("controls");
    expect(controls).toHaveAttribute("data-audio", "true");
    expect(controls).toHaveAttribute("data-video", "false");
  });

  it("opens the picture full screen on a tap and closes it again", async () => {
    mirror.state = { video: { state: "live" }, audio: { state: "off" } };
    render(<LiveViewCard />);
    openAllCards();
    expect(screen.queryByTestId("full-screen")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show the picture full screen" }));
    fireEvent.click(await screen.findByTestId("full-screen"));
    expect(screen.queryByTestId("full-screen")).toBeNull();
    expect(screen.queryByTestId("live-view-expand")).toBeNull();
  });

  it("does not offer the preview or full screen when video is disabled even if a stream reports state", () => {
    mirror.state = { video: { state: "live" }, audio: { state: "off" } };
    render(<LiveViewCard videoEnabled={false} />);
    openAllCards();
    expect(screen.queryByTestId("preview")).toBeNull();
    expect(screen.queryByTestId("live-view-full-screen-open")).toBeNull();
  });

  it("offers Stop Live View after a feed failed, because the device may still be streaming", () => {
    mirror.state = { video: { state: "error" } };
    render(<LiveViewCard />);
    expect(screen.getByTestId("live-view-stop")).toHaveAccessibleName("Stop Live View");
  });

  it("labels the feed stop Stop, so it cannot be read as the machine Reset beside it", () => {
    mirror.state = { video: { state: "live" }, audio: { state: "off" } };
    render(<LiveViewCard />);
    expect(screen.getByTestId("live-view-stop")).toHaveTextContent(/^Stop$/);
  });
});
