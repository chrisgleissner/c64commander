/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settledMachineChanges, type ChaosDriver } from "../../../playwright/parity/chaosScenario";

/** A driver whose machine reports the given readings in turn, then the last one for ever. */
const driverReading = (...readings: string[][]) =>
  ({
    wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    shownSeconds: async () => 10,
    machineLeftChanged: async () => (readings.length > 1 ? readings.shift()! : readings[0]),
  }) as unknown as ChaosDriver;

const settled = async (driver: ChaosDriver) => {
  const result = settledMachineChanges(driver, "c64");
  await vi.advanceTimersByTimeAsync(120_000);
  return result;
};

describe("settledMachineChanges", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("forgives a change that is restored while it waits", async () => {
    await expect(settled(driverReading(['Vol Master "OFF"'], ['Vol Master "OFF"'], []))).resolves.toEqual([]);
  });

  it("reports a change that is never restored", async () => {
    await expect(settled(driverReading(['Vol Master "OFF"']))).resolves.toEqual(['Vol Master "OFF"']);
  });

  it("keeps keys pressed outside the player, which the driver reports only once", async () => {
    const typed = "seek keys pressed outside the SID player: minus";
    await expect(settled(driverReading([typed], []))).resolves.toEqual([typed]);
  });
});
