/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { StreamLink } from "./streamLink";
import { showPaletteOfDevice } from "./devicePalette";
import { StreamLinkRouter } from "./streamLinkRouter";
import type { WifiSoundStats } from "./wifiDatagramRouter";
import { addLog } from "@/lib/logging";
import { isNativePlatform } from "@/lib/native/platform";
import { StreamUdp, type StreamUdpVideoFrameEvent } from "@/lib/native/streamUdp";
import type { SenderFilterDiagnostics } from "./senderMismatch";
import { VideoFrameDeltaDecoder, base64ToBytes } from "./videoFrameDelta";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";

/**
 * Content Explorer capabilities D/E — platform stream receiver seam.
 *
 * Receiving raw UDP needs a real socket. Following the app's native/web split:
 *   - Web/Docker: the app server binds the UDP port and bridges datagrams to the
 *     client over a WebSocket; the WebSocketStreamReceiver consumes that bridge.
 *   - Native: the StreamUdp Capacitor plugin binds the UDP port and joins the multicast
 *     group directly; the NativeUdpStreamReceiver consumes its `datagram` events.
 *
 * Over Ethernet the device can stream to a **multicast group** ({@link MULTICAST_GROUP}); over Wi-Fi it
 * serves one address only. A receiver unpacks the Wi-Fi formats (see `wifiDatagramRouter`), so its
 * callers see the same frames and sound packets from both links. The receiver only transports datagrams and connection
 * state; telling the device where to stream (PUT /v1/streams/{name}:start?ip=…) is the hook's job.
 */

export type StreamName = "audio" | "video";
export type StreamConnectionState = "connecting" | "open" | "closed" | "error";

export interface StreamReceiver {
  /**
   * `arrivalMs` is a monotonic wire-arrival timestamp (ms). Native supplies the plugin's
   * `System.nanoTime`-based stamp captured off the socket (before the bridge/decode); the web
   * bridge supplies `performance.now()` at message receipt. The A/V sync analyzer measures the
   * audio↔video offset from this so asymmetric downstream latency cannot skew it.
   */
  onDatagram(handler: (data: Uint8Array, arrivalMs: number) => void): void;
  /**
   * Optional native fast path: pre-assembled whole VIC frames. When the transport reassembles
   * frames itself (the native Android plugin with `assemble:true`), it delivers each complete
   * frame here instead of per-packet `datagram`s — so the caller skips JS-side assembly. `frame`
   * is the 52224-byte 4bpp buffer, `height` its line count (PAL 272 / NTSC 240), `arrivalMs` the
   * frame-start wire time, `droppedPackets` the cumulative sequence-gap count, and `framesLost` the
   * cumulative frame-number gaps (frames that never completed). Transports that do not assemble (web
   * WebSocket bridge, audio) omit this method; the caller falls back to `onDatagram` + JS assembly.
   */
  onFrame?(
    handler: (
      frame: Uint8Array,
      height: number,
      arrivalMs: number,
      droppedPackets: number,
      framesLost: number,
      present: boolean,
    ) => void,
  ): void;
  /**
   * Optional: push the video keep-fraction (0–1) to a transport that decimates natively (the Android
   * plugin), so decimated frames skip their Base64 encode + bridge payload. Present only when the
   * transport supports it; the caller falls back to JS-side decimation otherwise.
   */
  /**
   * Returns true iff the NATIVE side will decimate (assembly on); false → keep JS decimation.
   * `onNativeFailure` runs if the native side then refuses, so the caller can decimate in JS after all.
   */
  setNativeCadence?(fraction: number, onNativeFailure?: () => void): boolean;
  onStateChange(handler: (state: StreamConnectionState) => void): void;
  /**
   * Optional: what the transport's sender filter has dropped, and whose packets those were.
   *
   * Present only where a filter exists (the native plugin). The mirror controllers read it when a
   * live stream goes silent, because a filter aimed at the wrong address of a dual-homed Ultimate
   * is silent in exactly the same way as a stream that stopped — see `streams/senderMismatch`.
   */
  readDiagnostics?(): Promise<SenderFilterDiagnostics | null>;
  /**
   * Optional: point the sender filter at a different machine on the already-bound socket.
   *
   * Used by the one-tap recovery from a filter mismatch, and cheaper than a restart: the socket
   * stays in the multicast group, so the next packet from the adopted sender is accepted.
   */
  setExpectedSource?(host: string | null): Promise<void>;
  /**
   * Names the link of the packets that follow, and the address that the C64 sends them from, when it has told that. A
   * sound packet over Wi-Fi has another format and does not say so, so without a link no packet is taken.
   */
  setLink?(link: StreamLink | null, source?: string): Promise<void>;
  /** What unpacking a Wi-Fi sound stream here has found; null on a stream that is not unpacked here. */
  readonly soundStats?: WifiSoundStats | null;
  /** The last sound was not played, so nothing of it may fill a gap. */
  forgetSound?(): void;
  /** Moves to another port and returns the new destination, or null when the receiver has one port only. */
  takeOtherPort?(): Promise<string | null>;
  /** The host:port the device should stream to (the receiver's own address). */
  readonly destination: string;
  /**
   * Resolves once the receiver is ready and {@link destination} is final. Optional: the web
   * receiver knows its destination synchronously; the native receiver must first bind a UDP
   * socket to learn the phone's address, so a caller must await this before telling the
   * device where to stream.
   */
  ready?(): Promise<void>;
  close(): void;
}

