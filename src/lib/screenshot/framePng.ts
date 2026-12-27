/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { VIC_FRAME_WIDTH, decodeVicFrameInto } from "@/lib/streams/vicDecode";
import { activeVicPaletteLut } from "@/lib/streams/vicPalette";

const pad = (value: number) => String(value).padStart(2, "0");

export const screenshotFilename = (now: Date) =>
  `c64-screen-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.png`;

/** Encodes the canvas at its own pixel size, which is the decoded frame's. */
export const canvasToPngBlob = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error(`The ${canvas.width}x${canvas.height} frame could not be encoded as PNG`));
    }, "image/png");
  });

/** A frame of the video stream as a PNG, one pixel for each pixel of the C64, in the colors that Live View shows. */
export const frameToPngBlob = (frame: Uint8Array, height: number): Promise<Blob> => {
  const canvas = document.createElement("canvas");
  canvas.width = VIC_FRAME_WIDTH;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return Promise.reject(new Error("This browser cannot draw the picture of the C64"));
  const image = context.createImageData(VIC_FRAME_WIDTH, height);
  decodeVicFrameInto(frame, new Uint32Array(image.data.buffer), activeVicPaletteLut());
  context.putImageData(image, 0, 0);
  return canvasToPngBlob(canvas);
};
