/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AvMirrorControls, LiveDot } from "@/components/streams/AvMirrorControls";
import { loadMirrorC64Audio, loadMirrorC64Video } from "@/lib/config/appSettings";

interface SenderMismatchState {
  source: string;
  expected: string | null;
  rejectedPackets: number;
}

const mirror = vi.hoisted(() => ({
  toggleAudio: vi.fn(),
  toggleVideo: vi.fn(),
  adoptSender: vi.fn(async () => {}),
  takeOver: vi.fn(async (_stream: string) => {}),
  state: {
    links: {
      video: { link: null as string | null, heldBy: null as string | null },
      audio: { link: null as string | null, heldBy: null as string | null },
    },
    soundFormatNotice: null as string | null,
    audioLive: false,
    videoLive: false,
    videoPausedForAudio: null as string | null,
    audio: {
      state: "off",
      error: null as string | null,
      foreignSenderNotice: null as string | null,
      senderMismatch: null as SenderMismatchState | null,
    },
    video: { state: "off", error: null as string | null, senderMismatch: null as SenderMismatchState | null },
  },
}));

vi.mock("@/hooks/useAvMirror", () => ({
  useAvMirror: () => ({
    audioLive: mirror.state.audioLive,
    videoLive: mirror.state.videoLive,
    audio: mirror.state.audio,
    video: mirror.state.video,
    videoPausedForAudio: mirror.state.videoPausedForAudio,
    toggleAudio: mirror.toggleAudio,
    toggleVideo: mirror.toggleVideo,
    links: mirror.state.links,
    soundFormatNotice: mirror.state.soundFormatNotice,
    takeOver: mirror.takeOver,
    session: { adoptSender: mirror.adoptSender },
  }),
}));

