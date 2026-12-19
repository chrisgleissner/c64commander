/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { registerPlugin } from "@capacitor/core";

export type NativeInternetRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  connectTimeoutMs: number;
  readTimeoutMs: number;
  responseType: "text" | "arraybuffer";
  /** Names the request so that {@link NetworkRoutingPlugin.cancelInternetRequest} can end it. */
  requestId?: string;
};

/** `data` is the body as text, or base64 for `arraybuffer`, as Capacitor's own HTTP plugin returns it. */
export type NativeInternetResponse = {
  status: number;
  headers: Record<string, string>;
  data: string;
};

/** What the lookup of the C64's address came to when `settleWithinMs` was given. */
export type C64Settlement = {
  state: "found" | "failed" | "not-needed" | "pending";
  address?: string | null;
};

export type NetworkRoutingPlugin = {
  /**
   * Tells the platform whether a C64 is wanted and where it is. The platform binds the app only to the local
   * network that contains that address, and only while one is wanted.
   */
  setC64Wanted(options: {
    wanted: boolean;
    host?: string;
    /** The unique id the saved C64 reported, to tell it from another C64 at the same address on another network. */
    identity?: string;
    /** The HTTP port of the C64 when it is not 80; the platform asks it for its identity there. */
    httpPort?: number;
    settleWithinMs?: number;
  }): Promise<C64Settlement | void>;
  /** An internet request on the phone's default network, whatever the app is bound to. */
  internetRequest(options: NativeInternetRequest): Promise<NativeInternetResponse>;
  /** Ends the request with this id, so that a caller that gave up does not keep a platform thread busy. */
  cancelInternetRequest(options: { requestId: string }): Promise<void>;
};

export const NetworkRouting = registerPlugin<NetworkRoutingPlugin>("NetworkRouting", {
  web: () => import("./networkRouting.web").then((module) => new module.NetworkRoutingWeb()),
});
