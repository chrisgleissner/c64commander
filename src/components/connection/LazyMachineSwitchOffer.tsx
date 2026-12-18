/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useSyncExternalStore } from "react";
import { getMachineSwitchOffer, subscribeMachineSwitchOffer } from "@/lib/connection/machineSwitchOffer";

const Dialog = lazy(async () => ({
  default: (await import("@/components/connection/MachineSwitchOfferDialog")).MachineSwitchOfferDialog,
}));

/** Loads the question only once there is one to ask, so it costs nothing at startup. */
export const LazyMachineSwitchOffer = () => {
  const offer = useSyncExternalStore(subscribeMachineSwitchOffer, getMachineSwitchOffer, getMachineSwitchOffer);
  if (!offer) return null;
  return (
    <Suspense fallback={null}>
      <Dialog />
    </Suspense>
  );
};
