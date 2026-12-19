/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { SelectedProbeResult } from "@/lib/connection/selectedProbeResult";
import { getPlatform } from "@/lib/native/platform";

/**
 * Runs [task] once the app is routed to the local network that holds [host]. Android only: nothing to route elsewhere.
 * Loaded lazily because the routing module imports the connection manager.
 */
export const onRoutedNetwork = async <T>(host: string, task: () => Promise<T>): Promise<T> => {
  if (getPlatform() !== "android") return task();
  const { withProbeRouting } = await import("@/lib/connection/c64Routing");
  // Null stands for a canceled wait, and no signal is passed that could cancel it.
  return (await withProbeRouting(host, task)) as T;
};

/**
 * Runs the recovery probe of the saved C64 once the app is routed to the network that holds its address or name.
 * The routing wait has its own limit, so it does not use up the time of the probe.
 */
export const probeOnRoutedNetwork = async (
  host: string,
  timeoutMs: number,
  probe: () => Promise<SelectedProbeResult>,
): Promise<SelectedProbeResult> => {
  const timed = () =>
    Promise.race<SelectedProbeResult>([
      probe(),
      new Promise<SelectedProbeResult>((resolve) => setTimeout(resolve, timeoutMs, "unreachable")),
    ]);
  return onRoutedNetwork(host, timed);
};
