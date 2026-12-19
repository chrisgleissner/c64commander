/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { createElement } from "react";
import { __clearToastStateForTests, reducer, useToast } from "@/hooks/use-toast";
import { saveNotificationVisibility } from "@/lib/config/appSettings";

beforeEach(() => {
  // Allow all toast variants so hook-level tests are not filtered by visibility setting.
  __clearToastStateForTests();
  localStorage.clear();
  saveNotificationVisibility("all");
});

describe("toast reducer", () => {
  it("keeps a live error waiting behind a newer notice, newest first", () => {
    const stateWithError = {
      toasts: [{ id: "err-1", variant: "destructive" as const, open: true }],
    };
    const addNotice = {
      type: "ADD_TOAST" as const,
      toast: { id: "notice-1", open: true },
    };

    const result = reducer(stateWithError, addNotice);

    expect(result.toasts.map((toast) => toast.id)).toEqual(["notice-1", "err-1"]);
  });

  it("drops a notice without an action when a newer toast covers it, and runs its dismiss side effect", () => {
    const onToastDismiss = vi.fn();
    const stateWithNotice = { toasts: [{ id: "notice-1", open: true, onToastDismiss }] };
    const addError = {
      type: "ADD_TOAST" as const,
      toast: { id: "err-1", variant: "destructive" as const, open: true },
    };

    const result = reducer(stateWithNotice, addError);

    expect(result.toasts.map((toast) => toast.id)).toEqual(["err-1"]);
    expect(onToastDismiss).toHaveBeenCalledTimes(1);
  });

  it("keeps a covered toast that has an action, because dropping it would take the action away unused", () => {
    const withAction = { id: "undo", open: true, action: createElement("button") as never };

    const result = reducer({ toasts: [withAction] }, { type: "ADD_TOAST", toast: { id: "next", open: true } });

    expect(result.toasts.map((toast) => toast.id)).toEqual(["next", "undo"]);
  });

  it("keeps an Undo and an error waiting behind a newer notice, the error first", () => {
    const state = {
      toasts: [
        { id: "undo", open: true, action: createElement("button") as never },
        { id: "err", variant: "destructive" as const, open: true },
      ],
    };

    const result = reducer(state, { type: "ADD_TOAST", toast: { id: "next", open: true } });

    expect(result.toasts.map((toast) => toast.id)).toEqual(["next", "err", "undo"]);
  });

  it("keeps an Undo that waits behind an error when a notice and then a second notice arrive", () => {
    const undo = { id: "undo", open: true, action: createElement("button") as never };
    const withError = reducer(
      { toasts: [undo] },
      { type: "ADD_TOAST", toast: { id: "err", variant: "destructive", open: true } },
    );

    const afterNotices = ["notice-1", "notice-2"].reduce(
      (state, id) => reducer(state, { type: "ADD_TOAST", toast: { id, open: true } }),
      withError,
    );

    expect(withError.toasts.map((toast) => toast.id)).toEqual(["err", "undo"]);
    expect(afterNotices.toasts.map((toast) => toast.id)).toEqual(["notice-2", "err", "undo"]);
  });

  it("keeps only one waiting toast behind a newer toast that itself stays, an error before an action", () => {
    const state = {
      toasts: [
        { id: "undo", open: true, action: createElement("button") as never },
        { id: "err", variant: "destructive" as const, open: true },
      ],
    };

    const result = reducer(state, { type: "ADD_TOAST", toast: { id: "next-err", variant: "destructive", open: true } });

    expect(result.toasts.map((toast) => toast.id)).toEqual(["next-err", "err"]);
  });

  it("S3 error evicts a dismissed S3 error (second failure replaces first)", () => {
    const stateWithDismissed = {
      toasts: [{ id: "err-1", variant: "destructive" as const, open: false }],
    };
    const addNewError = {
      type: "ADD_TOAST" as const,
      toast: { id: "err-2", variant: "destructive" as const, open: true },
    };

    const result = reducer(stateWithDismissed, addNewError);

    expect(result.toasts).toHaveLength(1);
    expect(result.toasts[0].id).toBe("err-2");
  });

  it("invokes onToastDismiss for a toast dropped by limitToasts, not just an explicit DISMISS_TOAST (HARD9-055)", () => {
    const evictedDismiss = vi.fn();
    const keptError = { id: "e1", variant: "destructive" as const, open: true };
    const state = {
      toasts: [keptError, { id: "e2", variant: "destructive" as const, open: true, onToastDismiss: evictedDismiss }],
    };

    const result = reducer(state, { type: "ADD_TOAST", toast: { id: "e3", variant: "destructive", open: true } });

    // Only the newest error waits behind the new error; the older error is dropped without ever
    // being dismissed, so only the eviction can run its dismiss side effect.
    expect(result.toasts.map((toast) => toast.id)).toEqual(["e3", "e1"]);
    expect(evictedDismiss).toHaveBeenCalledTimes(1);
  });

  it("adds, updates, dismisses, and removes toasts", () => {
    const initial = { toasts: [] };
    const added = reducer(initial, {
      type: "ADD_TOAST",
      toast: { id: "1", title: "Hello", open: true },
    });
    expect(added.toasts).toHaveLength(1);

    const updated = reducer(added, {
      type: "UPDATE_TOAST",
      toast: { id: "1", description: "Updated" },
    });
    expect(updated.toasts[0].description).toBe("Updated");

    const dismissed = reducer(updated, { type: "DISMISS_TOAST", toastId: "1" });
    expect(dismissed.toasts[0].open).toBe(false);

    const removed = reducer(dismissed, { type: "REMOVE_TOAST", toastId: "1" });
    expect(removed.toasts).toHaveLength(0);
  });

  it("dismisses all toasts without id", () => {
    const state = {
      toasts: [
        { id: "1", title: "One", open: true },
        { id: "2", title: "Two", open: true },
      ],
    };
    const dismissed = reducer(state, { type: "DISMISS_TOAST" });
    expect(dismissed.toasts.every((toast) => !toast.open)).toBe(true);
  });
});

