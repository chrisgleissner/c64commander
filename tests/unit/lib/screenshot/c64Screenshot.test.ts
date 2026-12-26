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
const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_END = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
const FROM_C64 = new Blob([new Uint8Array([...PNG_START, 1, 2, 3, ...PNG_END])], { type: "image/png" });
const FROM_STREAM = new Blob(["stream"], { type: "image/png" });
const NOW = new Date(2026, 10, 12, 18, 30, 0);

const fakeSession = (options: { live?: boolean; stalled?: boolean; startError?: string } = {}) => {
  const handlers = new Set<AvMirrorFrameHandler>();
  const session = {
    videoLive: options.live ?? false,
    freshFrame: options.live && !options.stalled ? { frame: new Uint8Array(52224), height: 200 } : null,
    borrowVideo: vi.fn(async () => options.startError ?? null),
    releaseVideo: vi.fn(async () => undefined),
    // The session hands every new subscriber the latest picture, which can be an old one.
    subscribeFrames: (handler: AvMirrorFrameHandler) => {
      handlers.add(handler);
      handler(new Uint8Array(52224), 200, 0);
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
  it("takes the picture on screen at the tap while Live View runs, not a later answer of the C64", async () => {
    takeScreenshot.mockResolvedValue(FROM_C64);
    const { session, raw, emit } = fakeSession({ live: true });
    const taken = takeC64Screenshot(session, NOW);
    emit();
    await expect(taken).resolves.toMatchObject({ png: FROM_STREAM });
    // The frame that was shown at the call is 200 lines high; the one that arrived after it is 272.
    expect(encode).toHaveBeenCalledWith(expect.any(Uint8Array), 200);
    expect(takeScreenshot).not.toHaveBeenCalled();
    expect(raw.borrowVideo).not.toHaveBeenCalled();
  });

  it("takes the picture that the C64 makes, without touching the stream", async () => {
    takeScreenshot.mockResolvedValue(FROM_C64);
    const { session, raw } = fakeSession();
    await expect(takeC64Screenshot(session, NOW)).resolves.toEqual({
      png: FROM_C64,
      filename: "c64-screen-20261112-183000.png",
    });
    expect(raw.borrowVideo).not.toHaveBeenCalled();
  });

  it.each([400, 404, 500, 501, 503])(
    "takes the next picture of the stream when the C64 refuses with %i",
    async (status) => {
      takeScreenshot.mockRejectedValue(refused(status));
      const { session, raw, emit, handlers } = fakeSession();
      const taking = takeC64Screenshot(session, NOW);
      await vi.advanceTimersByTimeAsync(100);
      expect(encode).not.toHaveBeenCalled();
      emit();
      await expect(taking).resolves.toMatchObject({ png: FROM_STREAM });
      expect(encode).toHaveBeenCalledWith(expect.any(Uint8Array), 272);
      expect(raw.releaseVideo).toHaveBeenCalledTimes(1);
      expect(handlers.size).toBe(0);
    },
  );

  it.each([
    ["a page of text", new Blob(["<html>not found</html>"])],
    ["nothing", new Blob([])],
    ["half a picture", new Blob([new Uint8Array([...PNG_START, 1, 2, 3])])],
  ])("does not show %s as a picture", async (_name, answer) => {
    takeScreenshot.mockResolvedValue(answer);
    const { session, emit } = fakeSession();
    const taking = takeC64Screenshot(session, NOW);
    await vi.advanceTimersByTimeAsync(100);
    emit();
    await expect(taking).resolves.toMatchObject({ png: FROM_STREAM });
  });

  it("takes the picture from Live View when the C64 does not answer the request", async () => {
    takeScreenshot.mockRejectedValue(new Error("timed out"));
    const { session, emit } = fakeSession({ live: true, stalled: true });
    const taking = takeC64Screenshot(session, NOW);
    await vi.advanceTimersByTimeAsync(100);
    emit();
    await expect(taking).resolves.toMatchObject({ png: FROM_STREAM });
  });

  it("says why the stream could not start", async () => {
    takeScreenshot.mockRejectedValue(refused(501));
    const { session } = fakeSession({ startError: "The C64 is not on Wi-Fi." });
    await expect(takeC64Screenshot(session, NOW)).rejects.toThrow("The C64 is not on Wi-Fi.");
  });

  it("gives up after a bounded wait and gives the stream back", async () => {
    takeScreenshot.mockRejectedValue(refused(404));
    const { session, raw } = fakeSession();
    const taking = takeC64Screenshot(session, NOW);
    const failed = expect(taking).rejects.toThrow("No picture arrived");
    await vi.advanceTimersByTimeAsync(FIRST_FRAME_TIMEOUT_MS + 1);
    await failed;
    expect(raw.releaseVideo).toHaveBeenCalledTimes(1);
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
    expect(raw.borrowVideo).not.toHaveBeenCalled();
  });
});