export interface StreamReceiverOptions {
  name: StreamName;
  /** WebSocket bridge base URL, e.g. "ws://host:8788". Defaults to the app origin. */
  bridgeUrl?: string;
  /** The host:port the device should stream to (defaults to the bridge host + `port`). */
  destination?: string;
  /** UDP port the device streams to / the bridge binds (defaults 11000 video / 11001 audio). */
  port?: number;
  /**
   * Native video fast path: assemble VIC frames in the plugin (one bridge hop per frame). Video-only
   * and native-only; defaults on. Threaded from the app setting so it can be A/B toggled at runtime.
   */
  nativeVideoAssembly?: boolean;
  /**
   * The machine whose packets this receiver should accept, as a host name or IPv4.
   *
   * The mirror's groups are multicast and every Ultimate defaults to the same ones, so a second
   * machine streaming into them arrives here too. Naming the expected sender lets the native
   * receiver drop the rest before any frame assembly, which is what keeps the picture right without
   * depending on the other machine being stopped. Omitted accepts any sender.
   */
  expectedSource?: string | null;
  /**
   * The Ultimate's address as this phone reaches it. When set on a native receiver, the stream is
   * requested as unicast to this phone instead of multicast: `prepareUnicast` finds the phone's own
   * address and makes the Ultimate able to find it, and `destination` becomes `<that address>:<port>`
   * once {@link StreamReceiver.ready} resolves. If the phone's address cannot be read, the receiver
   * falls back to the multicast group.
   */
  unicastHost?: string | null;
  /** Names another port for a unicast stream, for {@link StreamReceiver.takeOtherPort}. */
  nextUnicastPort?: () => number;
  /** The port of a unicast stream when that is not {@link port}. 0 lets the system choose one. */
  unicastPort?: number;
  /**
   * Demo Mode: receive from the mock stream server on loopback instead of joining the real
   * multicast group. Joining a multicast group needs a live network interface ({@link
   * MULTICAST_GROUP} would otherwise fail `StreamUdp.bind` outright with Wi-Fi off / airplane
   * mode), but 127.0.0.1 is always reachable regardless of network state — which is also what
   * keeps the synthetic stream off the shared LAN entirely. See {@link MockStreamServer}.
   */
  demoLoopback?: boolean;
  /** Injectable WebSocket constructor for tests. */
  socketFactory?: (url: string) => WebSocketLike;
}

type DatagramHandler = (data: Uint8Array, arrivalMs: number) => void;
type FrameHandler = Parameters<NonNullable<StreamReceiver["onFrame"]>>[0];

/** Loopback host Demo Mode's mock stream server sends to and {@link demoLoopback} receives on. */
export const DEMO_LOOPBACK_HOST = "127.0.0.1";

export interface WebSocketLike {
  binaryType: string;
  onopen: ((event?: unknown) => void) | null;
  onclose: ((event?: unknown) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: string): void;
  close(): void;
}

export const DEFAULT_VIDEO_PORT = 11000;
export const DEFAULT_AUDIO_PORT = 11001;