describe("useToast", () => {
  it("creates and updates a toast", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());

    act(() => {
      const handle = result.current.toast({ title: "Hello" });
      handle.update({
        title: "Updated",
        description: "Changed",
        id: handle.id,
        open: true,
      });
    });

    expect(result.current.toasts).toHaveLength(1);
    expect(result.current.toasts[0].title).toBe("Updated");

    act(() => {
      result.current.dismiss();
      vi.advanceTimersByTime(1000000);
    });

    vi.useRealTimers();
  });

  it("dismisses a toast", () => {
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({ title: "Temporary" });
    });

    const toastId = result.current.toasts[0].id;
    act(() => {
      result.current.dismiss(toastId);
    });

    expect(result.current.toasts[0].open).toBe(false);
  });

  it("runs the internal dismiss callback when a toast is dismissed", () => {
    const onToastDismiss = vi.fn();
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({ title: "Temporary", onToastDismiss });
    });

    const toastId = result.current.toasts[0].id;
    act(() => {
      result.current.dismiss(toastId);
    });

    expect(onToastDismiss).toHaveBeenCalledTimes(1);
  });

  it("removes all toasts when REMOVE_TOAST is dispatched without a toastId", () => {
    const state = {
      toasts: [
        { id: "1", title: "One", open: false },
        { id: "2", title: "Two", open: false },
      ],
    };
    const cleared = reducer(state, { type: "REMOVE_TOAST" });
    expect(cleared.toasts).toHaveLength(0);
  });

  it("auto-removes a toast after the remove delay elapses", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({ title: "Auto-remove" });
    });

    expect(result.current.toasts).toHaveLength(1);
    const toastId = result.current.toasts[0].id;

    act(() => {
      result.current.dismiss(toastId);
      vi.runAllTimers();
    });

    expect(result.current.toasts).toHaveLength(0);
    vi.useRealTimers();
  });

  it("closing via onOpenChange dismisses the toast", () => {
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({ title: "Closeable" });
    });

    const onOpenChange = result.current.toasts[0].onOpenChange!;
    act(() => {
      onOpenChange(false);
    });

    expect(result.current.toasts[0].open).toBe(false);
  });

  it("leaves the time of a notice to the Toaster, so no timer here can cut a 10 s duration short", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({ title: "Saved" });
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(result.current.toasts[0].open).toBe(true);
    vi.useRealTimers();
  });

  it("does not auto-dismiss a destructive error toast (ERROR_POLICY §4)", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({ title: "Failed", variant: "destructive" });
    });

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(result.current.toasts[0].open).toBe(true);
    vi.useRealTimers();
  });

  it("draws a waiting error again once the newer notice is dismissed", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useToast());

    act(() => {
      result.current.toast({ title: "Failed", variant: "destructive" });
    });
    let noticeId = "";
    act(() => {
      noticeId = result.current.toast({ title: "Saved" }).id;
    });
    expect(result.current.toasts.map((toast) => toast.title)).toEqual(["Saved", "Failed"]);

    act(() => {
      result.current.dismiss(noticeId);
      vi.advanceTimersByTime(1_000);
    });

    expect(result.current.toasts.map((toast) => toast.title)).toEqual(["Failed"]);
    expect(result.current.toasts[0].open).toBe(true);
    vi.useRealTimers();
  });
});
