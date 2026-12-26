/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getC64API } from "@/lib/c64api";
import { getHttpStatusFromError } from "@/lib/c64api/transportErrors";
import { addLog } from "@/lib/logging";
import { avMirrorSession, type AvMirrorSession } from "@/lib/streams/avMirrorSession";
import { hasStreamTransport } from "@/lib/streams/streamReceiver";
import { frameToPngBlob, screenshotFilename } from "./framePng";

/** How long a stream that was started for the screenshot may take to bring its first picture. */
export const FIRST_FRAME_TIMEOUT_MS = 10_000;

export interface C64Screenshot {
  png: Blob;
  filename: string;
}

/** A failure whose message is written for the user. */
export class ScreenshotError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "ScreenshotError";
  }
}

/**
 * Takes a picture of the C64's screen: 384 pixels wide and 272 (PAL) or 240 (NTSC) high, as the C64 makes them and
 * not stretched to the shape of a television.
 *
 * The C64 makes the picture itself if its firmware can, which works without a stream. Otherwise the picture comes
 * from the video stream, which is started for it and stopped again when Live View is off.
 */
export const takeC64Screenshot = async (
  session: AvMirrorSession = avMirrorSession,
  now: Date = new Date(),
): Promise<C64Screenshot> => ({ png: await takePng(session), filename: screenshotFilename(now) });

const PNG_START = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_END = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

/** Whether the C64 answered with a PNG that has a beginning and an end, not with a page of text or a part of a picture. */
const isWholePng = async (blob: Blob): Promise<boolean> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const has = (part: number[], at: number) => at >= 0 && part.every((byte, i) => bytes[at + i] === byte);
  return has(PNG_START, 0) && has(PNG_END, bytes.length - PNG_END.length);
};

const NEEDS_NEWER_FIRMWARE =
  "On this device the C64 has to make the picture itself, which needs newer firmware. Update the C64.";
const NO_PICTURE_MADE = "The C64 could not make the picture. Try again.";

/** The picture that Live View shows at this moment, or null without one. */
const liveFrame = (session: AvMirrorSession): { frame: Uint8Array; height: number } | null => {
  if (!session.videoLive) return null;
  let shown: { frame: Uint8Array; height: number } | null = null;
  // The latest picture is handed over inside the subscribe call.
  session.subscribeFrames((frame, height) => {
    shown ??= { frame: frame.slice(), height };
  })();
  return shown;
};

const takePng = async (session: AvMirrorSession): Promise<Blob> => {
  // With Live View running, the picture is the one on screen at the tap, not a later answer of the C64.
  const shown = liveFrame(session);
  if (shown) return frameToPngBlob(shown.frame, shown.height);
  let screenshotIsMissing = false;
  try {
    const png = await getC64API().takeScreenshot();
    if (await isWholePng(png)) return png;
    addLog("warn", "Screenshot: the C64 did not answer with a PNG, so the picture comes from the video stream", {
      bytes: png.size,
    });
  } catch (error) {
    const status = getHttpStatusFromError(error);
    if (status === 401 || status === 403) {
      throw new ScreenshotError("The C64 asks for its network password. Enter it, then try again.", error);
    }
    if (status === null && !session.videoLive) {
      throw new ScreenshotError("The C64 did not answer. Check the connection, then try again.", error);
    }
    screenshotIsMissing = status === 404 || status === 501;
    addLog("info", "Screenshot: taking the picture from the video stream", {
      status,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  // iOS cannot receive a stream, and a start would take it from whoever has it.
  if (!hasStreamTransport()) throw new ScreenshotError(screenshotIsMissing ? NEEDS_NEWER_FIRMWARE : NO_PICTURE_MADE);
  const { frame, height } = await readFrame(session);
  return frameToPngBlob(frame, height);
};

const readFrame = async (session: AvMirrorSession): Promise<{ frame: Uint8Array; height: number }> => {
  try {
    const failure = await session.borrowVideo();
    if (failure !== null) throw new ScreenshotError(failure);
    return await waitForFrame(session);
  } finally {
    await session.releaseVideo();
  }
};

/** The next picture that arrives. The latest one can be from before the stream was lost. */
const waitForFrame = (session: AvMirrorSession): Promise<{ frame: Uint8Array; height: number }> =>
  new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | null = null;
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe?.();
      settle();
    };
    const timer = setTimeout(
      () => finish(() => reject(new ScreenshotError("No picture arrived from the C64. Try again."))),
      FIRST_FRAME_TIMEOUT_MS,
    );
    // The latest picture is handed over again inside the subscribe call.
    let isReplay = true;
    unsubscribe = session.subscribeFrames((frame, height) => {
      if (!isReplay) finish(() => resolve({ frame: frame.slice(), height }));
    });
    isReplay = false;
  });
