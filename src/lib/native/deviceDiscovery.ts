/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { addLog } from "@/lib/logging";
import { getPlatform } from "@/lib/native/platform";

export type NativeDeviceDiscoverySource = "hostname" | "lan-scan" | "ident";

export type NativeDeviceDiscoveryCandidate = {
  address: string;
  host?: string;
  httpPort: number;
  source: NativeDeviceDiscoverySource[];
  product?: string;
  firmwareVersion?: string;
  fpgaVersion?: string;
  coreVersion?: string;
  hostname?: string;
  uniqueId?: string;
  requiresPassword?: boolean;
  /** Every address the device answered on this scan, `address` included. */
  addresses?: string[];
};

export type NativeDeviceDiscoveryOptions = {
  /**
   * Hosts to probe ahead of (and in addition to) the LAN sweep. Each entry is a
   * `host:port` pair, or a bare host when the port is the default 80; the native side
   * also sweeps the LAN on every distinct non-default port seen here (HARD27-020).
   */
  knownHosts?: string[];
  /** Names the app made up, such as `c64u`: asked only where they resolve to a private or link-local address. */
  builtInHosts?: string[];
  includeLanScan?: boolean;
  timeoutMs?: number;
  connectTimeoutMs?: number;
  maxConcurrency?: number;
  /** Names this scan in `candidateFound` events, so a scan only hears about its own devices. */
  scanId?: string;
};

export type NativeDeviceDiscoveryResult = {
  candidates: NativeDeviceDiscoveryCandidate[];
  scannedHosts: number;
  elapsedMs: number;
  unsupported?: boolean;
  /** Addresses the search probed before it ended; fewer than planned when the deadline or a cancel cut it short. */
  plannedHosts?: number;
  cancelled?: boolean;
  /** A sweep ended before every address it planned had answered or timed out, or its time ran out in the queue. */
  incomplete?: boolean;
};

/**
 * `supported` is false wherever the platform cannot answer the question; callers
 * must then treat connectivity as unknown rather than as offline.
 */
export type NativeNetworkTransport = "wifi" | "ethernet" | "cellular" | "vpn" | "none" | "unknown";

export type NativeNetworkStatus = {
  online: boolean;
  supported: boolean;
  /** The network type the phone is using; absent from platforms that cannot tell, which read as "unknown". */
  transport?: NativeNetworkTransport;
  /** A Wi-Fi or Ethernet network is up without internet access while the phone's default network is another one. */
  wifiWithoutInternet?: boolean;
  /** Which kind of network that is, so the help can say "Wi-Fi" or "wired network"; absent reads as "wifi". */
  linkWithoutInternet?: "wifi" | "ethernet";
  /** False where a device policy forbids changing Wi-Fi, so that its settings screen is a dead end. */
  wifiSettingsAllowed?: boolean;
};

/** One C64 that answered, sent while the search is still running; `discover` still returns the complete result. */
export type NativeCandidateFoundEvent = {
  scanId: string;
  candidate: NativeDeviceDiscoveryCandidate;
};

export type DeviceDiscoveryPlugin = {
  discover(options: NativeDeviceDiscoveryOptions): Promise<NativeDeviceDiscoveryResult>;
  /** Ends the search named by `scanId` wherever it is, queued or running; a search that already ended is left alone. */
  cancelDiscovery(options: { scanId: string }): Promise<void>;
  getNetworkStatus(): Promise<NativeNetworkStatus>;
  /** Opens the system Wi-Fi settings screen; web and iOS have none and do nothing. */
  openWifiSettings(): Promise<void>;
  /** Fires when the platform's answer to `getNetworkStatus` changes, so a reconnect need not wait for a poll. */
  addListener(
    eventName: "networkStatusChange",
    listener: (status: NativeNetworkStatus) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "candidateFound",
    listener: (event: NativeCandidateFoundEvent) => void,
  ): Promise<PluginListenerHandle>;
};

export const DeviceDiscovery = registerPlugin<DeviceDiscoveryPlugin>("DeviceDiscovery", {
  web: () => import("./deviceDiscovery.web").then((module) => new module.DeviceDiscoveryWeb()),
});

/** Returns true when the settings screen was started; false where the platform has none, or it failed to open. */
export const openWifiSettings = async (): Promise<boolean> => {
  if (getPlatform() !== "android") return false;
  try {
    await DeviceDiscovery.openWifiSettings();
    return true;
  } catch (error) {
    addLog("warn", "Failed to open the Wi-Fi settings screen", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return false;
  }
};