/**
 * The multicast groups the Ultimate streams to by default (its `Stream VIC/Audio to` config). The
 * receiver joins them only when it cannot ask for a stream sent straight to this phone.
 *
 * Unicast is preferred because Wi-Fi sends multicast once at the access point's basic rate, with no
 * acknowledgement and no retry. Measured on one access point, the same phone received 585 of 3,657
 * packets per second of the two streams over 2.4 GHz as multicast and 3,130 of 3,400 as unicast, and
 * the audio lost 17% of its packets while the video ran.
 */
export const MULTICAST_GROUP: Record<StreamName, string> = { video: "239.0.1.64", audio: "239.0.1.65" };

export const defaultPortFor = (name: StreamName) => (name === "audio" ? DEFAULT_AUDIO_PORT : DEFAULT_VIDEO_PORT);
const multicastDestination = (name: StreamName, port: number) => `${MULTICAST_GROUP[name]}:${port}`;

/** Monotonic clock for wire-arrival stamps; falls back to Date.now where performance is absent. */
const nowMs = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

const toUint8 = (data: unknown): Uint8Array | null => {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
};

/** Web receiver: consumes the app server's UDP→WebSocket bridge. */
export class WebSocketStreamReceiver implements StreamReceiver {
  private socket: WebSocketLike;
  private datagramHandler: DatagramHandler | null = null;
  private frameHandler: FrameHandler | null = null;
  private readonly router: StreamLinkRouter;
  private stateHandler: ((state: StreamConnectionState) => void) | null = null;
  private isOpen = false;
  /** The link and source that take effect once the bridge has confirmed the source. */
  private wanted: { link: StreamLink; source: string } | null = null;
  private refused: SenderFilterDiagnostics | null = null;
  readonly destination: string;

  constructor(options: StreamReceiverOptions) {
    const bridge = options.bridgeUrl ?? deriveBridgeUrl();
    const port = options.port ?? defaultPortFor(options.name);
    const url = `${bridge.replace(/\/+$/, "")}/streams/${options.name}`;
    // Tell the device to stream to the multicast group; the web server's bridge joins it.
    this.destination = options.destination ?? multicastDestination(options.name, port);
    this.router = new StreamLinkRouter(options.name, {
      onDatagram: (data, arrivalMs) => this.datagramHandler?.(data, arrivalMs),
      onFrame: (...picture) => this.frameHandler?.(...picture, true),
      onPalette: showPaletteOfDevice,
    });
    const factory = options.socketFactory ?? defaultSocketFactory;
    this.socket = factory(url);
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = () => {
      this.isOpen = true;
      this.sendWanted();
      this.stateHandler?.("open");
    };
    this.socket.onclose = () => {
      this.isOpen = false;
      this.stateHandler?.("closed");
    };
    this.socket.onerror = () => this.stateHandler?.("error");
    this.socket.onmessage = (event) => {
      if (typeof event.data === "string") return this.onBridgeMessage(event.data);
      this.refused = null;
      const bytes = toUint8(event.data);
      if (bytes) this.router.route(bytes, nowMs());
    };
  }

  onDatagram(handler: DatagramHandler): void {
    this.datagramHandler = handler;
  }

  onFrame(handler: FrameHandler): void {
    this.frameHandler = handler;
  }

  /**
   * The bridge has a port for each link. From its answer on it sends the packets of the named link and source only, and
   * nothing before the answer is taken.
   */
  async setLink(link: StreamLink | null, source?: string): Promise<void> {
    this.wanted = link && source ? { link, source } : null;
    this.refused = null;
    await this.router.setLink(source ? null : link);
    if (this.isOpen) this.sendWanted();
  }

  private sendWanted(): void {
    if (this.wanted) this.socket.send(JSON.stringify(this.wanted));
  }

  private onBridgeMessage(text: string): void {
    const { source, refused, packets } = JSON.parse(text) as { source?: string; refused?: string; packets?: number };
    if (refused) this.refused = { rejectedPackets: packets ?? 0, lastRejectedSource: refused, isFixed: true };
    if (this.wanted && source === this.wanted.source) {
      const { link } = this.wanted;
      this.wanted = null;
      this.router.setLink(link).catch((error: unknown) => {
        addLog("warn", "Live View: could not load the code that reads the stream", {
          error: (error as Error)?.message ?? String(error),
        });
      });
    }
  }

  /** The sender that the bridge refuses, for the message that explains the silence. */
  async readDiagnostics(): Promise<SenderFilterDiagnostics | null> {
    return this.refused;
  }

  get soundStats(): WifiSoundStats | null {
    return this.router.soundStats;
  }

