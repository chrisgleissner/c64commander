/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import * as Toast from "@radix-ui/react-toast";
import { useEffect, useState, type PointerEvent } from "react";
import { Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { reportUserError } from "@/lib/uiErrors";
import { canShareScreenshot, shareScreenshot } from "@/lib/screenshot/screenshotOutput";
import { saveAndAnnounce } from "@/lib/screenshot/screenshotFlow";
import { dismissScreenshotNotice, openScreenshot, type ScreenshotNoticeState } from "@/lib/screenshot/screenshotStore";

export const SCREENSHOT_NOTICE_MS = 5000;

/** A tap must not move the focus: a key that steers the C64 is released where it was pressed. */
const keepFocus = (event: PointerEvent) => event.preventDefault();

/**
 * The thumbnail after a screenshot. It sits at the top, away from the joystick and fire button, and is a toast so
 * that a tap on it does not count as a tap outside an open sheet.
 */
export function ScreenshotNotice({ notice }: { notice: ScreenshotNoticeState }) {
  const [url, setUrl] = useState<string | null>(null);
  const saved = notice.place !== null;

  useEffect(() => {
    const next = URL.createObjectURL(notice.screenshot.png);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [notice.screenshot]);

  const share = async () => {
    try {
      await shareScreenshot(notice.screenshot);
    } catch (error) {
      reportUserError({
        operation: "SCREENSHOT_SHARE",
        title: "Could not share the screenshot",
        description: "Try again.",
        error,
      });
    }
  };

  return (
    <Toast.Provider swipeDirection="up">
      <Toast.Root
        // A picture that was not saved stays until the user deals with it.
        duration={saved ? SCREENSHOT_NOTICE_MS : Infinity}
        onOpenChange={(open) => !open && dismissScreenshotNotice()}
        className="pointer-events-auto flex items-center gap-2 rounded-lg border border-border bg-background p-1.5 text-foreground shadow-elev-2"
        data-testid="screenshot-thumbnail"
      >
        <button
          type="button"
          className="h-12 w-16 shrink-0 overflow-hidden rounded-sm bg-media-letterbox focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Open the screenshot"
          onPointerDown={keepFocus}
          onClick={() => openScreenshot(notice)}
        >
          {url && <img src={url} alt="" className="h-full w-full object-contain" />}
        </button>
        <Toast.Title className="text-sm font-medium">{saved ? "Saved" : "Not saved"}</Toast.Title>
        {!saved && (
          <Button
            size="sm"
            variant="outline"
            className="min-h-11"
            onPointerDown={keepFocus}
            onClick={() => void saveAndAnnounce(notice.screenshot)}
          >
            Try again
          </Button>
        )}
        {canShareScreenshot(notice.screenshot) && (
          <Button
            size="sm"
            className="min-h-11"
            onPointerDown={keepFocus}
            onClick={() => void share()}
            data-testid="screenshot-thumbnail-share"
          >
            <Share2 className="mr-1.5 h-4 w-4" aria-hidden />
            Share
          </Button>
        )}
      </Toast.Root>
      <Toast.Viewport
        label="Screenshot"
        className="pointer-events-none fixed inset-x-0 left-[var(--safe-area-inset-left,0px)] top-[calc(var(--safe-area-inset-top,0px)+3.5rem)] z-[810] flex justify-center px-2"
      />
    </Toast.Provider>
  );
}
