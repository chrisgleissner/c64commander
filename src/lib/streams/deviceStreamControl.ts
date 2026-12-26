/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * Starts and stops the streams of the C64 for Live View, over Ethernet or over Wi-Fi.
 *
 * The C64 reports its Ethernet link only in its answer to a start: without a link or an address it refuses the start.
 * So "Automatic" asks for Ethernet first and turns to Wi-Fi when the C64 has no Ethernet, or cannot find this app
 * from its Ethernet port. The choice is made when a stream starts and when a lost stream is restarted. A stream that
 * runs is left alone, so a cable that comes and goes does not make Live View change links back and forth.
 */

import { getC64API } from "@/lib/c64api";
import { loadStreamLinkMode, loadWifiStreamOptions } from "@/lib/config/streamLinkSettings";
import { getHttpStatusFromError } from "@/lib/c64api/transportErrors";
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { addLog } from "@/lib/logging";
import { stopStreamAtHost } from "./foreignSenderStop";
import { recordDeviceStreamStarted, recordDeviceStreamStopped } from "./leftoverDeviceStreams";
import type { StreamLink } from "./streamLink";
import {
  StreamInUseError,
  WifiStreamError,
  firstAnswer,
  isNoEthernetError,
  wifiStreamRefusal,
} from "./streamLinkErrors";
import type { StreamName, StreamReceiver } from "./streamReceiver";
import { isHostResolveError, makeUnicastPathReady, startStreamResolvingHost } from "./unicastStart";
import { wifiStreamDestination } from "./wifiStreamDestination";

const logDetails = (error: unknown) => ({
  service: "streams",
  error: error instanceof Error ? error.message : String(error),
  stack: error instanceof Error ? error.stack : undefined,
});

/** The address of a receiver without its port, as the stream list names it. */
const addressOf = (destination: string): string => destination.replace(/:\d+$/, "");

/** Which way a stream comes. `heldBy` names the receiver that has the stream, while the user is asked about it. */
export interface DeviceStreamLinkState {
  link: StreamLink | null;
  heldBy: string | null;
}

export const IDLE_STREAM_LINK: DeviceStreamLinkState = { link: null, heldBy: null };

export class DeviceStreamControl {
  private readonly receivers = new Map<StreamName, StreamReceiver>();
  private readonly states = new Map<StreamName, DeviceStreamLinkState>();
  private readonly takeOver = new Set<StreamName>();
  /** Streams whose last start the C64 refused, or was never asked for: a stop would end the stream of another receiver. */
  private readonly notStarted = new Set<StreamName>();

  constructor(
    /** The address this app expects the streams of the selected device from. */
    private readonly expectedSender: () => string,
    private readonly onLinkChange: (stream: StreamName, state: DeviceStreamLinkState) => void = () => {},
  ) {}

  /** Names the receiver of the next start, which has to know the link before the first packet. */
  attach(stream: StreamName, receiver: StreamReceiver): StreamReceiver {
    this.receivers.set(stream, receiver);
    return receiver;
  }

  /** Lets the next start take the Wi-Fi stream from another receiver, because the user said so. */
  allowTakeOver(stream: StreamName): void {
    this.takeOver.add(stream);
  }

  linkOf(stream: StreamName): StreamLink | null {
    return this.states.get(stream)?.link ?? null;
  }

  async start(stream: StreamName, destination: string): Promise<void> {
    const mayTakeOver = this.takeOver.delete(stream);
    this.notStarted.delete(stream);
    try {
      await this.startOverChosenLink(stream, destination, mayTakeOver);
    } catch (error) {
      if (error instanceof StreamInUseError) this.setState(stream, { link: null, heldBy: error.receiver });
      if (error instanceof StreamInUseError || getHttpStatusFromError(error) !== null) this.notStarted.add(stream);
      throw error;
    }
  }

  private async startOverChosenLink(stream: StreamName, destination: string, mayTakeOver: boolean): Promise<void> {
    // The simulated device of Demo Mode has no network links.
    const mode = getConnectionSnapshot().state === "DEMO_ACTIVE" ? "ethernet" : loadStreamLinkMode();
    if (mode !== "wifi") {
      try {
        await this.startOverEthernet(stream, destination);
        return;
      } catch (error) {
        const noEthernet = isNoEthernetError(error);
        if (mode === "ethernet" || !(noEthernet || isHostResolveError(error))) throw error;
        addLog("info", `Live View: starting the ${stream} stream over Wi-Fi, because Ethernet is not available`, {
          ...logDetails(error),
          stack: undefined,
        });
        try {
          await this.startOverWifi(stream, destination, mayTakeOver, noEthernet);
        } catch (wifiError) {
          throw firstAnswer(error, wifiError);
        }
        return;
      }
    }
    await this.startOverWifi(stream, destination, mayTakeOver, false);
  }

  /** Notes that the stream belongs to this app after all, so that the next launch can stop it. */
  noteReclaimed(stream: StreamName): void {
    recordDeviceStreamStarted(stream, getC64API().getDeviceHost(), this.linkOf(stream) ?? "ethernet");
  }

