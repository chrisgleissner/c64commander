import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { VIC_BYTES_PER_FRAME } from "@/lib/streams/vicDecode";
import { WifiPictureDecoder } from "@/lib/streams/wifiPictureDecoder";
import { colourNumbers, pictureVectors } from "./wifiStreamTestData";

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

describe("WifiPictureDecoder", () => {
  it.each(pictureVectors().map((vector) => [vector.name, vector] as const))(
    "decodes the shared vector %s exactly",
    (_name, vector) => {
      const frame = new WifiPictureDecoder().decode(vector.code);
      expect(frame).toHaveLength(VIC_BYTES_PER_FRAME);
      expect(sha256(colourNumbers(frame))).toBe(vector.sha256);
    },
  );

  it("carries nothing from one picture to the next", () => {
    const decoder = new WifiPictureDecoder();
    const vectors = pictureVectors();
    for (const vector of [...vectors, ...vectors.reverse()]) {
      expect(sha256(colourNumbers(decoder.decode(vector.code)))).toBe(vector.sha256);
    }
  });

  it("decodes any bytes to colour numbers without reading past the code", () => {
    const decoder = new WifiPictureDecoder();
    for (const length of [0, 1, 2, 3, 50, 1440]) {
      const code = Uint8Array.from({ length }, (_, index) => (index * 37 + length) & 0xff);
      expect(decoder.decode(code)).toHaveLength(VIC_BYTES_PER_FRAME);
    }
  });
});