  forgetSound(): void {
    this.router.forgetSound();
  }

  onStateChange(handler: (state: StreamConnectionState) => void): void {
    this.stateHandler = handler;
    handler("connecting");
  }

  close(): void {
    this.router.close();
    try {
      this.socket.close();
    } catch (error) {
      addLog("debug", "Stream receiver socket already closed", {
        error: (error as Error)?.message ?? String(error),
      });
    }
  }
}

/** Native receiver: binds a UDP port through the StreamUdp plugin and forwards datagrams. */
export class NativeUdpStreamReceiver implements StreamReceiver {
  private datagramHandler: DatagramHandler | null = null;
  private frameHandler: FrameHandler | null = null;
  /** The plugin unpacks sound itself, and pictures while it assembles them, so this only sees the rest. */
  private readonly router: StreamLinkRouter;
  private static readonly EMPTY = new Uint8Array(0);
  private readonly frameDelta = new VideoFrameDeltaDecoder();
  private stateHandler: ((state: StreamConnectionState) => void) | null = null;
  destination = "";
  private closed = false;
  private readonly name: StreamName;
  private readonly assemble: boolean;
  private readonly listeners: Promise<PluginListenerHandle | undefined>[] = [];
  private readonly readyPromise: Promise<void>;
  /** Binds a unicast socket in place of the one before, or null without an own address. */
  private bindOther: (() => Promise<void>) | null = null;
  /** The address that the C64 has named, which the plugin holds on to. */
  private source: string | null = null;

  constructor(options: StreamReceiverOptions) {
    this.name = options.name;
    const port = options.port ?? defaultPortFor(options.name);
    // Demo Mode's mock stream server sends to loopback and never joins a multicast group (see
    // demoLoopback's doc comment) — binding a plain unicast socket needs no network interface.
    const multicastGroup = options.demoLoopback ? undefined : MULTICAST_GROUP[options.name];
    const unicastHost = options.demoLoopback ? null : (options.unicastHost ?? null);
    // Native frame assembly is a video-only fast path; audio stays per-packet (~250/s is cheap).
    this.assemble = options.name === "video" && (options.nativeVideoAssembly ?? true);
    // Destination is the multicast group, or loopback in Demo Mode (known up front either way).
    this.destination =
      options.destination ??
      (options.demoLoopback ? `${DEMO_LOOPBACK_HOST}:${port}` : multicastDestination(options.name, port));
    this.router = new StreamLinkRouter(this.name, {
      onDatagram: (data, arrivalMs) => this.datagramHandler?.(data, arrivalMs),
      onFrame: (...picture) => this.frameHandler?.(...picture, true),
      onPalette: showPaletteOfDevice,
    });
    // Always listen for per-packet datagrams (audio, and the video fallback when assembly is off).
    this.listeners.push(
      this.trackListener(
        "datagram",
        StreamUdp.addListener("datagram", (event) => {
          if (event.name !== this.name) return;
          // Prefer the native wire-arrival stamp; fall back for pre-timestamp plugin builds.
          const arrivalMs = typeof event.t === "number" ? event.t : nowMs();
          // The plugin has unpacked the sound of either link already.
          if (this.name === "audio") this.datagramHandler?.(base64ToBytes(event.data), arrivalMs);
          else this.router.route(base64ToBytes(event.data), arrivalMs);
        }),
      ),
    );
    // In assembly mode the plugin emits whole frames instead — one bridge hop per frame, not per packet.
    if (this.assemble) {
      this.listeners.push(
        this.trackListener(
          "videoframe",
          StreamUdp.addListener("videoframe", (event) => {
            if (event.name !== this.name) return;
            // Decimated frames (present=false) carry no payload. A presented one is rebuilt even with no
            // handler yet, so the next span applies to the frame the native side last sent.
            const frame = event.present === false ? null : this.rebuildFrame(event);
            this.frameHandler?.(
              frame ?? NativeUdpStreamReceiver.EMPTY,
              event.height,
              typeof event.t === "number" ? event.t : nowMs(),
              event.dropped ?? 0,
              event.lost ?? 0,
              frame !== null,
            );
          }),
        ),
      );
    }
    this.readyPromise = this.resolveUnicastAddress(unicastHost)
      .then((address) => {
        const wanted = address ? (options.unicastPort ?? port) : port;
        const bind = (at: number) =>
          StreamUdp.bind({
            name: this.name,
            port: at,
            group: address ? undefined : multicastGroup,
            assemble: this.assemble,
            source: options.expectedSource ?? undefined,
          }).then((bound) => {
            if (address) this.destination = `${address}:${at || bound.port}`;
          });
        const { nextUnicastPort } = options;
        if (address && nextUnicastPort) this.bindOther = () => bind(nextUnicastPort());
        // A port that another app has taken must not cost the stream, so the system chooses a free one.
        return bind(wanted).catch((error: unknown) => {
          if (!address || !options.unicastPort) throw error;
          return bind(0);
        });
      })
      .then(() => {
        if (!this.closed) this.stateHandler?.("open");
      })
      .catch((error) => {
        this.stateHandler?.("error");
        addLog("warn", "Native UDP stream bind failed", { error: (error as Error)?.message ?? String(error) });
        // Rethrow: audioMirrorController/videoMirrorController await ready() inside a
        // try/catch specifically to avoid telling the device to stream into a socket
        // that was never bound (HARD25-004). A resolved readyPromise here would let
        // that happen silently, with only this warn log to show for it.
        throw error;
      });
  }

