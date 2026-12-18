/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const lifecycle = vi.hoisted(() => ({ state: "foreground" as "foreground" | "background" }));

vi.mock("@/lib/appLifecycle", () => ({ getLifecycleState: () => lifecycle.state }));
vi.mock("@/lib/logging", () => ({ addLog: vi.fn() }));

import { useForegroundBudget } from "@/hooks/useForegroundBudget";

const BUDGET_MS = 1_000;

describe("useForegroundBudget", () => {
  let restartFromOutside: () => void;
  const unsubscribe = vi.fn();
  const subscribeRestart = (restart: () => void) => {
    restartFromOutside = restart;
    return unsubscribe;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    lifecycle.state = "foreground";
    unsubscribe.mockClear();
  });

  afterEach(() => vi.useRealTimers());

  it("reports the budget used up once the app has been in the foreground that long", () => {
    const { result } = renderHook(() => useForegroundBudget(true, BUDGET_MS, subscribeRestart));

    act(() => void vi.advanceTimersByTime(BUDGET_MS - 1));
    expect(result.current).toBe(false);

    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it("does not count time while the app is in the background, also when a restart arrives then", () => {
    const { result } = renderHook(() => useForegroundBudget(true, BUDGET_MS, subscribeRestart));
    lifecycle.state = "background";
    act(() => document.dispatchEvent(new Event("visibilitychange")));

    act(() => restartFromOutside());
    act(() => void vi.advanceTimersByTime(BUDGET_MS * 5));

    expect(result.current).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("counts again from the start when the app returns to the foreground", () => {
    const { result } = renderHook(() => useForegroundBudget(true, BUDGET_MS, subscribeRestart));
    lifecycle.state = "background";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    act(() => void vi.advanceTimersByTime(BUDGET_MS * 5));

    lifecycle.state = "foreground";
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    act(() => void vi.advanceTimersByTime(BUDGET_MS - 1));
    expect(result.current).toBe(false);

    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it("gives a budget that was used up another one when the subscribed restart fires", () => {
    const { result } = renderHook(() => useForegroundBudget(true, BUDGET_MS, subscribeRestart));
    act(() => void vi.advanceTimersByTime(BUDGET_MS));
    expect(result.current).toBe(true);

    act(() => restartFromOutside());

    expect(result.current).toBe(false);
    act(() => void vi.advanceTimersByTime(BUDGET_MS));
    expect(result.current).toBe(true);
  });

  it("counts nothing while disabled and leaves no timer or subscription behind after it ends", () => {
    const disabled = renderHook(() => useForegroundBudget(false, BUDGET_MS, subscribeRestart));
    expect(vi.getTimerCount()).toBe(0);
    disabled.unmount();

    const enabled = renderHook(() => useForegroundBudget(true, BUDGET_MS, subscribeRestart));
    expect(vi.getTimerCount()).toBe(1);
    enabled.unmount();

    expect(vi.getTimerCount()).toBe(0);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
