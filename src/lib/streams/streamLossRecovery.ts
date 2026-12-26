/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import type { StreamLink } from "./streamLink";

/** How long after a loss the device is asked whether it answers, before a restart or a verdict. */
export const STREAM_RECOVERY_DELAY_MS = 2000;

/** How long a restarted stream must stay live before a later loss counts as a new episode. */
export const STREAM_RECOVERY_STABLE_MS = 30000;

/** How many restarts one loss episode gets when no other client can take the stream. */
export const STREAM_RECOVERY_SHARED_GROUP_RESTARTS = 2;

/** Restart the stream, over Wi-Fi if it has to be, leave it to the client that asked the device for it, or give up. */
export type StreamLossStep = "restart" | "wifi" | "yield" | "stop";

/**
 * Decides what a lost video or audio stream gets.
 *
 * The Ultimate sends each stream to one address. A stream that is lost again soon after this phone
 * restarted it, while the device still answers, has been asked for by another client; restarting
 * it again would take it from that client, whose recovery would take it back in turn. So only the
 * first loss in an episode is restarted, and an episode ends when a stream stays live for
 * {@link STREAM_RECOVERY_STABLE_MS}.
 *
 * That only holds when the stream goes to one address. In the shared multicast groups another
 * client's start takes nothing, so a repeated loss there is the network and not a takeover: the
 * stream is restarted up to {@link STREAM_RECOVERY_SHARED_GROUP_RESTARTS} times and then left lost.
 *
 * An Ethernet stream of which nothing ever arrived was not lost to anybody: the network does not carry it to this app.
 * "Automatic" then tries Wi-Fi, once in an episode, and stays on Wi-Fi for the rest of the episode if that worked.
 */
export class StreamLossRecovery {
  private restarts = 0;
  private triedWifi = false;

  /** `link` is the link of the lost stream when the app may choose another one, otherwise null. */
  noteLost(
    liveForMs: number,
    otherClientCanTakeStream: boolean,
    arrived = true,
    link: StreamLink | null = null,
  ): StreamLossStep {
    if (liveForMs >= STREAM_RECOVERY_STABLE_MS && arrived) this.reset();
    if (!arrived && link === "ethernet" && !this.triedWifi) {
      this.triedWifi = true;
      this.restarts += 1;
      return "wifi";
    }
    if (otherClientCanTakeStream && this.restarts >= 1) return "yield";
    if (this.restarts >= STREAM_RECOVERY_SHARED_GROUP_RESTARTS) return "stop";
    this.restarts += 1;
    return this.triedWifi && link === "wifi" ? "wifi" : "restart";
  }

  /** What a lost stream gets in place of "wifi" from a C64 that turns out to have no Wi-Fi streams. */
  withoutWifi(otherClientCanTakeStream: boolean): StreamLossStep {
    this.restarts -= 1;
    return this.noteLost(0, otherClientCanTakeStream, false);
  }

  /** A user-initiated start or stop begins a fresh episode. */
  reset(): void {
    this.restarts = 0;
    this.triedWifi = false;
  }
}

export interface StreamLossRestarterHooks {
  /** Which mirror this restarter serves; it names the stream in the log. */
  stream: "video" | "audio";
  /** Watch is still wanted: nobody stopped it since it was started. */
  isWanted: () => boolean;
  /** The mirror is still in its lost (error) state. */
  isLost: () => boolean;
  /** The Ultimate answers REST, so a restart has something to start. */
  deviceAnswers: () => Promise<boolean>;
  /** `overWifi` asks for Wi-Fi in place of an Ethernet stream that does not arrive. */
  restart: (overWifi: boolean) => Promise<void>;
  /** No restart will follow; the lost state stays as the final answer. */
  giveUp: () => void;
  /** The device answers but keeps streaming elsewhere: say that another client has the stream. */
  yieldToOtherClient: () => void;
  /** The device sends this stream to one address, so another client's start takes it from this phone. */
  otherClientCanTakeStream: () => boolean;
  /** The link of the lost stream when the app chooses the link, otherwise null. */
  link?: () => StreamLink | null;
  /** The firmware has Wi-Fi streams, or does not say. */
  hasWifiStreams?: () => Promise<boolean>;
  isPageHidden: () => boolean;
}

/**
 * Restarts a lost video or audio stream, or leaves it to another client, as {@link StreamLossRecovery} decides.
 *
 * Every wait here ends: the delay is a timer, a hidden page is waited out only until it is shown,
 * and {@link cancel} (called on any stop) clears both.
 */
export class StreamLossRestarter {
  private readonly recovery = new StreamLossRecovery();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private onVisible: (() => void) | null = null;

  constructor(private readonly hooks: StreamLossRestarterHooks) {}

  /**
   * `liveForMs` is how long the stream had been live before it went silent, and `arrived` whether it brought anything.
   * Returns true when a restart is scheduled.
   */
  onLost(liveForMs: number, arrived = true): boolean {
    if (!this.hooks.isWanted()) return false;
    const step = this.recovery.noteLost(liveForMs, this.hooks.otherClientCanTakeStream(), arrived, this.hooks.link?.());
    if (step === "stop") return false;
    this.clearWaits();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.attempt(step);
    }, STREAM_RECOVERY_DELAY_MS);
    return step === "restart" || step === "wifi";
  }

  /** A stop or a user-initiated start: no restart is pending and the next loss starts a fresh episode. */
  cancel(): void {
    this.clearWaits();
    this.recovery.reset();
  }

  private clearWaits(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.onVisible) document.removeEventListener("visibilitychange", this.onVisible);
    this.onVisible = null;
  }

  private async attempt(step: StreamLossStep): Promise<void> {
    if (!this.hooks.isWanted() || !this.hooks.isLost()) return;
    if (this.hooks.isPageHidden()) {
      this.onVisible = () => {
        this.clearWaits();
        void this.attempt(step);
      };
      document.addEventListener("visibilitychange", this.onVisible, { once: true });
      return;
    }
    try {
      if (!(await this.hooks.deviceAnswers())) {
        addLog(
          "warn",
          `Live View: not restarting the lost ${this.hooks.stream} because the device does not answer REST`,
          {
            service: "streams",
          },
        );
        this.hooks.giveUp();
        return;
      }
      if (step === "wifi" && (await this.hooks.hasWifiStreams?.()) === false) {
        step = this.recovery.withoutWifi(this.hooks.otherClientCanTakeStream());
      }
      // The start asks a C64 that lists its streams who has this one, so nothing has to be guessed here.
      if (step === "yield" && (await this.hooks.hasWifiStreams?.())) {
        step = this.recovery.noteLost(0, false, true, this.hooks.link?.());
      }
      if (!this.hooks.isWanted() || !this.hooks.isLost()) return;
      if (step === "stop") return this.hooks.giveUp();
      if (step === "yield") {
        addLog("info", `Live View: the ${this.hooks.stream} stream was lost again while the device answers`, {
          service: "streams",
        });
        this.hooks.yieldToOtherClient();
        return;
      }
      addLog("info", `Live View: restarting the lost ${this.hooks.stream} stream`, { service: "streams" });
      await this.hooks.restart(step === "wifi");
    } catch (error) {
      addLog("warn", `Live View: restarting the lost ${this.hooks.stream} stream failed`, {
        service: "streams",
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      this.hooks.giveUp();
    }
  }
}
