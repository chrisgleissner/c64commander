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
import { loadStreamLinkMode, loadWifiStreamOptions } from "@/lib/config/streamLinkSettings";
import { getHttpStatusFromError } from "@/lib/c64api/transportErrors";
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { addLog } from "@/lib/logging";
import { forgetPaletteOfStream } from "./devicePalette";
import { stopStreamAtHost } from "./foreignSenderStop";
import { recordDeviceStreamStarted, recordDeviceStreamStopped, targetOfLiveView } from "./leftoverDeviceStreams";
import type { StreamLink } from "./streamLink";
import {
  StreamInUseError,
  WifiStreamError,
  firstAnswer,
  isNoEthernetError,
  logDetails,
  wifiStreamRefusal,
} from "./streamLinkErrors";
import type { PacketSource, StreamName, StreamReceiver } from "./streamReceiver";
import { cancelStopRetry, retryStop } from "./streamStopRetry";
import { isHostResolveError, makeUnicastPathReady, startStreamResolvingHost } from "./unicastStart";
import { holderName, stopOwnStream, type OwnStream } from "./streamHolder";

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

/** For so long packets of a stream that has ended can still arrive. */
const LATE_PACKETS_MS = 5_000;

const isDemo = (): boolean => getConnectionSnapshot().state === "DEMO_ACTIVE";

/** A receiver of a stream, on one C64 and link. */
interface Holder {
  host: string;
  link: StreamLink;
  receiver: string;
}

/** What a start was asked for. `host` is the C64 that was selected then, which can change while the start waits. */
interface StartOrder {
  stream: StreamName;
  destination: string;
  host: string;
}

/** A start that has waited must not go to the C64 that the user turned to meanwhile, where nobody would stop it. */
const requireSelected = (host: string): void => {
  if (getC64API().getDeviceHost() !== host) throw new Error("Another C64 was selected before the stream started");
};

export class DeviceStreamControl {
  private readonly receivers = new Map<StreamName, StreamReceiver>();
  private readonly states = new Map<StreamName, DeviceStreamLinkState>();
  /** Which receiver may lose its stream in the next start: the one that the user was asked about, on that C64. */
  private readonly takeOver = new Map<StreamName, Holder>();
  /** The receiver that the last refused start named. */
  private readonly holders = new Map<StreamName, Holder>();
  /** At most one stream of each kind per link and C64. A lost stream stays here, because the C64 can still send it. */
  private started: StartedStream[] = [];
  /** What the last start asked for, while the C64 has refused it. */
  private readonly refused = new Map<StreamName, StartedStream>();
  /** When the last stream of a kind ended, by stream and link. */
  private readonly endedAt = new Map<string, number>();
  /** The C64 whose Ethernet stream brought no packet, so that the next start tries Wi-Fi first. */
  private readonly silentEthernet = new Map<StreamName, string>();

