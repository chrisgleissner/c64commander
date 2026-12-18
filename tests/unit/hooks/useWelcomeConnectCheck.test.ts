/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ state: "OFFLINE_NO_DEMO", discoverConnection: vi.fn(async () => undefined) }));

vi.mock("@/lib/connection/connectionManager", () => ({
  discoverConnection: (...args: unknown[]) => mocks.discoverConnection(...(args as [])),
  getConnectionSnapshot: () => ({ state: mocks.state }),
}));
vi.mock("@/lib/welcome/waitForConnectionAttempt", () => ({ waitForConnectionAttempt: async () => undefined }));

import { useWelcomeConnectCheck } from "@/hooks/useWelcomeConnectCheck";

describe("useWelcomeConnectCheck", () => {
  beforeEach(() => {
    mocks.state = "OFFLINE_NO_DEMO";
    mocks.discoverConnection.mockClear();
  });

  it("keeps the words a check ends with while it reports no answer", async () => {
    const { result } = renderHook(() => useWelcomeConnectCheck());

    await act(async () => {
      await result.current.run(async () => "Nothing answered at 192.0.2.99.");
    });

    expect(result.current.phase).toBe("no-answer");
    expect(result.current.message).toBe("Nothing answered at 192.0.2.99.");
  });

  it("has no words when the check ends with nothing to say, and drops earlier words when it runs again", async () => {
    const { result } = renderHook(() => useWelcomeConnectCheck());
    await act(async () => {
      await result.current.run(async () => "Nothing answered at 192.0.2.99.");
    });

    await act(async () => {
      await result.current.tryAgain();
    });

    expect(result.current.phase).toBe("no-answer");
    expect(result.current.message).toBeNull();
    expect(mocks.discoverConnection).toHaveBeenCalledWith("manual");
  });

  it("is idle once the app is connected", async () => {
    mocks.state = "REAL_CONNECTED";
    const { result } = renderHook(() => useWelcomeConnectCheck());

    await act(async () => {
      await result.current.run(async () => null);
    });

    expect(result.current.phase).toBe("idle");
  });

  it("still says why an address was not saved while the app is connected to another C64", async () => {
    mocks.state = "REAL_CONNECTED";
    const { result } = renderHook(() => useWelcomeConnectCheck());

    await act(async () => {
      await result.current.run(async () => "Nothing answered at 192.0.2.99.");
    });

    expect(result.current.phase).toBe("no-answer");
    expect(result.current.message).toBe("Nothing answered at 192.0.2.99.");
  });

  it("shows nothing from a check that was canceled while it ran", async () => {
    const { result } = renderHook(() => useWelcomeConnectCheck());
    let finish: (reason: string) => void = () => undefined;
    let running: Promise<void> = Promise.resolve();

    act(() => {
      running = result.current.run(() => new Promise<string>((resolve) => (finish = resolve)));
    });
    expect(result.current.phase).toBe("checking");
    act(() => result.current.cancel());
    await act(async () => {
      finish("Nothing answered at 192.0.2.99.");
      await running;
    });

    expect(result.current.phase).toBe("idle");
    expect(result.current.message).toBeNull();
  });

  it("aborts the signal of the check in progress when cancelled, replaced or unmounted", async () => {
    const signals: AbortSignal[] = [];
    const never = (signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<string>(() => undefined);
    };
    const { result, unmount } = renderHook(() => useWelcomeConnectCheck());

    act(() => void result.current.run(never));
    act(() => result.current.cancel());
    act(() => void result.current.run(never));
    act(() => void result.current.run(never));
    unmount();

    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true]);
  });
});
