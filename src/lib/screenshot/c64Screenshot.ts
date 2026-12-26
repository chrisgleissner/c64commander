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

const takePng = async (session: AvMirrorSession): Promise<Blob> => {
  try {
    return await getC64API().takeScreenshot();
  } catch (error) {
    const status = getHttpStatusFromError(error);
    if (status === 401 || status === 403) {
      throw new ScreenshotError("The C64 asks for its network password. Enter it, then try again.", error);
    }
    if (status === null && !session.videoLive) {
      throw new ScreenshotError("The C64 did not answer. Check the connection, then try again.", error);
    }
    addLog("info", "Screenshot: taking the picture from the video stream", {
      status,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const { frame, height } = await readFrame(session);
  return frameToPngBlob(frame, height);
};

const readFrame = async (session: AvMirrorSession): Promise<{ frame: Uint8Array; height: number }> => {
  const startedHere = !session.videoLive;
  if (startedHere) {
    await session.startVideo();
    const { state, error } = session.getSnapshot().video;
    if (state === "error") throw new ScreenshotError(error ?? "The picture of the C64 could not be started.");
  }
  try {
    return await waitForFrame(session);
  } finally {
    if (startedHere) await session.stopVideo();
  }
};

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
    unsubscribe = session.subscribeFrames((frame, height) => finish(() => resolve({ frame: frame.slice(), height })));
    // The latest frame is replayed inside the subscribe call, before there was anything to unsubscribe.
    if (done) unsubscribe();
  });
