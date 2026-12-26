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
import { forgetPaletteOfStream } from "./devicePalette";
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
import { cancelStopRetry, retryStop } from "./streamStopRetry";
import { isHostResolveError, makeUnicastPathReady, startStreamResolvingHost } from "./unicastStart";
import { wifiStreamDestination } from "./wifiStreamDestination";
import { findWifiStream, holderName, stopOwnWifiStream } from "./wifiStreamHolder";

const logDetails = (error: unknown) => ({
  service: "streams",
  error: error instanceof Error ? error.message : String(error),
  stack: error instanceof Error ? error.stack : undefined,
});

/** Which way a stream comes. `heldBy` names the receiver that has the stream, while the user is asked about it. */
export interface DeviceStreamLinkState {
  link: StreamLink | null;
  heldBy: string | null;
}

export const IDLE_STREAM_LINK: DeviceStreamLinkState = { link: null, heldBy: null };

export class DeviceStreamControl {
  private readonly receivers = new Map<StreamName, StreamReceiver>();
  private readonly states = new Map<StreamName, DeviceStreamLinkState>();
  /** Which receiver may lose its stream in the next start: the one that the user was asked about, on that C64. */
  private readonly takeOver = new Map<StreamName, { host: string; receiver: string }>();
  /** The receiver that the last refused start named, and the C64 that it was on. */
  private readonly holders = new Map<StreamName, { host: string; receiver: string }>();
  /** Where the C64 sends the Wi-Fi streams of this app, by which a stop tells them from those of other receivers. */
  private readonly targets = new Map<StreamName, string>();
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

  /** Lets the next start take the Wi-Fi stream from the receiver that the last one named, because the user said so. */
  allowTakeOver(stream: StreamName): void {
    const holder = this.holders.get(stream);
    if (holder) this.takeOver.set(stream, holder);
  }

  linkOf(stream: StreamName): StreamLink | null {
    return this.states.get(stream)?.link ?? null;
  }

  async start(stream: StreamName, destination: string): Promise<void> {
    const agreed = this.takeOver.get(stream);
    this.takeOver.delete(stream);
    this.notStarted.delete(stream);
    this.forgetHolder(stream);
    if (stream === "video") forgetPaletteOfStream();
    const host = getC64API().getDeviceHost();
    try {
      await this.startOverChosenLink(stream, destination, agreed?.host === host ? agreed.receiver : null);
    } catch (error) {
      if (error instanceof StreamInUseError) {
        this.holders.set(stream, { host, receiver: error.receiver });
        this.setState(stream, { link: null, heldBy: error.receiver });
      }
      const refused = error instanceof WifiStreamError || getHttpStatusFromError(error) !== null;
      // A stream that was lost before this start can still run, and then the stop has to reach it.
      if (error instanceof StreamInUseError || (refused && this.linkOf(stream) === null)) this.notStarted.add(stream);
      throw error;
    }
  }

