/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it, vi } from "vitest";
import { createHvscLocalPlayFile } from "@/pages/playFiles/hvscLocalPlayFile";

const song = () => new Uint8Array([0x50, 0x53, 0x49, 0x44]);

describe("a library song as a playable file", () => {
  it("reads the library once for every caller that starts the same tune", async () => {
    const readSong = vi.fn(async () => song());
    const file = createHvscLocalPlayFile("/MUSICIANS/A/a.sid", "a.sid", readSong);

    await Promise.all([file.arrayBuffer(), file.arrayBuffer(), file.arrayBuffer()]);

    expect(readSong).toHaveBeenCalledTimes(1);
    expect(readSong).toHaveBeenCalledWith("/MUSICIANS/A/a.sid");
  });

  it("gives each caller its own buffer, so one handed to a worker leaves the others whole", async () => {
    const file = createHvscLocalPlayFile("/a.sid", "a.sid", async () => song());
    const first = await file.arrayBuffer();
    structuredClone(first, { transfer: [first] });

    expect(first.byteLength).toBe(0);
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([...song()]);
  });

  it("reads again after a failed read instead of failing every later caller", async () => {
    const readSong = vi.fn().mockRejectedValueOnce(new Error("library busy")).mockResolvedValue(song());
    const file = createHvscLocalPlayFile("/a.sid", "a.sid", readSong);

    await expect(file.arrayBuffer()).rejects.toThrow("library busy");
    expect(new Uint8Array(await file.arrayBuffer())).toHaveLength(4);
    expect(readSong).toHaveBeenCalledTimes(2);
  });
});
