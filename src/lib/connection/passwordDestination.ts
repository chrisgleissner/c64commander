/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { getDeviceDiscoveryState } from "@/lib/deviceDiscovery/discoveryManager";
import {
  isSameMachine,
  machineIdentityKey,
  savedEntryMachineIdentity,
  type MachineIdentity,
} from "@/lib/savedDevices/machineIdentity";
import { splitSavedDeviceHostAndHttpPort } from "@/lib/savedDevices/host";
import { getSavedDevicesSnapshot, type SavedDevice } from "@/lib/savedDevices/store";
import { buildDeviceHostWithHttpPort } from "@/lib/c64api/hostConfig";
import { getPasswordForDevice } from "@/lib/secureStorage";

export const addressOf = (host: string, httpPort: number) => `${host.toLowerCase()}:${httpPort}`;

export const bareName = (value: string) =>
  splitSavedDeviceHostAndHttpPort(value)
    .host.toLowerCase()
    .replace(/\.local$/, "");

export const isOtherKnownMachine = (first: MachineIdentity, second: MachineIdentity): boolean =>
  Boolean(machineIdentityKey(first) && machineIdentityKey(second) && !isSameMachine(first, second));

/**
 * The one rule for whether the saved password of an entry may be sent to an address. The address must be tied to the
 * entry: it is the entry's own address and port, the hostname the entry's machine reported, or an address a search
 * showed that machine at. Evidence of another machine at that address, from another saved entry or from a search,
 * rules the address out whatever ties it to the entry.
 */
export const mayPasswordGoTo = (entry: SavedDevice, host: string): boolean => {
  const wanted = splitSavedDeviceHostAndHttpPort(host);
  const wantedAddress = addressOf(wanted.host, wanted.httpPort);
  const name = bareName(host);
  const snapshot = getSavedDevicesSnapshot();
  const identity = savedEntryMachineIdentity(snapshot, entry.id);
  const isAtAddress = (device: SavedDevice) => addressOf(device.host, device.httpPort) === wantedAddress;
  const hasName = (device: SavedDevice) =>
    device.httpPort === wanted.httpPort &&
    Boolean(device.lastKnownHostname) &&
    bareName(device.lastKnownHostname ?? "") === name;
  const foundAtAddress = getDeviceDiscoveryState().candidates.filter(
    (candidate) =>
      candidate.httpPort === wanted.httpPort &&
      [candidate.address, candidate.host, ...(candidate.addresses ?? [])].some(
        (address) => address && bareName(address) === name,
      ),
  );
  const savedElsewhere = snapshot.devices.filter(
    (device) => device.id !== entry.id && (isAtAddress(device) || hasName(device)),
  );
  if (savedElsewhere.some((other) => isOtherKnownMachine(identity, savedEntryMachineIdentity(snapshot, other.id)))) {
    return false;
  }
  if (foundAtAddress.some((candidate) => isOtherKnownMachine(identity, candidate))) return false;
  if (isAtAddress(entry)) return true;
  if (wanted.httpPort !== entry.httpPort) return false;
  if (identity.hostname && bareName(identity.hostname) === name) return true;
  return foundAtAddress.some((candidate) => isSameMachine(candidate, identity));
};

/**
 * The saved password of the entry a found C64 belongs to, when that entry's password may go to the address the C64
 * was found at. The entry, its address and the password are read as one unit: the tie is checked before the read and
 * again once the password is in hand, and a change of the entry in between gives no password.
 */
export const readSavedPasswordFor = async (found: {
  alreadySavedDeviceId: string | null;
  address: string;
  httpPort: number;
}): Promise<string | undefined> => {
  const entry = getSavedDevicesSnapshot().devices.find((device) => device.id === found.alreadySavedDeviceId);
  if (!entry?.hasPassword) return undefined;
  const destination = buildDeviceHostWithHttpPort(found.address, found.httpPort);
  if (!mayPasswordGoTo(entry, destination)) return undefined;
  const password = await getPasswordForDevice(entry.id);
  const current = getSavedDevicesSnapshot().devices.find((device) => device.id === entry.id);
  return password && current && mayPasswordGoTo(current, destination) ? password : undefined;
};
