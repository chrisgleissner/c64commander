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
 * So "Automatic" asks for Ethernet first and turns to Wi-Fi when the C64 has no Ethernet, cannot find this app
 * from its Ethernet port, or sends packets that never arrive. The choice is made when a stream starts and when a lost stream is restarted. A stream that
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
import { findWifiStream, hasNoStreamList, holderName, stopOwnWifiStream, type OwnStream } from "./wifiStreamHolder";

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

/** A stream that this app asked a C64 for, until a stop of it has succeeded. */
interface StartedStream extends OwnStream {
  stream: StreamName;
  host: string;
  /** Its stop failed and is repeated, so a stop on another C64 does not have to wait for it. */
  retrying?: boolean;
  /** Another client has the stream now, and a stop would end it for that client. */
  elsewhere?: boolean;
}

export class DeviceStreamControl {
  private readonly receivers = new Map<StreamName, StreamReceiver>();
  private readonly states = new Map<StreamName, DeviceStreamLinkState>();
  /** Which receiver may lose its stream in the next start: the one that the user was asked about, on that C64. */
  private readonly takeOver = new Map<StreamName, { host: string; receiver: string }>();
  /** The receiver that the last refused start named, and the C64 that it was on. */
  private readonly holders = new Map<StreamName, { host: string; receiver: string }>();
  /** At most one stream of each kind per link and C64. A lost stream stays here, because the C64 can still send it. */
  private started: StartedStream[] = [];
  /** The C64 whose Ethernet stream brought no packet, so that the next start tries Wi-Fi first. */
  private readonly silentEthernet = new Map<StreamName, string>();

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

  /** Lets the next start in "Automatic" try Wi-Fi first, because no packet of the last Ethernet stream arrived. */
  skipEthernet(stream: StreamName): void {
    this.silentEthernet.set(stream, getC64API().getDeviceHost());
  }

  linkOf(stream: StreamName): StreamLink | null {
    return this.states.get(stream)?.link ?? null;
  }

  async start(stream: StreamName, destination: string): Promise<void> {
    const agreed = this.takeOver.get(stream);
    this.takeOver.delete(stream);
    this.forgetHolder(stream);
    if (stream === "video") forgetPaletteOfStream();
    const host = getC64API().getDeviceHost();
    const ethernetIsSilent = this.silentEthernet.get(stream) === host;
    this.silentEthernet.delete(stream);
    try {
      const mayEnd = agreed?.host === host ? agreed.receiver : null;
      await this.startOverChosenLink(stream, destination, mayEnd, ethernetIsSilent);
    } catch (error) {
      if (error instanceof StreamInUseError) {
        this.holders.set(stream, { host, receiver: error.receiver });
        this.setState(stream, { link: null, heldBy: error.receiver });
      }
      throw error;
    }
  }

