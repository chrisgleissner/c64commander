/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { canvasToPngBlob, frameToPngBlob, screenshotFilename } from "@/lib/screenshot/framePng";
import { activeVicPaletteLut } from "@/lib/streams/vicPalette";

const buildCanvas = (width: number, height: number, blob: Blob | null) => {
  const toBlob = vi.fn((callback: BlobCallback) => callback(blob));
  return { canvas: { width, height, toBlob } as unknown as HTMLCanvasElement, toBlob };
};

afterEach(() => vi.restoreAllMocks());

describe("screenshotFilename", () => {
  it("names the file from the local date and time, padded", () => {
    expect(screenshotFilename(new Date(2026, 0, 5, 3, 4, 9))).toBe("c64-screen-20260105-030409.png");
  });
});

describe("canvasToPngBlob", () => {
  it("encodes as PNG through the canvas, whose own size is the decoded frame's", async () => {
    const png = new Blob(["png"], { type: "image/png" });
    const { canvas, toBlob } = buildCanvas(384, 272, png);

    await expect(canvasToPngBlob(canvas)).resolves.toBe(png);

    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/png");
  });

  it("rejects with the frame size when the browser cannot encode it", async () => {
    const { canvas } = buildCanvas(384, 272, null);

    await expect(canvasToPngBlob(canvas)).rejects.toThrow("The 384x272 frame could not be encoded as PNG");
  });
});

describe("frameToPngBlob", () => {
  it("draws the frame at its own size in the active colors", async () => {
    const png = new Blob(["png"], { type: "image/png" });
    const { canvas } = buildCanvas(0, 0, png);
    const image = { data: new Uint8ClampedArray(384 * 240 * 4) };
    const putImageData = vi.fn();
    Object.assign(canvas, { getContext: () => ({ createImageData: () => image, putImageData }) });
    vi.spyOn(document, "createElement").mockReturnValue(canvas);
    const frame = new Uint8Array(52224).fill(0x21);

    await expect(frameToPngBlob(frame, 240)).resolves.toBe(png);

    expect([canvas.width, canvas.height]).toEqual([384, 240]);
    expect(putImageData).toHaveBeenCalledWith(image, 0, 0);
    const lut = activeVicPaletteLut();
    expect([...new Uint32Array(image.data.buffer).slice(-2)]).toEqual([lut[1], lut[2]]);
  });

  it("says so when there is nothing to draw on", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    await expect(frameToPngBlob(new Uint8Array(52224), 272)).rejects.toThrow("cannot draw");
  });
});
