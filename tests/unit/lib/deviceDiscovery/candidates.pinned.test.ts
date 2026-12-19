/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { keepPinnedCards, keepShownOrder } from "@/lib/deviceDiscovery/candidates";
import { resetCandidateInteractionForTests, setCandidateInteraction } from "@/lib/deviceDiscovery/candidateInteraction";
import type { DeviceDiscoveryCandidate } from "@/lib/deviceDiscovery/types";

const candidate = (id: string, address: string, extra: Partial<DeviceDiscoveryCandidate> = {}) =>
  ({
    id,
    address,
    host: null,
    httpPort: 80,
    source: ["lan-scan"],
    product: "C64 Ultimate",
    firmwareVersion: null,
    fpgaVersion: null,
    coreVersion: null,
    hostname: null,
    uniqueId: null,
    requiresPassword: true,
    addresses: [address],
    alreadySavedDeviceId: null,
    confidence: "verified",
    lastSeenAt: "2026-09-26T00:00:00.000Z",
    ...extra,
  }) as DeviceDiscoveryCandidate;

const protectedByAddress = candidate("address:192.0.2.10", "192.0.2.10");
const namedAnswer = candidate("id:u1@ultimate", "192.0.2.10", {
  hostname: "ultimate",
  uniqueId: "U1",
  requiresPassword: false,
});

describe("a card a person is working in", () => {
  it("keeps its id when the finished search lists the same C64 under another id", () => {
    const finished = keepShownOrder([protectedByAddress, namedAnswer], [namedAnswer], new Set([protectedByAddress.id]));

    expect(finished.map((entry) => entry.id)).toEqual([protectedByAddress.id]);
    expect(finished[0].hostname).toBe("ultimate");
  });

  it("is replaced by the other card of the same C64 when nothing is pinned", () => {
    const finished = keepShownOrder([protectedByAddress, namedAnswer], [namedAnswer], new Set());

    expect(finished.map((entry) => entry.id)).toEqual([namedAnswer.id]);
  });

  it("stays as it was when the result no longer lists that C64", () => {
    const other = candidate("id:u2@attic", "192.0.2.99", { hostname: "attic", uniqueId: "U2" });

    expect(
      keepPinnedCards([protectedByAddress], [other], new Set([protectedByAddress.id])).map((entry) => entry.id),
    ).toEqual([other.id, protectedByAddress.id]);
  });

  it("is not given to another C64 that shares one address", () => {
    const reassigned = candidate("id:u2@attic", "192.0.2.10", { hostname: "attic", uniqueId: "U2" });
    const named = candidate("id:u1@ultimate", "192.0.2.11", { hostname: "ultimate", uniqueId: "U1" });
    const pinned = candidate("address:192.0.2.10", "192.0.2.10", { hostname: "ultimate", uniqueId: "U1" });

    const kept = keepPinnedCards([pinned], [reassigned, named], new Set([pinned.id]));

    expect(kept.map((entry) => entry.id)).toEqual([reassigned.id, named.id, pinned.id]);
    expect(kept.find((entry) => entry.id === reassigned.id)?.uniqueId).toBe("U2");
  });
});

describe("the interaction state", () => {
  afterEach(() => resetCandidateInteractionForTests());

  it("pins the cards of every surface that reports one and forgets them when the surface stops", async () => {
    const { pinnedCandidateIds, isCandidateInteractionActive } =
      await import("@/lib/deviceDiscovery/candidateInteraction");
    setCandidateInteraction("picker", true, ["a"]);
    setCandidateInteraction("welcome-card-b", true, ["b"]);

    expect([...pinnedCandidateIds()].sort()).toEqual(["a", "b"]);
    setCandidateInteraction("picker", false);
    expect([...pinnedCandidateIds()]).toEqual(["b"]);
    expect(isCandidateInteractionActive()).toBe(true);
    setCandidateInteraction("welcome-card-b", false);
    expect(isCandidateInteractionActive()).toBe(false);
  });

  it("tells a listener only when something changed", async () => {
    const { subscribeCandidateInteraction } = await import("@/lib/deviceDiscovery/candidateInteraction");
    const listener = vi.fn();
    const unsubscribe = subscribeCandidateInteraction(listener);

    setCandidateInteraction("picker", true, ["a"]);
    setCandidateInteraction("picker", true, ["a"]);
    setCandidateInteraction("picker", false);
    setCandidateInteraction("picker", false);

    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});