describe("AvMirrorControls", () => {
  beforeEach(() => {
    mirror.toggleAudio.mockReset();
    mirror.toggleVideo.mockReset();
    mirror.adoptSender.mockReset();
    mirror.takeOver.mockReset();
    mirror.state = {
      audioLive: false,
      videoLive: false,
      videoPausedForAudio: null,
      links: { video: { link: null, heldBy: null }, audio: { link: null, heldBy: null } },
      soundFormatNotice: null,
      audio: { state: "off", error: null, foreignSenderNotice: null, senderMismatch: null },
      video: { state: "off", error: null, senderMismatch: null },
    };
  });

  it("says why the video was paused when the sound was protected, and says nothing otherwise", () => {
    const { rerender } = render(<AvMirrorControls />);
    expect(screen.queryByTestId("av-mirror-video-paused-notice")).toBeNull();

    mirror.state.videoPausedForAudio =
      "Video paused to keep the sound clean: 17% of the audio was lost on this Wi-Fi link. A 5 GHz link can carry both.";
    rerender(<AvMirrorControls />);

    expect(screen.getByTestId("av-mirror-video-paused-notice")).toHaveTextContent(
      "Video paused to keep the sound clean: 17% of the audio was lost",
    );
  });

  // HARD27-005: the stream IS arriving, from the Ultimate's other interface. The plugin knows that
  // address, so the card offers it instead of reporting that the stream stopped.
  it("offers the address the packets are actually arriving from as a one-tap recovery", () => {
    mirror.state.videoLive = true;
    mirror.state.video = {
      state: "error",
      error:
        "Video packets are arriving from 192.0.2.148 and being dropped — the app is only accepting packets from 192.0.2.9.",
      senderMismatch: { source: "192.0.2.148", expected: "192.0.2.9", rejectedPackets: 27400 },
    };
    render(<AvMirrorControls />);
    const adopt = screen.getByTestId("av-mirror-adopt-sender");
    expect(adopt).toHaveTextContent("Use 192.0.2.148");

    fireEvent.click(adopt);
    expect(mirror.adoptSender).toHaveBeenCalledWith("192.0.2.148");
  });

  it("shows the reconnecting message in the warning color while the lost video is being restarted", () => {
    mirror.state.video = { state: "error", error: "Video lost, reconnecting…", reconnecting: true } as never;
    render(<AvMirrorControls />);

    const message = screen.getByTestId("av-mirror-error");
    expect(message).toHaveTextContent("Video lost, reconnecting…");
    expect(message).toHaveClass("text-warning");
    expect(message).not.toHaveClass("text-destructive");
  });

  it("offers no recovery when no sender mismatch was diagnosed", () => {
    mirror.state.video = { state: "error", error: "The video stream stopped arriving.", senderMismatch: null };
    render(<AvMirrorControls />);
    expect(screen.queryByTestId("av-mirror-adopt-sender")).toBeNull();
  });

  // HARD27-019: the second Ultimate that would not stop is reported here rather than through the
  // app-wide password dialog, which would name a machine the user never selected.
  it("names an uninvited second Ultimate as a status hint, not as an error", () => {
    mirror.state.audioLive = true;
    mirror.state.audio = {
      state: "live",
      error: null,
      foreignSenderNotice:
        "Another Ultimate at 192.0.2.15 is also streaming into this group. Live View ignores it, but it shares your Wi-Fi.",
      senderMismatch: null,
    };
    render(<AvMirrorControls />);
    const notice = screen.getByTestId("av-mirror-foreign-sender-notice");
    expect(notice).toHaveTextContent("192.0.2.15");
    expect(notice).toHaveAttribute("role", "status");
    expect(screen.queryByTestId("av-mirror-error")).toBeNull();
  });

  it("shows idle Listen/Watch labels and toggles on click", () => {
    render(<AvMirrorControls />);
    const audio = screen.getByTestId("av-audio-toggle");
    const video = screen.getByTestId("av-video-toggle");
    expect(audio).toHaveTextContent("Listen");
    expect(video).toHaveTextContent("Watch");
    expect(audio).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(audio);
    fireEvent.click(video);
    expect(mirror.toggleAudio).toHaveBeenCalledTimes(1);
    expect(mirror.toggleVideo).toHaveBeenCalledTimes(1);
  });

  it("reflects live and connecting states", () => {
    mirror.state.audioLive = true;
    mirror.state.audio = { state: "live", error: null, foreignSenderNotice: null, senderMismatch: null };
    mirror.state.video = { state: "connecting", error: null, senderMismatch: null };
    render(<AvMirrorControls />);
    expect(screen.getByTestId("av-audio-toggle")).toHaveTextContent("Listening");
    expect(screen.getByTestId("av-audio-toggle")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("av-video-toggle")).toHaveTextContent("Connecting…");
    expect(screen.getByTestId("av-audio-toggle")).toHaveAttribute("data-state", "live");
  });

  it("labels the icon-only toggles with the current state, since they show no text", () => {
    mirror.state.audio = { state: "connecting", error: null, foreignSenderNotice: null, senderMismatch: null };
    mirror.state.videoLive = true;
    mirror.state.video = { state: "live", error: null, senderMismatch: null };
    render(<AvMirrorControls iconOnly />);

    const audio = screen.getByTestId("av-audio-toggle");
    const video = screen.getByTestId("av-video-toggle");
    expect(audio).toHaveAttribute("aria-label", "Listen: Connecting…");
    expect(audio).toHaveAttribute("title", "Connecting…");
    expect(video).toHaveAttribute("aria-label", "Watch: Watching");
  });

  it("shows the Watching label and a live dot while video streams", () => {
    mirror.state.videoLive = true;
    mirror.state.video = { state: "live", error: null, senderMismatch: null };
    render(<AvMirrorControls />);
    const video = screen.getByTestId("av-video-toggle");
    expect(video).toHaveTextContent("Watching");
    expect(video).toHaveAttribute("aria-pressed", "true");
  });

  it("surfaces a stream error", () => {
    mirror.state.audio = {
      state: "error",
      foreignSenderNotice: null,
      senderMismatch: null,
      error: "Lost the audio stream connection.",
    };
    render(<AvMirrorControls />);
    const alert = screen.getByTestId("av-mirror-error");
    expect(alert).toHaveTextContent("Lost the audio stream connection.");
    expect(alert).toHaveAttribute("role", "alert");
  });

  it("can hide either toggle", () => {
    const { rerender } = render(<AvMirrorControls showVideo={false} />);
    expect(screen.queryByTestId("av-video-toggle")).toBeNull();
    expect(screen.getByTestId("av-audio-toggle")).toBeInTheDocument();
    rerender(<AvMirrorControls showAudio={false} />);
    expect(screen.queryByTestId("av-audio-toggle")).toBeNull();
    expect(screen.getByTestId("av-video-toggle")).toBeInTheDocument();
  });

  it("records the answer each toggle gives, so Game Mode can open the way it was left", () => {
    localStorage.clear();
    render(<AvMirrorControls />);

    fireEvent.click(screen.getByTestId("av-video-toggle"));
    fireEvent.click(screen.getByTestId("av-audio-toggle"));
    expect(loadMirrorC64Video()).toBe(true);
    expect(loadMirrorC64Audio()).toBe(true);
  });

  it("remembers Watch being turned off for a television session", () => {
    localStorage.clear();
    mirror.state.videoLive = true;
    mirror.state.video = { state: "live", error: null, senderMismatch: null };
    render(<AvMirrorControls />);

    fireEvent.click(screen.getByTestId("av-video-toggle"));
    expect(loadMirrorC64Video()).toBe(false);
  });

  it.each([
    ["wifi", null, "Wi-Fi"],
    ["ethernet", "ethernet", "Ethernet"],
    ["ethernet", "wifi", "Picture: Ethernet, sound: Wi-Fi"],
  ])("names the connection in use for a picture over %s and sound over %s", (video, audio, text) => {
    mirror.state.videoLive = true;
    mirror.state.audioLive = audio !== null;
    mirror.state.links = { video: { link: video, heldBy: null }, audio: { link: audio, heldBy: null } };
    render(<AvMirrorControls />);
    expect(screen.getByTestId("av-mirror-link")).toHaveTextContent(text);
  });

  it("names no connection while nothing is live", () => {
    mirror.state.links.video.link = "wifi";
    render(<AvMirrorControls />);
    expect(screen.queryByTestId("av-mirror-link")).toBeNull();
  });

  it("takes over a stream that another receiver has only when the user says so", () => {
    mirror.state.links.video.heldBy = "192.0.2.9";
    mirror.state.video = { state: "error", error: "Another receiver has the picture.", senderMismatch: null };
    render(<AvMirrorControls />);
    expect(mirror.takeOver).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("av-mirror-take-over"));
    expect(mirror.takeOver.mock.calls).toEqual([["video"]]);
  });

  it("says when the C64 sends sound that the app cannot play", () => {
    mirror.state.soundFormatNotice = "This app cannot play the sound that the C64 sends.";
    render(<AvMirrorControls />);
    expect(screen.getByTestId("av-mirror-sound-format-notice")).toHaveTextContent("cannot play the sound");
  });

  it("LiveDot renders an aria-hidden marker", () => {
    const { container } = render(<LiveDot />);
    expect(container.firstChild).toHaveAttribute("aria-hidden");
  });
});
