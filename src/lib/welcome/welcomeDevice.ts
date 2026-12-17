/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { DeviceInfo } from "@/lib/c64api";
import { deriveDeviceCapabilities } from "@/lib/deviceCapabilities/capabilityModel";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";
import { formatDiscoveredDeviceTitle } from "@/lib/deviceDiscovery/display";
import { deviceInfoMachineIdentity, isSameMachine } from "@/lib/savedDevices/machineIdentity";

/** One C64 the welcome offers to use: either a search result, or the one the app has already reached. */
export type WelcomeFoundDevice = {
  id: string;
  title: string;
  requiresPassword: boolean;
  /** Null for a device the app is already connected to, which needs nothing more than a tap on Next. */
  candidate: DeviceDiscoveryCandidate | null;
};

/** The name shown for a device: its product and, when it has one, the name it gives itself. */
export const deviceNameOf = (info: Pick<DeviceInfo, "product" | "hostname"> | null | undefined): string => {
  const name = [info?.product, info?.hostname].filter(Boolean).join(" · ");
  return name || "your C64";
};

export const foundDevicesFor = (
  candidates: readonly DeviceDiscoveryCandidate[],
  connectedInfo: DeviceInfo | null,
): WelcomeFoundDevice[] => {
  if (candidates.length > 0) {
    return candidates.map((candidate) => ({
      id: candidate.id,
      title: formatDiscoveredDeviceTitle(candidate),
      requiresPassword: candidate.requiresPassword,
      candidate,
    }));
  }
  if (connectedInfo === null) return [];
  return [{ id: "connected", title: deviceNameOf(connectedInfo), requiresPassword: false, candidate: null }];
};

const normalizeName = (value: string | null | undefined) => value?.trim().toLowerCase() ?? "";

const isConnectedDevice = (candidate: DeviceDiscoveryCandidate, info: DeviceInfo, connectedHost: string) => {
  const host = normalizeName(connectedHost);
  const addresses = [candidate.address, candidate.host, candidate.hostname, ...(candidate.addresses ?? [])];
  return (
    isSameMachine(deviceInfoMachineIdentity(info), {
      uniqueId: candidate.uniqueId,
      hostname: candidate.hostname,
    }) ||
    (host !== "" && addresses.some((address) => normalizeName(address) === host))
  );
};

/** The C64 the app is connected to is not "another" one, at whichever of its addresses it answered. */
export const withoutConnectedDevice = (
  devices: readonly WelcomeFoundDevice[],
  info: DeviceInfo | null,
  connectedHost: string,
): WelcomeFoundDevice[] =>
  devices.filter(
    (device) => device.candidate === null || info === null || !isConnectedDevice(device.candidate, info, connectedHost),
  );

/** A unique name match can replace a name that failed to resolve. */
export const findWelcomeDeviceForHost = (
  devices: readonly WelcomeFoundDevice[],
  host: string,
): DeviceDiscoveryCandidate | null => {
  const wanted = host.trim().toLowerCase();
  if (!wanted) return null;
  const matches = devices.filter((device) => device.candidate?.hostname?.trim().toLowerCase() === wanted);
  const match = matches.length === 1 ? matches[0].candidate : null;
  return match && !match.requiresPassword ? match : null;
};

/** Live View needs the device to stream, which no cartridge does. */
export const supportsLiveView = (info: DeviceInfo | null): boolean =>
  deriveDeviceCapabilities({
    product: info?.product,
    firmwareVersion: info?.firmware_version,
    coreVersion: info?.core_version,
  }).supportsStreaming;