  private async startOverChosenLink(
    stream: StreamName,
    destination: string,
    mayEnd: string | null,
    ethernetIsSilent: boolean,
  ): Promise<void> {
    // The simulated device of Demo Mode has no network links.
    const mode = getConnectionSnapshot().state === "DEMO_ACTIVE" ? "ethernet" : loadStreamLinkMode();
    if (mode === "auto" && ethernetIsSilent && (await this.startInsteadOfEthernet(stream, destination))) return;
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

  /** Tries Wi-Fi once in place of a silent Ethernet stream. Returns false when the C64 has no Wi-Fi stream to give. */
  private async startInsteadOfEthernet(stream: StreamName, destination: string): Promise<boolean> {
    try {
      await this.startOverWifi(stream, destination, null, false);
      return true;
    } catch (error) {
      if (!(error instanceof WifiStreamError)) throw error;
      addLog("info", `Live View: the ${stream} stream did not arrive over Ethernet and could not start over Wi-Fi`, {
        ...logDetails(error),
        refusal: error.refusal,
        stack: undefined,
      });
      return false;
    }
  }

  /** Another client is found to have the Ethernet stream, so nothing here may stop it any more. */
  leaveToOtherClient(stream: StreamName): void {
    this.markElsewhere(stream, true);
  }

  /** The packets arrived again, so the stream belongs to this app after all. */
  noteReclaimed(stream: StreamName): void {
    this.markElsewhere(stream, false);
  }

  private markElsewhere(stream: StreamName, elsewhere: boolean): void {
    for (const entry of this.started) if (entry.stream === stream) entry.elsewhere = elsewhere;
    this.updateRecord(stream);
  }

  /** `host` names the device of a stop that was asked for before the app turned to another device. */
  async stop(stream: StreamName, host: string | null): Promise<void> {
    if (host !== null) this.forgetHolder(stream);
    if (!this.states.get(stream)?.heldBy) this.setState(stream, IDLE_STREAM_LINK);
    const at = host ?? getC64API().getDeviceHost();
    const running = this.started.filter(
      (entry) => entry.stream === stream && !entry.elsewhere && (entry.host === at || !entry.retrying),
    );
    const results = await Promise.allSettled(
      running.map((entry) => this.endStream(entry, () => this.stopAtHost(entry, host !== null))),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  /** Runs a stop, and has it repeated when it fails. */
  private async endStream(entry: StartedStream, stop: () => Promise<unknown>): Promise<void> {
    try {
      await stop();
    } catch (error) {
      entry.retrying = true;
      retryStop({ ...entry, onStopped: () => this.forgetStarted(entry) }, error);
      throw error;
    }
    this.forgetStarted(entry);
  }

  private async startOverEthernet(stream: StreamName, destination: string): Promise<void> {
    await this.receivers.get(stream)?.setLink?.("ethernet");
    const host = getC64API().getDeviceHost();
    this.cancelRetry(stream, "ethernet");
    const entry: StartedStream = { stream, host, link: "ethernet", target: destination };
    try {
      await startStreamResolvingHost(
        () => getC64API().startStream(stream, destination),
        destination,
        () => makeUnicastPathReady(this.expectedSender()),
      );
    } catch (error) {
      this.noteUnanswered(entry, error);
      throw error;
    }
    await this.leaveLink(stream, "wifi");
    this.noteStarted(entry);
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
    const entry: StartedStream = { stream, host: api.getDeviceHost(), link: "wifi", target };
    this.cancelRetry(stream, "wifi");
    try {
      await startStreamResolvingHost(
        () => api.startWifiStream(stream, target, loadWifiStreamOptions()),
        target,
        () => makeUnicastPathReady(api.getDeviceHost()),
      );
    } catch (error) {
      this.noteUnanswered(entry, error);
      const endedReceiver = ended !== null && (await this.hasEnded(stream, ended)) ? holderName(ended, target) : null;
      throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error, endedReceiver);
    }
    this.noteStarted(entry);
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
      if (hasNoStreamList(error)) return null;
      throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error);
    }
    if (receiver === null || receiver === target || receiver === this.runningOn(stream, "wifi")?.target) return null;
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

  private noteStarted(entry: StartedStream): void {
    this.remember(entry);
    this.setState(entry.stream, { link: entry.link, heldBy: null });
  }

  /** A start without an answer may have reached the C64, and then a stop has to reach it too. */
  private noteUnanswered(entry: StartedStream, error: unknown): void {
    if (getHttpStatusFromError(error) === null && !isHostResolveError(error)) this.remember(entry);
  }

  private remember(entry: StartedStream): void {
    this.started = this.started.filter(
      ({ stream, host, link }) => stream !== entry.stream || host !== entry.host || link !== entry.link,
    );
    this.started.push(entry);
    this.updateRecord(entry.stream);
  }

  private forgetStarted(entry: StartedStream): void {
    this.started = this.started.filter((other) => other !== entry);
    this.updateRecord(entry.stream);
  }

  /** Keeps what the next launch has to stop if the app goes away now: the newest stream of the kind. */
  private updateRecord(stream: StreamName): void {
    const newest = this.started.filter((entry) => entry.stream === stream && !entry.elsewhere).at(-1);
    if (newest) recordDeviceStreamStarted(stream, newest.host, newest);
    else recordDeviceStreamStopped(stream);
  }

  /** A start replaces the stream, and a stop that still waits would end the new one. */
  private cancelRetry(stream: StreamName, link: StreamLink): void {
    cancelStopRetry(getC64API().getDeviceHost(), stream, link);
    const entry = this.runningOn(stream, link);
    if (entry) entry.retrying = false;
  }

  private runningOn(stream: StreamName, link: StreamLink): StartedStream | undefined {
    const host = getC64API().getDeviceHost();
    return this.started.find((entry) => entry.stream === stream && entry.link === link && entry.host === host);
  }

  private forgetHolder(stream: StreamName): void {
    this.holders.delete(stream);
    if (this.states.get(stream)?.heldBy) this.setState(stream, IDLE_STREAM_LINK);
  }

  /** Ends what a lost stream left running on the other link, so that this app does not get both. */
  private async leaveLink(stream: StreamName, link: StreamLink): Promise<void> {
    const entry = this.runningOn(stream, link);
    if (!entry || entry.elsewhere) return;
    try {
      await this.endStream(entry, () => this.sendStop(entry));
    } catch (error) {
      addLog("warn", `Live View: could not stop the ${stream} stream on the link it was lost on`, logDetails(error));
    }
  }

  private setState(stream: StreamName, state: DeviceStreamLinkState): void {
    this.states.set(stream, state);
    this.onLinkChange(stream, state);
  }

  private sendStop({ stream, link, target }: StartedStream): Promise<unknown> {
    const api = getC64API();
    return link === "wifi" ? stopOwnWifiStream(api, stream, target) : api.stopStream(stream);
  }

  /**
   * A device switch resets the shared REST queue, which drops a stop still waiting behind another
   * request, and retargets the shared client, which abandons one in flight. Either way the stop never
   * reaches the device, so it is sent again to that device by address.
   */
  private async stopAtHost(entry: StartedStream, switching: boolean): Promise<unknown> {
    const { host, stream } = entry;
    if (host !== getC64API().getDeviceHost()) return stopStreamAtHost(host, stream, entry);
    try {
      return await this.sendStop(entry);
    } catch (error) {
      if (!switching || host === getC64API().getDeviceHost()) throw error;
      addLog("info", "Live View: resending a stream stop dropped by the device switch", {
        service: "streams",
        host,
        stream,
        error: error instanceof Error ? error.message : String(error),
      });
      return stopStreamAtHost(host, stream, entry);
    }
  }
}
