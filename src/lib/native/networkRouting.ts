/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export type NativeInternetRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  connectTimeoutMs: number;
  readTimeoutMs: number;
  responseType: "text" | "arraybuffer";
};

/** `data` is the body as text, or base64 for `arraybuffer`, as Capacitor's own HTTP plugin returns it. */
export type NativeInternetResponse = {
  status: number;
  headers: Record<string, string>;
  data: string;
};

export type NativeRouting = {
  /** True while the app's own traffic is bound to a Wi-Fi or Ethernet network that Android does not use by default. */
  bound: boolean;
};

export type NetworkRoutingPlugin = {
  /**
   * Tells the platform whether a C64 is wanted and where it is. The platform binds the app only to the local
   * network that contains that address, and only while one is wanted.
   */
  setC64Wanted(options: { wanted: boolean; host?: string }): Promise<void>;
  getRouting(): Promise<NativeRouting>;
  /** An internet request on the phone's default network, whatever the app is bound to. */
  internetRequest(options: NativeInternetRequest): Promise<NativeInternetResponse>;
  addListener(eventName: "routingChange", listener: (routing: NativeRouting) => void): Promise<PluginListenerHandle>;
};

export const NetworkRouting = registerPlugin<NetworkRoutingPlugin>("NetworkRouting", {
  web: () => import("./networkRouting.web").then((module) => new module.NetworkRoutingWeb()),
});
