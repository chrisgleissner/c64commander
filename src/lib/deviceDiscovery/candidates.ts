/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { thisAppConnectionSurfaceCopy } from "@/lib/connection/connectionSurfaceCopy";
import type { NativeDeviceDiscoveryCandidate } from "@/lib/native/deviceDiscovery";
import { isSameMachine, machineIdentityKey, savedEntryMachineIdentity } from "@/lib/savedDevices/machineIdentity";
import { getSavedDevicesSnapshot } from "@/lib/savedDevices/store";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const DEFAULT_HTTP_PORT = 80;

export const normalizeToken = (value: string | null | undefined) => value?.trim().toLowerCase() ?? "";

// A user-set unique id can repeat across devices, so it identifies a candidate only together with the hostname.
export const candidateKey = (candidate: {
  address: string;
  hostname?: string | null;
  product?: string | null;
  uniqueId?: string | null;
}) => {
  if (machineIdentityKey(candidate)) {
    return `id:${normalizeToken(candidate.uniqueId)}@${normalizeToken(candidate.hostname)}`;
  }
  const hostname = normalizeToken(candidate.hostname);
  const product = normalizeToken(candidate.product);
  if (hostname && product) return `host-product:${hostname}:${product}`;
  return `address:${normalizeToken(candidate.address)}`;
};

export const candidateAddresses = (candidate: { address: string; addresses?: string[] }) =>
  Array.from(new Set([candidate.address, ...(candidate.addresses ?? [])].map((value) => value.trim()).filter(Boolean)));

type SavedDeviceMatchInput = Pick<NativeDeviceDiscoveryCandidate, "address" | "addresses"> & {
  host?: string | null;
  hostname?: string | null;
  uniqueId?: string | null;
};

export const findSavedDeviceId = (candidate: SavedDeviceMatchInput) => {
  const savedDevices = getSavedDevicesSnapshot();
  const identityMatch = savedDevices.devices.find((device) =>
    isSameMachine(savedEntryMachineIdentity(savedDevices, device.id), candidate),
  );
  if (identityMatch) return identityMatch.id;
  // A known, different unique id rules a saved entry out, whatever its name or address says.
  const candidateId = normalizeToken(candidate.uniqueId);
  const unexcluded = savedDevices.devices.filter((device) => {
    const savedId = normalizeToken(savedEntryMachineIdentity(savedDevices, device.id).uniqueId);
    return !candidateId || !savedId || savedId === candidateId;
  });
  const hostname = normalizeToken(candidate.hostname);
  if (hostname) {
    const match = unexcluded.find(
      (device) => normalizeToken(device.lastKnownHostname) === hostname || normalizeToken(device.host) === hostname,
    );
    if (match) return match.id;
  }
  const addresses = new Set(candidateAddresses(candidate).map(normalizeToken));
  const host = normalizeToken(candidate.host);
  const match = unexcluded.find(
    (device) => addresses.has(normalizeToken(device.host)) || Boolean(host && normalizeToken(device.host) === host),
  );
  return match?.id ?? null;
};

const isUltimateProduct = (product: string | null | undefined) => {
  const normalized = normalizeToken(product).replace(/[^a-z0-9]+/g, "");
  return normalized.includes("ultimate") || normalized === "c64u";
};

export const normalizeCandidate = (
  candidate: NativeDeviceDiscoveryCandidate,
  lastSeenAt: string,
): DeviceDiscoveryCandidate | null => {
  const requiresPassword = Boolean(candidate.requiresPassword);
  const product =
    candidate.product?.trim() ||
    (requiresPassword ? thisAppConnectionSurfaceCopy().passwordProtectedProduct : undefined);
  if (!product || !isUltimateProduct(product)) return null;
  const address = candidate.address.trim();
  if (!address) return null;
  const key = candidateKey(candidate);
  return {
    id: key,
    address,
    host: candidate.host?.trim() || null,
    httpPort: candidate.httpPort || DEFAULT_HTTP_PORT,
    source: Array.from(new Set(candidate.source.length ? candidate.source : ["lan-scan"])),
    product,
    firmwareVersion: candidate.firmwareVersion?.trim() || null,
    fpgaVersion: candidate.fpgaVersion?.trim() || null,
    coreVersion: candidate.coreVersion?.trim() || null,
    hostname: candidate.hostname?.trim() || null,
    uniqueId: candidate.uniqueId?.trim() || null,
    requiresPassword,
    addresses: candidateAddresses({ address, addresses: candidate.addresses }),
    alreadySavedDeviceId: findSavedDeviceId(candidate),
    confidence: "verified",
    lastSeenAt,
  };
};

