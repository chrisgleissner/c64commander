/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Starts a stream over the link that is chosen and free. */

import { getC64API } from "@/lib/c64api";
import { getHttpStatusFromError } from "@/lib/c64api/transportErrors";
import { loadStreamLinkMode, loadWifiStreamOptions } from "@/lib/config/streamLinkSettings";
import { getConnectionSnapshot } from "@/lib/connection/connectionManager";
import { addLog } from "@/lib/logging";
import type { StartedStream } from "./deviceStreamControl";
import { holderName } from "./streamHolder";
import type { StreamLink } from "./streamLink";
import {
  StreamInUseError,
  WifiStreamError,
  isNoEthernetError,
  logDetails,
  wifiStreamRefusal,
} from "./streamLinkErrors";
import type { StreamName, StreamReceiver } from "./streamReceiver";
import {
  PortStillUsedError,
  checkStart,
  confirmStart,
  findDestination,
  firstAnswer,
  hasEnded,
} from "./streamStartCheck";
import { isHostResolveError, makeUnicastPathReady, startStreamResolvingHost } from "./unicastStart";

const isDemo = (): boolean => getConnectionSnapshot().state === "DEMO_ACTIVE";

/** A receiver of a stream, on one C64 and link. */
export interface Holder {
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

/** What a start needs to know and to change in `DeviceStreamControl`, which holds what is running. */
export interface StreamStartContext {
  readonly receivers: ReadonlyMap<StreamName, StreamReceiver>;
  readonly expectedSender: () => string;
  ownTarget(stream: StreamName, link: StreamLink): string | undefined;
  leaveLink(stream: StreamName, link: StreamLink): Promise<boolean>;
  cancelRetry(stream: StreamName, link: StreamLink): void;
  remember(entry: StartedStream): void;
  noteStarted(entry: StartedStream, isOfOthers?: boolean): void;
}

export class StreamStarter {
  /** Ethernet packets can be on their way to the port of the receiver, so it cannot be used for Wi-Fi any more. */
  private hasStartedEthernet = false;

  constructor(private readonly control: StreamStartContext) {}

  async start(order: StartOrder, consent: Holder | null, ethernetIsSilent: boolean): Promise<void> {
    try {
      await this.startOverChosenLink(order, consent, ethernetIsSilent);
    } catch (error) {
      if (!(error instanceof PortStillUsedError)) throw error;
      const destination = await this.control.receivers.get(order.stream)?.takeOtherPort?.();
      if (!destination) throw error;
      await this.startOverChosenLink({ ...order, destination }, consent, ethernetIsSilent);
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
      if (mode === "ethernet" || this.hasStartedEthernet || !wifiMayHelp) throw error;
      addLog("info", `Live View: starting the ${order.stream} stream over Wi-Fi, because Ethernet is not available`, {
        ...logDetails(error),
        stack: undefined,
      });
      try {
        await this.startOverWifi(order, null, noEthernet);
      } catch (wifiError) {
        throw wifiError instanceof PortStillUsedError ? wifiError : firstAnswer(error, wifiError);
      }
    }
  }

  /** Tries Wi-Fi once in place of a silent Ethernet stream. Returns false when the C64 has no Wi-Fi stream to give. */
  private async startInsteadOfEthernet(order: StartOrder): Promise<boolean> {
    try {
      await this.startOverWifi(order, null, false);
      return true;
    } catch (error) {
      // A start without an answer can still run, and an Ethernet stream must not come to the same port.
      const wasRefused = error instanceof WifiStreamError && (error.c64uHttpStatus || error.refusal === "no-address");
      if (!wasRefused) throw error;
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

  private async startOverEthernet({ stream, destination, host }: StartOrder, mayEnd: string | null): Promise<void> {
    requireSelected(host);
    const receiver = this.control.receivers.get(stream);
    await receiver?.setLink?.(null);
    this.control.cancelRetry(stream, "ethernet");
    const entry: StartedStream = { stream, host, link: "ethernet", target: destination };
    const wanted = { ...entry, isReceivedHere: true, own: this.control.ownTarget(stream, "ethernet"), mayEnd };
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
        () => makeUnicastPathReady(this.control.expectedSender()),
      );
    } catch (error) {
      if (wasSent) this.noteUnanswered(entry, error);
      throw error;
    }
    this.hasStartedEthernet = wasSent;
    const source = await this.confirm(entry, isRunning);
    if (source) await receiver?.setLink?.("ethernet", source);
    await this.control.leaveLink(stream, "wifi");
    this.control.noteStarted(entry, isRunning);
  }

  private async startOverWifi(
    { stream, destination, host }: StartOrder,
    mayEnd: string | null,
    noEthernet: boolean,
  ): Promise<void> {
    const api = getC64API();
    const target = await findDestination(destination, noEthernet);
    requireSelected(host);
    const entry: StartedStream = { stream, host, link: "wifi", target };
    const wanted = { ...entry, isReceivedHere: true, own: this.control.ownTarget(stream, "wifi"), mayEnd };
    const receiver = this.control.receivers.get(stream);
    await receiver?.setLink?.(null);
    let ends: string | null = null;
    let isRunning = false;
    let wasSent = false;
    try {
      await startStreamResolvingHost(
        async () => {
          let effect = await checkStart(wanted);
          if (!wasSent) {
            // The stop takes a while, in which another client can have taken the place.
            if (await this.control.leaveLink(stream, "ethernet")) effect = await checkStart(wanted);
            this.control.cancelRetry(stream, "wifi");
          }
          ends = effect.ends ?? ends;
          isRunning = effect.isRunning;
          requireSelected(host);
          if (isRunning) return;
          wasSent = true;
          await api.startWifiStream(stream, target, loadWifiStreamOptions());
        },
        target,
        () => makeUnicastPathReady(host),
      );
    } catch (error) {
      if (error instanceof StreamInUseError || error instanceof PortStillUsedError) throw error;
      if (wasSent) this.noteUnanswered(entry, error);
      const endedReceiver = ends !== null && (await hasEnded(stream, ends)) ? holderName(ends, target) : null;
      throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error, endedReceiver);
    }
    let source: string | null;
    try {
      source = await this.confirm(entry, isRunning);
    } catch (error) {
      if (error instanceof StreamInUseError || error instanceof WifiStreamError) throw error;
      throw new WifiStreamError("other", noEthernet, error);
    }
    if (source) await receiver?.setLink?.("wifi", source);
    this.control.noteStarted(entry, isRunning);
  }

  /** Asks the C64 where the packets come from. It may send without having said so, and then a stop has to reach it. */
  private async confirm(entry: StartedStream, isOfOthers: boolean): Promise<string | null> {
    // The simulated device of Demo Mode sends from this device.
    if (isDemo()) return null;
    try {
      const source = await confirmStart(entry);
      requireSelected(entry.host);
      return source;
    } catch (error) {
      const wasReplaced = error instanceof StreamInUseError && getC64API().getDeviceHost() === entry.host;
      if (!isOfOthers && !wasReplaced) this.control.remember(entry);
      throw error;
    }
  }

  /** A start without an answer may have reached the C64, and then a stop has to reach it too. */
  private noteUnanswered(entry: StartedStream, error: unknown): void {
    if (getHttpStatusFromError(error) !== null || isHostResolveError(error)) return;
    entry.isUnanswered = true;
    this.control.remember(entry);
  }
}
