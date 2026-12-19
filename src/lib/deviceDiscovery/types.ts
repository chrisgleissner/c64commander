/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { NativeDeviceDiscoverySource } from "@/lib/native/deviceDiscovery";

export type DeviceDiscoveryTrigger = "startup" | "settings" | "manual" | "resume";

/** A scan the app started by itself, whose results it offers without being asked. */
export const isAutomaticDiscoveryTrigger = (trigger: string | null | undefined): boolean =>
  trigger === "startup" || trigger === "resume";

export type DeviceDiscoveryCandidate = {
  id: string;
  address: string;
  host: string | null;
  httpPort: number;
  source: NativeDeviceDiscoverySource[];
  product: string;
  firmwareVersion: string | null;
  fpgaVersion: string | null;
  coreVersion: string | null;
  hostname: string | null;
  uniqueId: string | null;
  requiresPassword: boolean;
  /** Every address the device answered on, `address` included: one Ultimate on Ethernet and Wi-Fi has two. */
  addresses?: string[];
  alreadySavedDeviceId: string | null;
  confidence: "verified";
  lastSeenAt: string;
};

export type DeviceDiscoveryPhase = "idle" | "scanning" | "complete" | "error";

export type DeviceDiscoveryState = {
  phase: DeviceDiscoveryPhase;
  trigger: DeviceDiscoveryTrigger | null;
  startedAt: string | null;
  completedAt: string | null;
  candidates: DeviceDiscoveryCandidate[];
  scannedHosts: number;
  elapsedMs: number | null;
  error: string | null;
  unsupported: boolean;
  /** A sweep that could not ask every address in its time: its empty result does not mean no C64 is there. */
  incomplete: boolean;
  /** What the running search asks: a sweep also asks every address of the network. Absent while no search runs. */
  scope?: "light" | "sweep";
  sweepRequested?: boolean;
  // HARD19-028: the user dismissed this completed discovery result ("Not now" /
  // Open Settings). Reset to false whenever a fresh scan starts, so background
  // reconnection resumes for this result set but a *new* result re-arms the
  // picker gate.
  acknowledged: boolean;
};

export type DeviceDiscoveryResult = {
  candidates: DeviceDiscoveryCandidate[];
  scannedHosts: number;
  elapsedMs: number;
  unsupported: boolean;
  incomplete?: boolean;
};

export type PersistedDiscoveredDevice = {
  deviceId: string;
  /** True when this call added the saved entry, false when it updated one that already existed. */
  created: boolean;
  deviceHost: string;
  host: string;
  httpPort: number;
};
