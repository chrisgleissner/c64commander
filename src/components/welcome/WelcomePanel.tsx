/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useInterstitialActive } from "@/components/ui/interstitial-state";
import { GuidedPanelFooter, type GuidedPanelFooterProps } from "@/components/guided/GuidedPanelFooter";
import { GuidedPanelHeader } from "@/components/guided/GuidedPanelHeader";
import { isolateApp } from "@/components/guided/isolateApp";
import { useDisplayProfile } from "@/hooks/useDisplayProfile";
import { cn } from "@/lib/utils";

export type WelcomePanelProps = {
  step: string;
  title: string;
  stepNumber: number;
  stepCount: number;
  /** Where the left soft key goes on this step: "none" on the first, "back" on the others, "close" when it closes. */
  backAction: "none" | "back" | "close";
  onEscape: () => void;
  footer: Omit<GuidedPanelFooterProps, "testIdPrefix">;
  footerStatus?: ReactNode;
  children: ReactNode;
};

const TITLE_ID = "welcome-title";

/**
 * The full-screen shell of the welcome: title and counter on top, one scrolling region, and the
 * footer that every step shares. The footer never scrolls away, so the primary button stays visible.
 */
export function WelcomePanel({
  step,
  title,
  stepNumber,
  stepCount,
  backAction,
  onEscape,
  footer,
  footerStatus,
  children,
}: WelcomePanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const compact = useDisplayProfile().profile === "compact";

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const release = isolateApp();
    return () => {
      release?.();
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const panel = panelRef.current;
    const target =
      panel?.querySelector<HTMLElement>("[data-welcome-initial-focus]") ??
      panel?.querySelector<HTMLElement>('[data-testid="welcome-next"]:not(:disabled)');
    target?.focus({ preventScroll: true });
  }, [step]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    onEscape();
  };

  // While focus has not yet moved into the dialog, or after a tap on its text left it on the page,
  // Escape never reaches the dialog's own handler. Outside every dialog, and with no dialog above this one, it
  // still closes this one.
  // A layout effect, so the listener exists as soon as the dialog is on the page and not a frame later.
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const upperDialogOpenRef = useRef(false);
  upperDialogOpenRef.current = useInterstitialActive();
  useLayoutEffect(() => {
    const closeFromOutside = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      const dialogOfTarget = target?.closest('[role="dialog"], [role="alertdialog"]') ?? null;
      if (dialogOfTarget !== null || upperDialogOpenRef.current) return;
      event.preventDefault();
      onEscapeRef.current();
    };
    window.addEventListener("keydown", closeFromOutside);
    return () => window.removeEventListener("keydown", closeFromOutside);
  }, []);

  return createPortal(
    <div
      ref={panelRef}
      className="fixed inset-0 z-[80] flex flex-col bg-background text-foreground"
      role="dialog"
      aria-modal="true"
      aria-labelledby={TITLE_ID}
      data-testid="welcome-overlay"
      data-welcome-step={step}
      data-back-action={backAction === "close" ? undefined : backAction}
      onKeyDown={onKeyDown}
    >
      <div
        className={cn("shrink-0 border-b border-border px-4", compact ? "pb-1" : "pb-2")}
        style={{
          paddingTop: `calc(${compact ? "0.25rem" : "0.75rem"} + var(--safe-area-inset-top, 0px))`,
          paddingLeft: "calc(1rem + var(--safe-area-inset-left, 0px))",
          paddingRight: "calc(1rem + var(--safe-area-inset-right, 0px))",
        }}
      >
        <div className="mx-auto max-w-lg">
          <GuidedPanelHeader
            titleId={TITLE_ID}
            title={title}
            stepNumber={stepNumber}
            stepCount={stepCount}
            testIdPrefix="welcome"
          />
        </div>
      </div>
      <div
        key={step}
        className={cn("min-h-0 flex-1 overflow-y-auto px-4", compact ? "py-0.5" : "py-3")}
        style={{
          paddingLeft: "calc(1rem + var(--safe-area-inset-left, 0px))",
          paddingRight: "calc(1rem + var(--safe-area-inset-right, 0px))",
        }}
        data-testid="welcome-scroll"
      >
        <div
          className={cn(
            "mx-auto min-h-full max-w-lg",
            step === "intro" && "grid place-items-center",
            compact ? "space-y-1" : "space-y-3",
          )}
        >
          {children}
        </div>
      </div>
      <div
        className={cn("shrink-0 border-t border-border bg-card px-4", compact ? "pt-1" : "pt-2")}
        style={{
          paddingBottom: `calc(${compact ? "0.25rem" : "0.5rem"} + var(--safe-area-inset-bottom, 0px))`,
          paddingLeft: "calc(1rem + var(--safe-area-inset-left, 0px))",
          paddingRight: "calc(1rem + var(--safe-area-inset-right, 0px))",
        }}
      >
        <div className="mx-auto max-w-lg">
          {footerStatus}
          <GuidedPanelFooter testIdPrefix="welcome" {...footer} />
        </div>
      </div>
    </div>,
    document.body,
  );
}
