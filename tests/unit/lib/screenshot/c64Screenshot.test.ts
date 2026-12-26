/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const takeScreenshot = vi.hoisted(() => vi.fn());
const encode = vi.hoisted(() => vi.fn());
vi.mock("@/lib/c64api", () => ({
  getC64API: () => ({ takeScreenshot, getDeviceHost: () => "c64u" }),
  C64API: class {},
}));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn(), addErrorLog: vi.fn() }));
vi.mock("@/lib/screenshot/framePng", async (original) => ({
  ...(await original<typeof import("@/lib/screenshot/framePng")>()),
  frameToPngBlob: encode,
}));

import { FIRST_FRAME_TIMEOUT_MS, ScreenshotError, takeC64Screenshot } from "@/lib/screenshot/c64Screenshot";
import type { AvMirrorFrameHandler, AvMirrorSession } from "@/lib/streams/avMirrorSession";

const refused = (status: number) => Object.assign(new Error(`HTTP ${status}`), { c64uHttpStatus: status });
const FROM_C64 = new Blob(["c64"], { type: "image/png" });
const FROM_STREAM = new Blob(["stream"], { type: "image/png" });
const NOW = new Date(2026, 10, 12, 18, 30, 0);

const fakeSession = (options: { live?: boolean; startError?: string; replay?: boolean } = {}) => {
  const handlers = new Set<AvMirrorFrameHandler>();
  const session = {
    videoLive: options.live ?? false,
    startVideo: vi.fn(async () => {
      session.videoLive = !options.startError;
    }),
    stopVideo: vi.fn(async () => {
      session.videoLive = false;
    }),
    getSnapshot: () => ({ video: { state: options.startError ? "error" : "live", error: options.startError ?? null } }),
    subscribeFrames: (handler: AvMirrorFrameHandler) => {
      handlers.add(handler);
      if (options.replay) handler(new Uint8Array(52224), 240, 0);
      return () => handlers.delete(handler);
    },
  };
  const emit = () => handlers.forEach((handler) => handler(new Uint8Array(52224), 272, 0));
  return { session: session as unknown as AvMirrorSession, raw: session, emit, handlers };
};

beforeEach(() => {
  vi.useFakeTimers();
  takeScreenshot.mockReset();
  encode.mockReset().mockResolvedValue(FROM_STREAM);
});
afterEach(() => vi.useRealTimers());

describe("takeC64Screenshot", () => {
  it("takes the picture that the C64 makes, without touching the stream", async () => {
    takeScreenshot.mockResolvedValue(FROM_C64);
    const { session, raw } = fakeSession();
    await expect(takeC64Screenshot(session, NOW)).resolves.toEqual({
      png: FROM_C64,
      filename: "c64-screen-20261112-183000.png",
    });
    expect(raw.startVideo).not.toHaveBeenCalled();
  });

  it.each([400, 404, 500, 501, 503])("uses the running stream when the C64 refuses with %i", async (status) => {
    takeScreenshot.mockRejectedValue(refused(status));
    const { session, raw, handlers } = fakeSession({ live: true, replay: true });
    await expect(takeC64Screenshot(session, NOW)).resolves.toMatchObject({ png: FROM_STREAM });
    expect(encode).toHaveBeenCalledWith(expect.any(Uint8Array), 240);
    expect(raw.startVideo).not.toHaveBeenCalled();
    expect(raw.stopVideo).not.toHaveBeenCalled();
    expect(handlers.size).toBe(0);
  });

  it("starts the stream for one picture when Live View is off, and stops it again", async () => {
    takeScreenshot.mockRejectedValue(refused(404));
    const { session, raw, emit, handlers } = fakeSession();
    const taking = takeC64Screenshot(session, NOW);
    await vi.advanceTimersByTimeAsync(100);
    expect(raw.startVideo).toHaveBeenCalledTimes(1);
    emit();
    await expect(taking).resolves.toMatchObject({ png: FROM_STREAM });
    expect(raw.stopVideo).toHaveBeenCalledTimes(1);
    expect(handlers.size).toBe(0);
  });

  it("says why the stream could not start", async () => {
    takeScreenshot.mockRejectedValue(refused(501));
    const { session } = fakeSession({ startError: "The C64 is not on Wi-Fi." });
    await expect(takeC64Screenshot(session, NOW)).rejects.toThrow("The C64 is not on Wi-Fi.");
  });

  it("gives up after a bounded wait and stops the stream it started", async () => {
    takeScreenshot.mockRejectedValue(refused(404));
    const { session, raw } = fakeSession();
    const taking = takeC64Screenshot(session, NOW);
    const failed = expect(taking).rejects.toThrow("No picture arrived");
    await vi.advanceTimersByTimeAsync(FIRST_FRAME_TIMEOUT_MS + 1);
    await failed;
    expect(raw.stopVideo).toHaveBeenCalledTimes(1);
  });

  it.each([
    [refused(403), "network password"],
    [new Error("timed out"), "did not answer"],
  ])("does not start a stream when the C64 cannot be used at all (%s)", async (error, text) => {
    takeScreenshot.mockRejectedValue(error);
    const { session, raw } = fakeSession();
    const failure = await takeC64Screenshot(session, NOW).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(ScreenshotError);
    expect((failure as Error).message).toContain(text);
    expect(raw.startVideo).not.toHaveBeenCalled();
  });
});