  /** `host` names the device of a stop that was asked for before the app turned to another device. */
  async stop(stream: StreamName, host: string | null): Promise<unknown> {
    if (this.notStarted.delete(stream)) {
      if (!this.states.get(stream)?.heldBy) this.setState(stream, IDLE_STREAM_LINK);
      return undefined;
    }
    const link = this.linkOf(stream) ?? "ethernet";
    const result = host === null ? await this.sendStop(stream, link) : await this.stopAtHost(host, stream, link);
    recordDeviceStreamStopped(stream);
    this.setState(stream, IDLE_STREAM_LINK);
    return result;
  }

  private async startOverEthernet(stream: StreamName, destination: string): Promise<void> {
    await this.receivers.get(stream)?.setLink?.("ethernet");
    await startStreamResolvingHost(
      () => getC64API().startStream(stream, destination),
      destination,
      () => makeUnicastPathReady(this.expectedSender()),
    );
    await this.leaveLink(stream, "wifi");
    this.noteStarted(stream, "ethernet");
  }

  private async startOverWifi(
    stream: StreamName,
    destination: string,
    mayTakeOver: boolean,
    noEthernet: boolean,
  ): Promise<void> {
    const api = getC64API();
    const target = await this.findDestination(destination, noEthernet);
    if (!mayTakeOver) await this.refuseToTakeOver(stream, target);
    await this.leaveLink(stream, "ethernet");
    const receiver = this.receivers.get(stream);
    await receiver?.setLink?.("wifi");
    try {
      await startStreamResolvingHost(
        () => api.startWifiStream(stream, target, loadWifiStreamOptions()),
        target,
        () => makeUnicastPathReady(api.getDeviceHost()),
      );
    } catch (error) {
      // A start without an answer may have reached the C64, and then the stop has to go to the same link.
      if (getHttpStatusFromError(error) === null) this.setState(stream, { link: "wifi", heldBy: null });
      throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error);
    }
    this.noteStarted(stream, "wifi");
    await this.expectWifiSender(stream, receiver);
  }

  private async findDestination(destination: string, noEthernet: boolean): Promise<string> {
    let cause: unknown = null;
    try {
      const target = await wifiStreamDestination(destination, getC64API().getDeviceHost());
      if (target) return target;
    } catch (error) {
      cause = error;
      addLog("warn", "Live View: could not find out which address the C64 has to send to", logDetails(error));
    }
    throw new WifiStreamError("no-address", noEthernet, cause);
  }

  /** A C64 that cannot list its streams is asked to start anyway, and says itself why it cannot. */
  private async refuseToTakeOver(stream: StreamName, target: string): Promise<void> {
    const running = await this.wifiStream(stream);
    const receiver = running ? addressOf(running.ip) : null;
    if (receiver && receiver !== addressOf(target)) throw new StreamInUseError(stream, receiver);
  }

  /** The packets come from the Wi-Fi address of the C64, which can differ from the one the app talks to. */
  private async expectWifiSender(stream: StreamName, receiver: StreamReceiver | undefined): Promise<void> {
    const source = (await this.wifiStream(stream))?.source_ip;
    if (!source || !receiver?.setExpectedSource) return;
    try {
      await receiver.setExpectedSource(source);
    } catch (error) {
      addLog("warn", "Live View: could not set the address that the Wi-Fi stream comes from", logDetails(error));
    }
  }

  private async wifiStream(stream: StreamName) {
    try {
      const running = await getC64API().listStreams();
      return running.find((entry) => entry.stream === stream && entry.interface === "wifi") ?? null;
    } catch (error) {
      addLog("info", "Live View: the C64 did not list its streams", { ...logDetails(error), stack: undefined });
      return null;
    }
  }

  private noteStarted(stream: StreamName, link: StreamLink): void {
    this.setState(stream, { link, heldBy: null });
    recordDeviceStreamStarted(stream, getC64API().getDeviceHost(), link);
  }

  /** Ends what a lost stream left running on the other link, so that this app does not get both. */
  private async leaveLink(stream: StreamName, link: StreamLink): Promise<void> {
    if (this.linkOf(stream) !== link) return;
    try {
      await this.sendStop(stream, link);
    } catch (error) {
      addLog("warn", `Live View: could not stop the ${stream} stream on the link it was lost on`, logDetails(error));
    }
  }

  private setState(stream: StreamName, state: DeviceStreamLinkState): void {
    this.states.set(stream, state);
    this.onLinkChange(stream, state);
  }

  private sendStop(stream: StreamName, link: StreamLink): Promise<unknown> {
    return link === "wifi" ? getC64API().stopStream(stream, { link }) : getC64API().stopStream(stream);
  }

  /**
   * A device switch resets the shared REST queue, which drops a stop still waiting behind another
   * request, and retargets the shared client, which abandons one in flight. Either way the stop never
   * reaches the device, so it is sent again to that device by address.
   */
  private async stopAtHost(host: string, stream: StreamName, link: StreamLink): Promise<unknown> {
    const stopByAddress = () =>
      link === "wifi" ? stopStreamAtHost(host, stream, link) : stopStreamAtHost(host, stream);
    if (host !== getC64API().getDeviceHost()) return stopByAddress();
    try {
      return await this.sendStop(stream, link);
    } catch (error) {
      if (host === getC64API().getDeviceHost()) throw error;
      addLog("info", "Live View: resending a stream stop dropped by the device switch", {
        service: "streams",
        host,
        stream,
        error: error instanceof Error ? error.message : String(error),
      });
      return stopByAddress();
    }
  }
}
