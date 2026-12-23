/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { startTransition, Suspense, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { mountAllWaiting, setProgressiveMountEnabled, useProgressiveMount } from "@/lib/ui/progressiveMount";
import { requestSectionOpen } from "@/lib/ui/collapsibleSectionStore";

/** `top` is where the card starts, in px; the test viewport is 768 px tall. */
const Card = ({
  id,
  wanted,
  top = 5000,
  rememberedHeight,
  attachAnchor = true,
}: {
  id: string;
  wanted: boolean;
  top?: number;
  rememberedHeight?: number;
  attachAnchor?: boolean;
}) => {
  const anchor = useRef<HTMLElement | null>(null);
  const mounted = useProgressiveMount({ scope: "test", id }, wanted, anchor, rememberedHeight);
  return (
    <section ref={attachAnchor ? anchor : undefined} data-top={top} data-section-scope="test" data-section-id={id}>
      {wanted && mounted ? <div data-testid={`body-${id}`} /> : <div data-testid={`pending-${id}`} />}
    </section>
  );
};

/** Busy for longer than React's 5 ms time slice, so a transition render yields to the event loop after each card. */
const SlowCard = (props: { id: string; wanted: boolean }) => {
  const end = performance.now() + 8;
  while (performance.now() < end) {
    /* hold the render past React's time slice */
  }
  return <Card {...props} />;
};

const BodiesAtFirstCommit = ({ onCommit, children }: { onCommit: (bodies: number) => void; children: ReactNode }) => {
  const host = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    onCommit(host.current?.querySelectorAll('[data-testid^="body-"]').length ?? -1);
  }, [onCommit]);
  return <div ref={host}>{children}</div>;
};

const nextPaintAndTask = () =>
  act(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 0));
      }),
  );
/** Runs one frame's callbacks and none of the tasks they queue, so no waiting card is built meanwhile. */
const runOneFrame = () => act(() => void vi.advanceTimersToNextFrame());
const runOneQueuedTask = () => act(() => void vi.advanceTimersToNextTimer());
const nextTask = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