export const rankDiscoveredCandidates = (candidates: DeviceDiscoveryCandidate[]) => {
  const savedDevices = getSavedDevicesSnapshot();
  const selected = savedDevices.devices.find((device) => device.id === savedDevices.selectedDeviceId) ?? null;
  return [...candidates].sort((left, right) => {
    const score = (candidate: DeviceDiscoveryCandidate) => {
      let value = 0;
      if (selected && candidate.alreadySavedDeviceId === selected.id) value += 1000;
      if (candidate.alreadySavedDeviceId) value += 500;
      if (candidate.uniqueId) value += 100;
      if (candidate.hostname) value += 50;
      if (candidate.source.includes("hostname")) value += 20;
      return value;
    };
    return score(right) - score(left) || left.address.localeCompare(right.address);
  });
};

export const addDiscoveredCandidate = (
  candidates: Map<string, DeviceDiscoveryCandidate>,
  candidate: DeviceDiscoveryCandidate,
) => {
  const existing = candidates.get(candidate.id);
  if (!existing) {
    candidates.set(candidate.id, candidate);
    return;
  }
  candidates.set(candidate.id, {
    ...existing,
    source: Array.from(new Set([...existing.source, ...candidate.source])),
    addresses: Array.from(new Set([...candidateAddresses(existing), ...candidateAddresses(candidate)])),
  });
};

/**
 * A C64 shown from its first answer, by address alone, is keyed differently from the same C64 once a later answer
 * names it. The final result keeps the key it was shown with, so the card the user is typing a password into stays
 * the same card.
 */
const keepShownIdentities = (shown: DeviceDiscoveryCandidate[], final: DeviceDiscoveryCandidate[]) => {
  const finalIds = new Set(final.map((candidate) => candidate.id));
  const adopted = new Set<string>();
  return final.map((candidate) => {
    if (shown.some((other) => other.id === candidate.id)) return candidate;
    const own = new Set(candidateAddresses(candidate).map(normalizeToken));
    const earlier = shown.find(
      (other) =>
        !finalIds.has(other.id) &&
        !adopted.has(other.id) &&
        candidateAddresses(other).some((address) => own.has(normalizeToken(address))),
    );
    if (!earlier) return candidate;
    adopted.add(earlier.id);
    return { ...candidate, id: earlier.id };
  });
};

export const conflictingIdentity = (left: DeviceDiscoveryCandidate, right: DeviceDiscoveryCandidate) =>
  conflictingToken(left.uniqueId, right.uniqueId) || conflictingToken(left.hostname, right.hostname);

const conflictingToken = (left: string | null | undefined, right: string | null | undefined) => {
  const first = normalizeToken(left);
  const second = normalizeToken(right);
  return first !== "" && second !== "" && first !== second;
};

/**
 * A card a person is working in keeps its identity whatever the search reports. When the result no longer has that
 * id, the entry for the same machine takes it over, so the card is not duplicated; a machine with another unique id
 * or hostname is never taken for it, even when an address is shared. Without such an entry the card stays as it was.
 */
export const keepPinnedCards = (
  shown: readonly DeviceDiscoveryCandidate[],
  next: DeviceDiscoveryCandidate[],
  pinned: ReadonlySet<string>,
): DeviceDiscoveryCandidate[] => {
  let result = next;
  for (const id of pinned) {
    const card = shown.find((candidate) => candidate.id === id);
    if (!card || result.some((candidate) => candidate.id === id)) continue;
    const own = new Set(candidateAddresses(card).map(normalizeToken));
    const sameMachine = result.find(
      (candidate) =>
        !conflictingIdentity(candidate, card) &&
        candidateAddresses(candidate).some((address) => own.has(normalizeToken(address))),
    );
    result = sameMachine
      ? result.map((candidate) => (candidate === sameMachine ? { ...candidate, id } : candidate))
      : [...result, card];
  }
  return result;
};

/**
 * The final result lists the C64s that were already on screen in the order they appeared, then any others by
 * rank. A row under the user's focus therefore never moves when the search ends.
 */
export const keepShownOrder = (
  shown: DeviceDiscoveryCandidate[],
  finalCandidates: DeviceDiscoveryCandidate[],
  pinned: ReadonlySet<string> = new Set(),
) => {
  const final = keepPinnedCards(shown, keepShownIdentities(shown, finalCandidates), pinned);
  const position = new Map(shown.map((candidate, index) => [candidate.id, index]));
  return [...final].sort(
    (left, right) => (position.get(left.id) ?? shown.length) - (position.get(right.id) ?? shown.length),
  );
};

export const unionOfCandidates = (...lists: DeviceDiscoveryCandidate[][]): DeviceDiscoveryCandidate[] => {
  const merged = new Map<string, DeviceDiscoveryCandidate>();
  for (const candidate of lists.flat()) addDiscoveredCandidate(merged, candidate);
  return Array.from(merged.values());
};