  async takeOtherPort(): Promise<string | null> {
    if (!this.bindOther) return null;
    await this.bindOther();
    return this.destination;
  }

  /** This phone's address toward the Ultimate, or null to use the multicast group instead. */
  private async resolveUnicastAddress(host: string | null): Promise<string | null> {
    if (!host) return null;
    try {
      const prepared = await StreamUdp.prepareUnicast({ host });
      if (!prepared.reachable) {
        addLog("warn", "The Ultimate did not answer an ICMP echo before a unicast stream was requested", { host });
      }
      return prepared.address;
    } catch (error) {
      addLog("warn", "Could not prepare a unicast stream; using the multicast group", {
        host,
        error: (error as Error)?.message ?? String(error),
      });
      return null;
    }
  }

  ready(): Promise<void> {
    return this.readyPromise;
  }

  private rebuildFrame(event: StreamUdpVideoFrameEvent): Uint8Array | null {
    try {
      return this.frameDelta.apply(event);
    } catch (error) {
      addLog("warn", "Live View dropped a video frame it could not rebuild", {
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
      return null;
    }
  }

  onDatagram(handler: DatagramHandler): void {
    this.datagramHandler = handler;
  }

  onFrame(handler: FrameHandler): void {
    this.frameHandler = handler;
  }

  async setLink(link: StreamLink | null, source?: string): Promise<void> {
    this.source = source ?? null;
    await StreamUdp.setStreamLink({ name: this.name, link: link ?? undefined, source });
    if (this.name === "video") await this.router.setLink(link);
  }

  /**
   * Push the keep-fraction to the native assembler (video only) so it decimates before encoding.
   * Returns whether the NATIVE path will actually decimate: false when native assembly is off (the
   * escape hatch), so the caller keeps JS-side decimation enabled instead of assuming the native
   * side handled it — otherwise Auto/50%/25% would silently render every frame.
   */
  setNativeCadence(fraction: number, onNativeFailure?: () => void): boolean {
    if (!this.assemble) return false;
    const permille = Math.max(0, Math.min(1000, Math.round(fraction * 1000)));
    void StreamUdp.setKeepFraction({ name: this.name, permille }).catch((error) => {
      addLog("warn", "Native keep-fraction set failed; decimating in JS instead", {
        permille,
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
      onNativeFailure?.();
    });
    return true;
  }

  onStateChange(handler: (state: StreamConnectionState) => void): void {
    this.stateHandler = handler;
    handler("connecting");
  }

  /**
   * Read the plugin's sender-filter counters. Null when the plugin cannot answer — a diagnosis that
   * cannot be made must not replace the plain "stopped arriving" message with an error of its own.
   */
  async readDiagnostics(): Promise<SenderFilterDiagnostics | null> {
    try {
      const diagnostics = await StreamUdp.readStreamDiagnostics({ name: this.name });
      return this.source ? { ...diagnostics, isFixed: true } : diagnostics;
    } catch (error) {
      addLog("debug", "Native stream diagnostics read failed", {
        name: this.name,
        error: (error as Error)?.message ?? String(error),
      });
      return null;
    }
  }

  /** Retarget the sender filter on the bound socket (the mismatch recovery). */
  async setExpectedSource(host: string | null): Promise<void> {
    await StreamUdp.setExpectedSource({ name: this.name, host });
  }

  /**
   * A registration that rejects — the plugin is missing on this platform — would otherwise be an
   * unhandled rejection, because the only `.catch` used to be added later in `close()`. Resolve to
   * `undefined` instead so the reason is logged once and `close()` has nothing to remove.
   */
  private trackListener(
    event: string,
    registration: Promise<PluginListenerHandle>,
  ): Promise<PluginListenerHandle | undefined> {
    return registration.catch((error: unknown) => {
      addLog("warn", "Stream receiver: registering a native listener failed", {
        name: this.name,
        event,
        error: (error as Error)?.message ?? String(error),
      });
      return undefined;
    });
  }

  close(): void {
    this.closed = true;
    this.router.close();
    // Logged, not swallowed. A close that fails leaves the native socket bound to the multicast
    // group, so the next start binds a second one; with nothing recorded, the only evidence is a
    // stream that behaves oddly some time later.
    void StreamUdp.close({ name: this.name }).catch((error: unknown) => {
      addLog("warn", "Stream receiver: closing the native UDP socket failed", {
        name: this.name,
        error: (error as Error)?.message ?? String(error),
      });
    });
    for (const listener of this.listeners) {
      void listener
        .then((handle) => handle?.remove())
        .catch((error: unknown) => {
          addLog("warn", "Stream receiver: removing a native listener failed", {
            name: this.name,
            error: (error as Error)?.message ?? String(error),
          });
        });
    }
    if (this.stateHandler) this.stateHandler("closed");
  }
}

/** Unavailable-transport fallback (e.g. a platform with neither bridge nor UDP plugin). */
export class UnsupportedStreamReceiver implements StreamReceiver {
  readonly destination = "";
  onDatagram(): void {}
  onStateChange(handler: (state: StreamConnectionState) => void): void {
    handler("error");
  }
  close(): void {}
}

const deriveBridgeUrl = (): string => {
  if (typeof location === "undefined") return "ws://localhost:8788";
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}`;
};

const defaultSocketFactory = (url: string): WebSocketLike => {
  if (typeof WebSocket === "undefined") throw new Error("WebSocket unavailable");
  return new WebSocket(url) as unknown as WebSocketLike;
};

/**
 * Whether this platform can receive a stream at all. Native needs the StreamUdp plugin, which is
 * registered on Android only; web/Docker uses the server's UDP -> WebSocket bridge. iOS has
 * neither, so the UI that offers Live View has to ask this rather than assume "native means yes"
 * (HARD27-002).
 */
export const hasStreamTransport = (): boolean =>
  isNativePlatform() ? Capacitor.isPluginAvailable("StreamUdp") : typeof WebSocket !== "undefined";

/**
 * Resolve a receiver for the platform: native binds a UDP socket via the StreamUdp plugin;
 * web/Docker consumes the server's UDP -> WebSocket bridge (a caller may inject a
 * socketFactory for tests). Either falls back to an unsupported receiver on construction error.
 */
export const createStreamReceiver = (options: StreamReceiverOptions): StreamReceiver => {
  // The fallback is deliberate — a platform without a transport should degrade rather than throw
  // into the caller — but the REASON has to survive it. Without this, Live View reported "error"
  // with nothing anywhere saying which constructor failed or why, which is the whole diagnosis.
  const unsupported = (transport: string, error: unknown): StreamReceiver => {
    addLog("warn", "Stream receiver unavailable; falling back to the unsupported transport", {
      name: options.name,
      transport,
      error: (error as Error)?.message ?? String(error),
    });
    return new UnsupportedStreamReceiver();
  };
  if (isNativePlatform()) {
    // "Native" is not the capability — the StreamUdp plugin is. It is registered on Android only,
    // so on iOS this used to build a receiver whose every plugin call rejects: two unhandled
    // rejections plus a generic "could not start streaming" instead of a deliberate degradation.
    if (!Capacitor.isPluginAvailable("StreamUdp")) {
      return unsupported("native-udp", new Error("The StreamUdp plugin is not available on this platform"));
    }
    try {
      return new NativeUdpStreamReceiver(options);
    } catch (error) {
      return unsupported("native-udp", error);
    }
  }
  try {
    return new WebSocketStreamReceiver(options);
  } catch (error) {
    return unsupported("websocket-bridge", error);
  }
};
