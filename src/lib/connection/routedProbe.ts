/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { SelectedProbeResult } from "@/lib/connection/selectedProbeResult";
import { getPlatform } from "@/lib/native/platform";

const probeWithinTimeout = (timeoutMs: number, probe: () => Promise<SelectedProbeResult>) =>
  Promise.race<SelectedProbeResult>([
    probe(),
    new Promise<SelectedProbeResult>((resolve) => {
      setTimeout(() => resolve("unreachable"), timeoutMs);
    }),
  ]);

/**
 * Runs the recovery probe of the saved C64 once the app is routed to the network that holds its address or name.
 * The routing wait has its own limit, so it does not use up the time of the probe. Loaded lazily because the routing
 * module imports the connection manager.
 */
export const probeOnRoutedNetwork = async (
  host: string,
  timeoutMs: number,
  probe: () => Promise<SelectedProbeResult>,
): Promise<SelectedProbeResult> => {
  if (getPlatform() !== "android") return probeWithinTimeout(timeoutMs, probe);
  const { withProbeRouting } = await import("@/lib/connection/c64Routing");
  return (await withProbeRouting(host, () => probeWithinTimeout(timeoutMs, probe))) ?? "unreachable";
};
