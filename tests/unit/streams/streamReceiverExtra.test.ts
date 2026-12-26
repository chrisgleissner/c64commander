/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketStreamReceiver, createStreamReceiver, type WebSocketLike } from "@/lib/streams/streamReceiver";
import { addLog } from "@/lib/logging";
import { AudioMirrorPlayer } from "@/lib/streams/audioPlayer";

class MockSocket implements WebSocketLike {
  binaryType = "";
  onopen: ((e?: unknown) => void) | null = null;
  onclose: ((e?: unknown) => void) | null = null;
  onerror: ((e?: unknown) => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  closed = false;
  readonly sent: string[] = [];
  constructor(readonly url: string) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

describe("streamReceiver — bridge derivation & socket factory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("derives the bridge URL from location when none is given", () => {
    let socket: MockSocket | null = null;
    const receiver = new WebSocketStreamReceiver({
      name: "video",
      socketFactory: (url) => (socket = new MockSocket(url)),
    });
    // jsdom location.host is present; ws:// (http) proto
    expect(socket!.url).toMatch(/^ws:\/\/.+\/streams\/video$/);
    expect(receiver.destination).toMatch(/:11000$/);
  });

  it("tells the device to stream to the multicast group at the configured port", () => {
    const video = new WebSocketStreamReceiver({
      name: "video",
      bridgeUrl: "ws://host:8788",
      port: 21000,
      socketFactory: (url) => new MockSocket(url),
    });
    expect(video.destination).toBe("239.0.1.64:21000");
    const audioDefault = new WebSocketStreamReceiver({
      name: "audio",
      bridgeUrl: "ws://host:8788",
      socketFactory: (url) => new MockSocket(url),
    });
    expect(audioDefault.destination).toBe("239.0.1.65:11001");
  });

  it("uses the multicast destination regardless of the bridge URL", () => {
    const receiver = new WebSocketStreamReceiver({
      name: "audio",
      bridgeUrl: "::not-a-url::",
      socketFactory: (url) => new MockSocket(url),
    });
    expect(receiver.destination).toBe("239.0.1.65:11001");
  });

  it("names the sender of a Wi-Fi stream to the bridge, as soon as that is connected", async () => {
    let socket: MockSocket | null = null;
    const receiver = new WebSocketStreamReceiver({
      name: "audio",
      bridgeUrl: "ws://h:1",
      socketFactory: (url) => (socket = new MockSocket(url)),
    });
    await receiver.setLink("wifi");
    await receiver.setExpectedSource("192.0.2.7");
    expect(socket!.sent).toEqual([]);
    socket!.onopen?.();
    expect(socket!.sent).toEqual(['{"source":"192.0.2.7"}']);
    await receiver.setLink("ethernet");
    await receiver.setLink("wifi");
    await receiver.setExpectedSource("192.0.2.8");
    expect(socket!.sent.slice(1)).toEqual(['{"source":null}', '{"source":"192.0.2.8"}']);
    socket!.onclose?.();
    await receiver.setExpectedSource("192.0.2.9");
    expect(socket!.sent).toHaveLength(3);
    receiver.close();
  });

  it("forwards typed-array datagrams too", async () => {
    let socket: MockSocket | null = null;
    const receiver = new WebSocketStreamReceiver({
      name: "audio",
      bridgeUrl: "ws://h:1",
      socketFactory: (url) => (socket = new MockSocket(url)),
    });
    const received: Uint8Array[] = [];
    receiver.onDatagram((b) => received.push(b));
    // a Uint8Array view (ArrayBuffer.isView branch)
    await receiver.setLink("ethernet");
    socket!.onmessage?.({ data: new Uint16Array(385).fill(0x7f01) });
    expect(received[0][0]).toBe(0x01);
    // a raw Uint8Array
    socket!.onmessage?.({ data: new Uint8Array(770).fill(99) });
    expect(received[1]).toEqual(new Uint8Array(770).fill(99));
    // an unsupported payload is ignored
    socket!.onmessage?.({ data: "nope" });
    expect(received).toHaveLength(2);
  });

  it("default socket factory throws when WebSocket is unavailable, yielding an unsupported receiver", () => {
    vi.stubGlobal("WebSocket", undefined);
    const receiver = createStreamReceiver({ name: "audio" });
    // Unsupported: destination is empty and state is error
    expect(receiver.destination).toBe("");
  });

  it("says WHY it fell back to the unsupported transport", () => {
    // The fallback is deliberate, but swallowing the construction error left Live View reporting
    // "error" with nothing anywhere naming which transport failed or why — which is the diagnosis.
    const logged = vi.mocked(addLog);
    logged.mockClear();
    vi.stubGlobal("WebSocket", undefined);

    createStreamReceiver({ name: "audio" });

    const fallback = logged.mock.calls.find(([, message]) => /unsupported transport/i.test(String(message)));
    expect(fallback).toBeDefined();
    expect(fallback?.[0]).toBe("warn");
    expect(fallback?.[2]).toMatchObject({ name: "audio", transport: "websocket-bridge" });
    expect(String((fallback?.[2] as { error?: unknown })?.error ?? "")).toMatch(/WebSocket unavailable/i);
  });
});

describe("audioPlayer — default factory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("start() returns false when no AudioContext is available", async () => {
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", undefined);
    const player = new AudioMirrorPlayer();
    await expect(player.start()).resolves.toBe(false);
  });

  it("stop() before start() is a no-op", async () => {
    const player = new AudioMirrorPlayer();
    await expect(player.stop()).resolves.toBeUndefined();
    expect(player.scheduledChunks).toBe(0);
  });
});
