/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { WebPlugin } from "@capacitor/core";
import type { NativeInternetRequest, NativeInternetResponse, NetworkRoutingPlugin } from "@/lib/native/networkRouting";

/** A browser has one network and no binding, so there is nothing to route. */
export class NetworkRoutingWeb
  extends WebPlugin
  implements Pick<NetworkRoutingPlugin, "setC64Wanted" | "cancelInternetRequest">
{
  async setC64Wanted(_options: { wanted: boolean; host?: string; settleWithinMs?: number }): Promise<void> {}

  async cancelInternetRequest(_options: { requestId: string }): Promise<void> {}

  async internetRequest(_options: NativeInternetRequest): Promise<NativeInternetResponse> {
    throw new Error("Internet requests on the default network are only available in the Android app");
  }
}
