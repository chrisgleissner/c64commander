/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { PluginListenerHandle } from "@capacitor/core";
import type {
  DeviceDiscoveryPlugin,
  NativeCandidateFoundEvent,
  NativeDeviceDiscoveryCandidate,
  NativeDeviceDiscoveryOptions,
  NativeDeviceDiscoveryResult,
  NativeNetworkStatus,
} from "@/lib/native/deviceDiscovery";

/**
 * Test seam (E2E specs only): an injected answer lets a browser drive the paths that depend on the phone's
 * network, which otherwise only a real handset can reach. Production web builds never set this global. A spec
 * that changes the global after launch dispatches MOCK_NETWORK_STATUS_EVENT to report the change.
 */
const MOCK_NETWORK_STATUS_EVENT = "c64u-mock-network-status";

const readInjectedNetworkStatus = (): NativeNetworkStatus | null => {
  const injected = (globalThis as { __c64uMockNetworkStatus?: Partial<NativeNetworkStatus> }).__c64uMockNetworkStatus;
  if (!injected) return null;
  return {
    online: injected.online !== false,
    supported: injected.supported === true,
    transport: injected.transport ?? "unknown",
  };
};

/** Test seam: C64s the injected search reports before it ends, each `afterMs` after the search starts. */
type InjectedEarlyCandidate = { afterMs: number; candidate: NativeDeviceDiscoveryCandidate };

export class DeviceDiscoveryWeb implements DeviceDiscoveryPlugin {
  private readonly foundListeners = new Set<(event: NativeCandidateFoundEvent) => void>();

  // A browser cannot read the interface table, and `navigator.onLine` reports
  // "an interface exists", not "a LAN is reachable" — too weak to route a user
  // into the simulated device on.
  async getNetworkStatus(): Promise<NativeNetworkStatus> {
    return readInjectedNetworkStatus() ?? { online: true, supported: false, transport: "unknown" };
  }

  async openWifiSettings(): Promise<void> {}

  async cancelDiscovery(): Promise<void> {}

  /*
   * `offline` is trustworthy where `online` is not: a browser that reports no network has none,
   * while one that reports a network may still have no route to the device. So the offline edge
   * is reported as known, and the way back as unknown, which callers treat as "try the device".
   */
  addListener(
    eventName: "networkStatusChange",
    listener: (status: NativeNetworkStatus) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "candidateFound",
    listener: (event: NativeCandidateFoundEvent) => void,
  ): Promise<PluginListenerHandle>;
  async addListener(
    eventName: "networkStatusChange" | "candidateFound",
    listener: ((status: NativeNetworkStatus) => void) | ((event: NativeCandidateFoundEvent) => void),
  ): Promise<PluginListenerHandle> {
    if (eventName === "candidateFound") {
      const onFound = listener as (event: NativeCandidateFoundEvent) => void;
      this.foundListeners.add(onFound);
      return { remove: async () => void this.foundListeners.delete(onFound) };
    }
    return this.listenForNetworkStatus(listener as (status: NativeNetworkStatus) => void);
  }

  private async listenForNetworkStatus(listener: (status: NativeNetworkStatus) => void): Promise<PluginListenerHandle> {
    const onOffline = () => listener({ online: false, supported: true, transport: "unknown" });
    const onOnline = () => listener({ online: true, supported: false, transport: "unknown" });
    // The current answer first, so the first event after it is recognised as a change.
    listener(
      readInjectedNetworkStatus() ??
        (navigator.onLine
          ? { online: true, supported: false, transport: "unknown" }
          : { online: false, supported: true, transport: "unknown" }),
    );
    const onMockStatus = () => {
      const injected = readInjectedNetworkStatus();
      if (injected) listener(injected);
    };
    window.addEventListener(MOCK_NETWORK_STATUS_EVENT, onMockStatus);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return {
      remove: async () => {
        window.removeEventListener(MOCK_NETWORK_STATUS_EVENT, onMockStatus);
        window.removeEventListener("offline", onOffline);
        window.removeEventListener("online", onOnline);
      },
    };
  }

  async discover(options: NativeDeviceDiscoveryOptions): Promise<NativeDeviceDiscoveryResult> {
    // Test seam (E2E specs / screenshot capture only): when a mock result is
    // injected on `window`, return it so the discovery flow + interstitial can be
    // driven in a browser. Production web builds never set this global, so the
    // real web facade stays `unsupported` (a browser cannot LAN-scan).
    const injected = (
      globalThis as {
        __c64uMockDeviceDiscovery?: Partial<NativeDeviceDiscoveryResult> & { early?: InjectedEarlyCandidate[] };
      }
    ).__c64uMockDeviceDiscovery;
    if (injected?.candidates) {
      if (injected.early?.length) await this.replayEarlyCandidates(injected.early, options.scanId, injected.elapsedMs);
      return {
        candidates: injected.candidates,
        scannedHosts: injected.scannedHosts ?? injected.candidates.length,
        elapsedMs: injected.elapsedMs ?? 0,
        unsupported: false,
      };
    }

    return {
      candidates: [],
      scannedHosts: 0,
      elapsedMs: 0,
      unsupported: true,
    };
  }

  /**
   * Resolves once the scan has ended: at the injected `elapsedMs`, or right after the last early answer when none
   * was given. Every answer arrives before that, as it does from the native scan, and timers still outstanding when
   * the replay ends are cancelled.
   */
  private async replayEarlyCandidates(early: InjectedEarlyCandidate[], scanId: string | undefined, elapsedMs?: number) {
    const lastAnswerAtMs = Math.max(...early.map(({ afterMs }) => afterMs));
    const endsAfterMs = elapsedMs ?? lastAnswerAtMs;
    if (early.some(({ afterMs }) => !(afterMs >= 0)) || endsAfterMs < lastAnswerAtMs) {
      throw new Error(
        `Injected device discovery ends after ${endsAfterMs} ms, before its last early candidate at ${lastAnswerAtMs} ms`,
      );
    }
    const timers = early.map(({ afterMs, candidate }) =>
      setTimeout(
        () => this.foundListeners.forEach((listener) => listener({ scanId: scanId ?? "", candidate })),
        afterMs,
      ),
    );
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, endsAfterMs));
    } finally {
      timers.forEach((timer) => clearTimeout(timer));
    }
  }
}