  private async startOverChosenLink(stream: StreamName, destination: string, mayEnd: string | null): Promise<void> {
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
          await this.startOverWifi(stream, destination, mayEnd, noEthernet);
        } catch (wifiError) {
          throw firstAnswer(error, wifiError);
        }
        return;
      }
    }
    await this.startOverWifi(stream, destination, mayEnd, false);
  }

  /** Notes that the stream belongs to this app after all, so that the next launch can stop it. */
  noteReclaimed(stream: StreamName): void {
    recordDeviceStreamStarted(stream, getC64API().getDeviceHost(), this.wifiTarget(stream));
  }

  /** `host` names the device of a stop that was asked for before the app turned to another device. */
  async stop(stream: StreamName, host: string | null): Promise<unknown> {
    if (host !== null) this.forgetHolder(stream);
    if (this.notStarted.delete(stream)) {
      if (!this.states.get(stream)?.heldBy) this.setState(stream, IDLE_STREAM_LINK);
      return undefined;
    }
    const link = this.linkOf(stream) ?? "ethernet";
    const noteStopped = () => {
      recordDeviceStreamStopped(stream);
      this.setState(stream, IDLE_STREAM_LINK);
    };
    try {
      const result = host === null ? await this.sendStop(stream, link) : await this.stopAtHost(host, stream, link);
      noteStopped();
      return result;
    } catch (error) {
      const failed = { host: host ?? getC64API().getDeviceHost(), stream, wifiTarget: this.wifiTarget(stream) };
      retryStop({ ...failed, onStopped: () => this.linkOf(stream) === link && noteStopped() }, error);
      throw error;
    }
  }

  private async startOverEthernet(stream: StreamName, destination: string): Promise<void> {
    await this.receivers.get(stream)?.setLink?.("ethernet");
    cancelStopRetry(getC64API().getDeviceHost(), stream, "ethernet");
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
    mayEnd: string | null,
    noEthernet: boolean,
  ): Promise<void> {
    const api = getC64API();
    const target = await this.findDestination(destination, noEthernet);
    const ended = await this.receiverToEnd(stream, target, mayEnd, noEthernet);
    await this.leaveLink(stream, "ethernet");
    const receiver = this.receivers.get(stream);
    await receiver?.setLink?.("wifi");
    cancelStopRetry(api.getDeviceHost(), stream, "wifi");
    try {
      await startStreamResolvingHost(
        () => api.startWifiStream(stream, target, loadWifiStreamOptions()),
        target,
        () => makeUnicastPathReady(api.getDeviceHost()),
      );
    } catch (error) {
      // A start without an answer may have reached the C64, and then the stop has to go to the same link.
      if (getHttpStatusFromError(error) === null) {
        this.targets.set(stream, target);
        this.setState(stream, { link: "wifi", heldBy: null });
      }
      const endedReceiver = ended !== null && (await this.hasEnded(stream, ended)) ? holderName(ended, target) : null;
      throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error, endedReceiver);
    }
    this.targets.set(stream, target);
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

  /**
   * The other receiver that loses its stream through this start, or null. Throws unless the user agreed to that. A C64
   * that cannot list its streams is asked to start anyway, and says itself why it cannot. One that does not answer is
   * not, because then nobody knows whose stream the start would end.
   */
  private async receiverToEnd(
    stream: StreamName,
    target: string,
    mayEnd: string | null,
    noEthernet: boolean,
  ): Promise<string | null> {
    let receiver: string | null;
    try {
      receiver = (await findWifiStream(getC64API(), stream))?.ip ?? null;
    } catch (error) {
      const refusal = wifiStreamRefusal(error);
      if (refusal === "firmware" || refusal === "hardware") return null;
      throw new WifiStreamError(refusal, noEthernet, error);
    }
    if (receiver === null || receiver === target || receiver === this.targets.get(stream)) return null;
    const name = holderName(receiver, target);
    if (name !== mayEnd) throw new StreamInUseError(stream, name);
    return receiver;
  }

  /** Whether the C64 ended a stream for a start that then failed, which it does for some failures only. */
  private async hasEnded(stream: StreamName, receiver: string): Promise<boolean> {
    try {
      return (await findWifiStream(getC64API(), stream))?.ip !== receiver;
    } catch (error) {
      addLog("info", "Live View: the C64 did not list its streams", { ...logDetails(error), stack: undefined });
      return false;
    }
  }

  /** The packets come from the Wi-Fi address of the C64, which can differ from the one the app talks to. */
  private async expectWifiSender(stream: StreamName, receiver: StreamReceiver | undefined): Promise<void> {
    if (!receiver?.setExpectedSource) return;
    try {
      const source = (await findWifiStream(getC64API(), stream))?.source_ip;
      if (source) await receiver.setExpectedSource(source);
    } catch (error) {
      addLog("warn", "Live View: could not set the address that the Wi-Fi stream comes from", logDetails(error));
    }
  }

  private noteStarted(stream: StreamName, link: StreamLink): void {
    this.setState(stream, { link, heldBy: null });
    recordDeviceStreamStarted(stream, getC64API().getDeviceHost(), this.wifiTarget(stream));
  }

  /** The receiver of a stream that runs over Wi-Fi, undefined for one over Ethernet. */
  private wifiTarget(stream: StreamName): string | undefined {
    return this.linkOf(stream) === "wifi" ? this.targets.get(stream) : undefined;
  }

  private forgetHolder(stream: StreamName): void {
    this.holders.delete(stream);
    if (this.states.get(stream)?.heldBy) this.setState(stream, IDLE_STREAM_LINK);
  }

  /** Ends what a lost stream left running on the other link, so that this app does not get both. */
  private async leaveLink(stream: StreamName, link: StreamLink): Promise<void> {
    if (this.linkOf(stream) !== link) return;
    try {
      await this.sendStop(stream, link);
    } catch (error) {
      addLog("warn", `Live View: could not stop the ${stream} stream on the link it was lost on`, logDetails(error));
      retryStop({ host: getC64API().getDeviceHost(), stream, wifiTarget: this.wifiTarget(stream) }, error);
    }
  }

  private setState(stream: StreamName, state: DeviceStreamLinkState): void {
    this.states.set(stream, state);
    this.onLinkChange(stream, state);
  }

  private sendStop(stream: StreamName, link: StreamLink): Promise<unknown> {
    const api = getC64API();
    return link === "wifi" ? stopOwnWifiStream(api, stream, this.targets.get(stream) ?? "") : api.stopStream(stream);
  }

  /**
   * A device switch resets the shared REST queue, which drops a stop still waiting behind another
   * request, and retargets the shared client, which abandons one in flight. Either way the stop never
   * reaches the device, so it is sent again to that device by address.
   */
  private async stopAtHost(host: string, stream: StreamName, link: StreamLink): Promise<unknown> {
    const target = link === "wifi" ? this.targets.get(stream) : undefined;
    const stopByAddress = () =>
      target === undefined ? stopStreamAtHost(host, stream) : stopStreamAtHost(host, stream, target);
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