  constructor(
    /** The address this app expects the streams of the selected device from. */
    private readonly expectedSender: () => string,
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
      await this.startOverChosenLink({ stream, destination, host }, consent, ethernetIsSilent);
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

  private async startOverChosenLink(
    order: StartOrder,
    consent: Holder | null,
    ethernetIsSilent: boolean,
  ): Promise<void> {
    // The simulated device of Demo Mode has no network links.
    const chosen = isDemo() ? "ethernet" : loadStreamLinkMode();
    // The user was asked because no link was free, and has agreed to take the stream on this one.
    const mode = chosen === "auto" && consent ? consent.link : chosen;
    const mayEnd = consent?.link === mode ? consent.receiver : null;
    if (mode === "wifi") return this.startOverWifi(order, mayEnd, false);
    if (mode === "auto" && ethernetIsSilent && (await this.startInsteadOfEthernet(order))) return;
    try {
      await this.startOverEthernet(order, mayEnd);
    } catch (error) {
      const noEthernet = isNoEthernetError(error);
      const wifiMayHelp = noEthernet || isHostResolveError(error) || error instanceof StreamInUseError;
      if (mode === "ethernet" || !wifiMayHelp) throw error;
      addLog("info", `Live View: starting the ${order.stream} stream over Wi-Fi, because Ethernet is not available`, {
        ...logDetails(error),
        stack: undefined,
      });
      try {
        await this.startOverWifi(order, null, noEthernet);
      } catch (wifiError) {
        throw firstAnswer(error, wifiError);
      }
    }
  }

  /** Tries Wi-Fi once in place of a silent Ethernet stream. Returns false when the C64 has no Wi-Fi stream to give. */
  private async startInsteadOfEthernet(order: StartOrder): Promise<boolean> {
    try {
      await this.startOverWifi(order, null, false);
      return true;
    } catch (error) {
      if (!(error instanceof WifiStreamError)) throw error;
      addLog(
        "info",
        `Live View: the ${order.stream} stream did not arrive over Ethernet and could not start over Wi-Fi`,
        {
          ...logDetails(error),
          refusal: error.refusal,
          stack: undefined,
        },
      );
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
  }

  private async startOverEthernet({ stream, destination, host }: StartOrder, mayEnd: string | null): Promise<void> {
    // Loaded with the first stream, because many visits never start one.
    const { checkStart, confirmStart } = await import("./streamStartCheck");
    requireSelected(host);
    const receiver = this.receivers.get(stream);
    await receiver?.setLink?.(null);
    this.cancelRetry(stream, "ethernet");
    const entry: StartedStream = { stream, host, link: "ethernet", target: destination };
    const wanted = { ...entry, own: this.ownTarget(stream, "ethernet"), mayEnd };
    let isRunning = false;
    let wasSent = false;
    try {
      await startStreamResolvingHost(
        async () => {
          const effect = await checkStart(wanted);
          isRunning = effect.isRunning;
          // Nothing names the source of the packets, and no other link exists that they could come from.
          if (effect.isUnknown || isDemo()) await receiver?.setLink?.("ethernet");
          requireSelected(host);
          if (isRunning) return;
          wasSent = true;
          await getC64API().startStream(stream, destination);
        },
        destination,
        () => makeUnicastPathReady(this.expectedSender()),
      );
    } catch (error) {
      if (wasSent) this.noteUnanswered(entry, error);
      throw error;
    }
    const source = await this.confirm(entry, isRunning, confirmStart);
    if (source) await this.takeFrom(receiver, entry, source);
    await this.leaveLink(stream, "wifi");
    this.noteStarted(entry, isRunning);
  }

  private async startOverWifi(
    { stream, destination, host }: StartOrder,
    mayEnd: string | null,
    noEthernet: boolean,
  ): Promise<void> {
    const { checkStart, confirmStart, findDestination, hasEnded } = await import("./streamStartCheck");
    const api = getC64API();
    const target = await findDestination(destination, noEthernet);
    requireSelected(host);
    const entry: StartedStream = { stream, host, link: "wifi", target };
    const wanted = { ...entry, own: this.ownTarget(stream, "wifi"), mayEnd };
    const receiver = this.receivers.get(stream);
    await receiver?.setLink?.(null);
    let ends: string | null = null;
    let wasSent = false;
    try {
      await startStreamResolvingHost(
        async () => {
          ends = (await checkStart(wanted)).ends ?? ends;
          if (!wasSent) {
            await this.leaveLink(stream, "ethernet");
            this.cancelRetry(stream, "wifi");
          }
          requireSelected(host);
          wasSent = true;
          await api.startWifiStream(stream, target, loadWifiStreamOptions());
        },
        target,
        () => makeUnicastPathReady(host),
      );
    } catch (error) {
      if (error instanceof StreamInUseError) throw error;
      if (wasSent) this.noteUnanswered(entry, error);
      const endedReceiver = ends !== null && (await hasEnded(stream, ends)) ? holderName(ends, target) : null;
      throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error, endedReceiver);
    }
    let source: PacketSource | null;
    try {
      source = await this.confirm(entry, false, confirmStart);
    } catch (error) {
      if (error instanceof StreamInUseError) throw error;
      throw new WifiStreamError("other", noEthernet, error);
    }
    if (source) await this.takeFrom(receiver, entry, source);
    this.noteStarted(entry);
  }

  /** Lets the packets through that the C64 sends from `source`. */
  private async takeFrom(
    receiver: StreamReceiver | undefined,
    { stream, link }: StartedStream,
    source: PacketSource,
  ): Promise<void> {
    const other = link === "wifi" ? "ethernet" : "wifi";
    const isLate = Date.now() - (this.endedAt.get(`${stream}/${other}`) ?? -Infinity) < LATE_PACKETS_MS;
    const isOnlyLink = source.isOnlyLink && !isLate && this.runningOn(stream, other) === undefined;
    await receiver?.setLink?.(link, { ...source, isOnlyLink });
  }

  /** Asks the C64 where the packets come from. It may send without having said so, and then a stop has to reach it. */
  private async confirm(
    entry: StartedStream,
    isOfOthers: boolean,
    ask: (entry: StartedStream) => Promise<PacketSource | null>,
  ): Promise<PacketSource | null> {
    // The simulated device of Demo Mode sends from this device.
    if (isDemo()) return null;
    try {
      const source = await ask(entry);
      requireSelected(entry.host);
      return source;
    } catch (error) {
      const wasReplaced = error instanceof StreamInUseError && getC64API().getDeviceHost() === entry.host;
      if (!isOfOthers && !wasReplaced) this.remember(entry);
      throw error;
    }
  }

  /** A stream that somebody else asked for goes to the same group, so it is not for this app to stop. */
  private noteStarted(entry: StartedStream, isOfOthers = false): void {
    if (!isOfOthers) this.remember(entry);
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
    this.endedAt.set(`${entry.stream}/${entry.link}`, Date.now());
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

  /** Where this app has the stream, or had it when it was closed, which can be another port. */
  private ownTarget(stream: StreamName, link: StreamLink): string | undefined {
    const target = this.runningOn(stream, link)?.target;
    return target ?? targetOfLiveView(stream, link, getC64API().getDeviceHost()) ?? undefined;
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
