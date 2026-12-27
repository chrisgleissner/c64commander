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
 * from its Ethernet port, sends the stream to another receiver there, or sends packets that never arrive. The choice
 * is made when a stream starts and when a lost stream is restarted. A stream that runs is left alone, so a cable that
 * comes and goes does not make Live View change links back and forth.
 */

import { getC64API } from "@/lib/c64api";
import { addLog } from "@/lib/logging";
import { forgetPaletteOfStream } from "./devicePalette";
import { stopStreamAtHost } from "./foreignSenderStop";
import { recordDeviceStreamStarted, recordDeviceStreamStopped, targetOfLiveView } from "./leftoverDeviceStreams";
import type { StreamLink } from "./streamLink";
import { StreamInUseError, logDetails } from "./streamLinkErrors";
import type { StreamName, StreamReceiver } from "./streamReceiver";
import type { Holder, StreamStartContext } from "./streamStarter";
import { cancelStopRetry, retryStop } from "./streamStopRetry";
import { hasListedStreams, stopOwnStream, type OwnStream } from "./streamHolder";

/** Which way a stream comes. `heldBy` names the receiver that has the stream, while the user is asked about it. */
export interface DeviceStreamLinkState {
  link: StreamLink | null;
  heldBy: string | null;
}

export const IDLE_STREAM_LINK: DeviceStreamLinkState = { link: null, heldBy: null };

/** A stream that this app asked a C64 for, until a stop of it has succeeded. */
export interface StartedStream extends OwnStream {
  stream: StreamName;
  host: string;
  /** Its stop failed and is repeated, so a stop on another C64 does not have to wait for it. */
  retrying?: boolean;
  /** Another client has the stream now, and a stop would end it for that client. */
  elsewhere?: boolean;
  /** The C64 did not answer the start, and can carry it out later. */
  isUnanswered?: boolean;
}

export class DeviceStreamControl implements StreamStartContext {
  readonly receivers = new Map<StreamName, StreamReceiver>();
  private readonly states = new Map<StreamName, DeviceStreamLinkState>();
  /** Which receiver may lose its stream in the next start: the one that the user was asked about, on that C64. */
  private readonly takeOver = new Map<StreamName, Holder>();
  /** The receiver that the last refused start named. */
  private readonly holders = new Map<StreamName, Holder>();
  /** At most one stream of each kind per link and C64. A lost stream stays here, because the C64 can still send it. */
  private started: StartedStream[] = [];
  /** What the last start asked for, while the C64 has refused it. */
  private readonly refused = new Map<StreamName, StartedStream>();
  /** The C64 whose Ethernet stream brought no packet, so that the next start tries Wi-Fi first. */
  private readonly silentEthernet = new Map<StreamName, string>();

  constructor(
    /** The address this app expects the streams of the selected device from. */
    readonly expectedSender: () => string,
    private readonly onLinkChange: (stream: StreamName, state: DeviceStreamLinkState) => void = () => {},
  ) {}

  /** Names the receiver of the next start, which takes no packet before it knows where they come from. */
  attach(stream: StreamName, receiver: StreamReceiver): StreamReceiver {
    this.receivers.set(stream, receiver);
    return receiver;
  }

  /** Lets the next start take the stream from the receiver that the last one named, because the user said so. */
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
    this.refused.delete(stream);
    try {
      const consent = agreed?.host === host ? agreed : null;
      // Loaded with the first stream, because many visits never start one.
      const { StreamStarter } = await import("./streamStarter");
      const starter = new StreamStarter(this);
      await starter.start({ stream, destination, host }, consent, ethernetIsSilent);
    } catch (error) {
      if (error instanceof StreamInUseError) {
        this.holders.set(stream, { host, link: error.link, receiver: error.receiver });
        this.setState(stream, { link: null, heldBy: error.receiver });
      } else {
        this.refused.set(stream, { stream, host, link: "ethernet", target: destination });
      }
      throw error;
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
    const refused = this.refused.get(stream);
    this.refused.delete(stream);
    // Firmware that cannot say what it sends is told to stop, in case that it sends after all.
    if (running.length === 0 && refused?.host === at) await stopStreamAtHost(at, stream, refused);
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
    // The C64 can still carry out a start that it has not answered, so the list is read once more.
    if (entry.isUnanswered && hasListedStreams(entry.host)) retryStop(entry, null);
  }

  /** A stream that somebody else asked for goes to the same group, so it is not for this app to stop. */
  noteStarted(entry: StartedStream, isOfOthers = false): void {
    if (!isOfOthers) this.remember(entry);
    this.setState(entry.stream, { link: entry.link, heldBy: null });
  }

  remember(entry: StartedStream): void {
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
  cancelRetry(stream: StreamName, link: StreamLink): void {
    cancelStopRetry(getC64API().getDeviceHost(), stream, link);
    const entry = this.runningOn(stream, link);
    if (entry) entry.retrying = false;
  }

  private runningOn(stream: StreamName, link: StreamLink): StartedStream | undefined {
    const host = getC64API().getDeviceHost();
    return this.started.find((entry) => entry.stream === stream && entry.link === link && entry.host === host);
  }

  /** Where this app has the stream, or had it when it was closed, which can be another port. */
  ownTarget(stream: StreamName, link: StreamLink): string | undefined {
    const target = this.runningOn(stream, link)?.target;
    return target ?? targetOfLiveView(stream, link, getC64API().getDeviceHost()) ?? undefined;
  }

  private forgetHolder(stream: StreamName): void {
    this.holders.delete(stream);
    if (this.states.get(stream)?.heldBy) this.setState(stream, IDLE_STREAM_LINK);
  }

  /** Ends what a lost stream left running on the other link, so that this app does not get both. False when there is nothing to end. */
  async leaveLink(stream: StreamName, link: StreamLink): Promise<boolean> {
    const entry = this.runningOn(stream, link);
    if (!entry || entry.elsewhere) return false;
    try {
      await this.endStream(entry, () => this.sendStop(entry));
    } catch (error) {
      addLog("warn", `Live View: could not stop the ${stream} stream on the link it was lost on`, logDetails(error));
    }
    return true;
  }

  private setState(stream: StreamName, state: DeviceStreamLinkState): void {
    this.states.set(stream, state);
    this.onLinkChange(stream, state);
  }

  private sendStop({ stream, link, target }: StartedStream): Promise<unknown> {
    return stopOwnStream(getC64API(), stream, { link, target });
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
