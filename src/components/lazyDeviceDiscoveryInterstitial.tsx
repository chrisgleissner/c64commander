/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy } from "react";

const Interstitial = lazy(async () => ({
  default: (await import("@/components/DeviceDiscoveryInterstitial")).DeviceDiscoveryInterstitial,
}));

/** The picker for found C64s, loaded after startup so that it stays out of the startup bundle. */
export const LazyDeviceDiscoveryInterstitial = () => (
  <Suspense fallback={null}>
    <Interstitial />
  </Suspense>
);
