/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { joystickSwapperClient, withJoystickPortsUnswapped } from "../../../tools/hil/joystick_swapper.mjs";

const ultimateWith = (initial: string | null) => {
  let current = initial;
  const requests: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init: { method?: string } = {}) => {
    const target = new URL(url);
    requests.push(`${init.method ?? "GET"} ${decodeURIComponent(target.pathname + target.search)}`);
    if (current === null) return new Response("{}", { status: 404 });
    if (init.method === "PUT") {
      current = target.searchParams.get("value");
      return Response.json({ errors: [] });
    }
    return Response.json({ "U64 Specific Settings": { "Joystick Swapper": { current } }, errors: [] });
  });
  return {
    swapper: joystickSwapperClient({ host: "c64u", fetchImpl: fetchImpl as unknown as typeof fetch }),
    requests,
    current: () => current,
  };
};

describe("the Joystick Swapper during the input stage", () => {
  it("is Normal while the body runs and is put back to the found value afterwards", async () => {
    const ultimate = ultimateWith("Swapped");
    const seen = await withJoystickPortsUnswapped(ultimate.swapper, async (note: string) => ({
      during: ultimate.current(),
      note,
    }));
    expect(seen).toEqual({
      during: "Normal",
      note: ", Joystick Swapper was Swapped, set to Normal for this stage",
    });
    expect(ultimate.current()).toBe("Swapped");
  });

  it("is put back when the body fails", async () => {
    const ultimate = ultimateWith("WASD Port 2");
    await expect(
      withJoystickPortsUnswapped(ultimate.swapper, async () => {
        throw new Error("held direction: 0 frames");
      }),
    ).rejects.toThrow("held direction: 0 frames");
    expect(ultimate.current()).toBe("WASD Port 2");
  });

  it("is not written when it is already Normal", async () => {
    const ultimate = ultimateWith("Normal");
    expect(await withJoystickPortsUnswapped(ultimate.swapper, async (note: string) => note)).toBe("");
    expect(ultimate.requests).toEqual(["GET /v1/configs/U64 Specific Settings/Joystick Swapper"]);
  });

  it("is left alone on a device without the item", async () => {
    expect(await withJoystickPortsUnswapped(ultimateWith(null).swapper, async (note: string) => note)).toBe("");
  });

  it("reports a value that cannot be put back without hiding the stage result", async () => {
    const warn = vi.fn();
    const swapper = {
      read: async () => "Swapped",
      write: async (value: string) => {
        if (value === "Swapped") throw new Error("fetch failed");
      },
    };
    expect(await withJoystickPortsUnswapped(swapper, async () => "moved 8 cells", warn)).toBe("moved 8 cells");
    expect(warn.mock.calls[0][0]).toMatch(/could not put Joystick Swapper back to Swapped/);
  });

  it("wraps the merge gate's input stage", () => {
    const gate = readFileSync("tools/hil/merge_gate.mjs", "utf8");
    const stage = gate.slice(gate.indexOf('defineStage("input"'), gate.indexOf('defineStage("search-latency"'));
    expect(stage).toContain("withJoystickPortsUnswapped(");
  });
});