beforeEach(() => {
  setProgressiveMountEnabled(true);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = Number(this.getAttribute("data-top") ?? 0);
    return { top, bottom: top + 100 } as DOMRect;
  });
});
/** The queue is shared by the whole module: a build task left over from one test would build the next test's cards. */
const finishQueuedBuilds = async () => {
  cleanup();
  if (vi.isFakeTimers()) vi.runAllTimers();
  vi.useRealTimers();
  await nextPaintAndTask();
};
afterEach(async () => {
  await finishQueuedBuilds();
  setProgressiveMountEnabled(false);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useProgressiveMount", () => {
  it("does not spend the first two immediate mounts on measured cards outside the viewport", async () => {
    render(
      <>
        <Card id="a" wanted rememberedHeight={400} />
        <Card id="b" wanted rememberedHeight={400} />
        <Card id="c" wanted top={300} rememberedHeight={400} />
      </>,
    );
    await nextPaintAndTask();
    expect(screen.getByTestId("pending-a")).toBeInTheDocument();
    expect(screen.getByTestId("pending-b")).toBeInTheDocument();
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
  });

  it("leaves measured offscreen bodies unmounted after idle tasks and mounts them before scrolling into view", async () => {
    render(
      <>
        <Card id="a" wanted />
        <Card id="b" wanted />
        <Card id="c" wanted rememberedHeight={400} />
      </>,
    );
    await nextPaintAndTask();
    await nextTask();
    expect(screen.getByTestId("pending-c")).toBeInTheDocument();
    screen.getByTestId("pending-c").parentElement!.setAttribute("data-top", "300");
    await act(async () => {
      document.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
  });

  it("does not build measured bodies above the restored viewport", async () => {
    render(
      <>
        <Card id="a" wanted />
        <Card id="b" wanted />
        <Card id="c" wanted top={-5000} rememberedHeight={400} />
      </>,
    );
    await nextPaintAndTask();
    expect(screen.getByTestId("pending-c")).toBeInTheDocument();
    act(() => {
      expect(mountAllWaiting()).toBe(true);
    });
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
    expect(mountAllWaiting()).toBe(false);
  });

  it("builds an explicitly requested measured section while it is still offscreen", async () => {
    render(
      <>
        <Card id="a" wanted />
        <Card id="b" wanted />
        <Card id="c" wanted rememberedHeight={400} />
      </>,
    );
    await nextPaintAndTask();
    act(() => requestSectionOpen("other", "c"));
    expect(screen.getByTestId("pending-c")).toBeInTheDocument();
    act(() => requestSectionOpen("test", "c"));
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
  });

  it("mounts more measured content immediately when a larger viewport can show it", () => {
    vi.stubGlobal("innerHeight", 4000);
    render(
      <>
        <Card id="a" wanted />
        <Card id="b" wanted />
        <Card id="c" wanted top={3000} rememberedHeight={400} />
      </>,
    );
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
  });

  it("shares viewport observation, ignores distant callbacks, and commits a newly nearby body synchronously", () => {
    let intersected: () => void = () => undefined;
    const observe = vi.fn();
    const unobserve = vi.fn();
    const disconnect = vi.fn();
    const constructed = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: () => void) {
          constructed();
          intersected = callback;
        }
        observe = observe;
        unobserve = unobserve;
        disconnect = disconnect;
      },
    );
    const view = render(
      <>
        {["a", "b", "c"].map((id) => (
          <Card key={id} id={id} wanted rememberedHeight={400} />
        ))}
      </>,
    );
    expect(constructed).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledTimes(3);
    act(() => intersected());
    expect(screen.getByTestId("pending-c")).toBeInTheDocument();
    const card = screen.getByTestId("pending-c").parentElement!;
    card.setAttribute("data-top", "300");
    act(() => intersected());
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
    expect(screen.getByTestId("pending-a")).toBeInTheDocument();
    expect(unobserve).toHaveBeenCalledWith(card);
    view.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    act(() => intersected());
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("mounts reserved bodies before the next paint when a resize brings them into view", async () => {
    render(
      <>
        {["a", "b", "c"].map((id) => (
          <Card key={id} id={id} wanted rememberedHeight={400} />
        ))}
      </>,
    );
    expect(screen.getByTestId("pending-c")).toBeInTheDocument();
    vi.stubGlobal("innerHeight", 4000);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(screen.getByTestId("body-a")).toBeInTheDocument();
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
  });

  it("discards an unknown-body drain after its page has unmounted", async () => {
    const view = render(
      <>
        {["a", "b", "c"].map((id) => (
          <Card key={id} id={id} wanted />
        ))}
      </>,
    );
    expect(screen.getByTestId("pending-c")).toBeInTheDocument();
    view.unmount();
    await nextPaintAndTask();
    expect(screen.queryByTestId("body-c")).not.toBeInTheDocument();
    expect(mountAllWaiting()).toBe(false);
  });

  it("finishes unknown bodies without draining a neighbouring reserved body", async () => {
    render(
      <>
        <Card id="reserved" wanted rememberedHeight={400} />
        <Card id="a" wanted />
        <Card id="b" wanted />
        <Card id="unknown" wanted />
      </>,
    );
    await nextPaintAndTask();
    await nextTask();
    expect(screen.getByTestId("body-unknown")).toBeInTheDocument();
    expect(screen.getByTestId("pending-reserved")).toBeInTheDocument();
    act(() => requestSectionOpen("test", "reserved"));
    expect(screen.getByTestId("body-reserved")).toBeInTheDocument();
  });

  it("can finish a body whose host ref is absent without consuming a scoped request for another card", async () => {
    const view = render(
      <>
        <Card id="a" wanted />
        <Card id="b" wanted />
        <Card id="unanchored" wanted attachAnchor={false} />
        <Card id="reserved" wanted rememberedHeight={400} />
      </>,
    );
    act(() => requestSectionOpen("test", "reserved"));
    expect(screen.getByTestId("pending-unanchored")).toBeInTheDocument();
    expect(screen.getByTestId("body-reserved")).toBeInTheDocument();
    await nextPaintAndTask();
    expect(screen.getByTestId("body-unanchored")).toBeInTheDocument();
    view.unmount();
    expect(mountAllWaiting()).toBe(false);
  });

  it("mounts the first two open cards at once and the rest one per task after the first paint", () => {
    vi.useFakeTimers();
    render(
      <>
        {["a", "b", "c", "d"].map((id) => (
          <Card key={id} id={id} wanted />
        ))}
      </>,
    );
    expect(screen.getByTestId("body-a")).toBeInTheDocument();
    expect(screen.getByTestId("body-b")).toBeInTheDocument();
    expect(screen.getByTestId("pending-c")).toBeInTheDocument();
    expect(screen.getByTestId("pending-d")).toBeInTheDocument();

    runOneFrame();
    expect(screen.getByTestId("pending-c")).toBeInTheDocument();

    runOneQueuedTask();
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
    expect(screen.getByTestId("pending-d")).toBeInTheDocument();

    runOneQueuedTask();
    expect(screen.getByTestId("body-d")).toBeInTheDocument();
  });

  it("builds only two offscreen bodies in a first render that React time-slices across several tasks", async () => {
    const reactGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
    reactGlobal.IS_REACT_ACT_ENVIRONMENT = false;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const committed = new Promise<number>((resolve) => {
        startTransition(() =>
          root.render(
            <BodiesAtFirstCommit onCommit={resolve}>
              {["a", "b", "c", "d", "e", "f"].map((id) => (
                <SlowCard key={id} id={id} wanted />
              ))}
            </BodiesAtFirstCommit>,
          ),
        );
      });
      expect(await committed).toBe(2);
    } finally {
      root.unmount();
      container.remove();
      reactGlobal.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
  });

  it("gives the first two cards their immediate bodies again when React restarts the render that first draws them", async () => {
    const reactGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
    reactGlobal.IS_REACT_ACT_ENVIRONMENT = false;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    let release: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let released = false;
    const SuspendsUntilReleased = () => {
      if (!released) throw pending;
      return null;
    };
    try {
      const committed = new Promise<number>((resolve) => {
        startTransition(() =>
          root.render(
            <Suspense fallback={null}>
              <BodiesAtFirstCommit onCommit={resolve}>
                {["a", "b", "c", "d"].map((id) => (
                  <Card key={id} id={id} wanted />
                ))}
                <SuspendsUntilReleased />
              </BodiesAtFirstCommit>
            </Suspense>,
          ),
        );
        setTimeout(() => {
          released = true;
          release();
        }, 20);
      });
      expect(await committed).toBe(2);
    } finally {
      root.unmount();
      container.remove();
      reactGlobal.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
  });

  it("mounts a card that starts on screen before the first paint, however many came before it", () => {
    render(
      <>
        <Card id="a" wanted top={0} />
        <Card id="b" wanted top={200} />
        <Card id="c" wanted top={400} />
        <Card id="d" wanted top={5000} />
      </>,
    );
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
    expect(screen.getByTestId("pending-d")).toBeInTheDocument();
  });

  it("builds a waiting card at once when a scroll brings it near the screen before its turn", () => {
    vi.useFakeTimers();
    render(
      <>
        {["a", "b", "c", "d", "e", "f"].map((id) => (
          <Card key={id} id={id} wanted />
        ))}
      </>,
    );
    expect(screen.getByTestId("pending-f")).toBeInTheDocument();

    screen.getByTestId("pending-f").parentElement!.setAttribute("data-top", "300");
    document.dispatchEvent(new Event("scroll"));
    runOneFrame();

    expect(screen.getByTestId("body-f")).toBeInTheDocument();
    expect(screen.getByTestId("pending-e")).toBeInTheDocument();
  });

  it("mounts a card opened after the first render at once", async () => {
    const { rerender } = render(
      <>
        <Card id="a" wanted />
        <Card id="b" wanted />
        <Card id="c" wanted={false} />
      </>,
    );
    await nextTask();
    rerender(
      <>
        <Card id="a" wanted />
        <Card id="b" wanted />
        <Card id="c" wanted />
      </>,
    );
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
  });

  it("mounts everything at once when switched off", () => {
    setProgressiveMountEnabled(false);
    render(
      <>
        {["a", "b", "c"].map((id) => (
          <Card key={id} id={id} wanted rememberedHeight={400} />
        ))}
      </>,
    );
    expect(screen.getByTestId("body-c")).toBeInTheDocument();
  });
});
