/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useState } from "react";
import { Check, Download, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { addLog } from "@/lib/logging";
import type { C64Screenshot } from "@/lib/screenshot/c64Screenshot";
import {
  canSaveScreenshot,
  canShareScreenshot,
  saveScreenshot,
  shareScreenshot,
} from "@/lib/screenshot/screenshotOutput";
import { dismissScreenshot } from "@/lib/screenshot/screenshotStore";

type Notice = { text: string; failed: boolean };

/** Shows the screenshot and offers to share or save it. Nothing leaves the app before the user chooses. */
export function ScreenshotDialog({
  screenshot,
  savedPlace = null,
}: {
  screenshot: C64Screenshot;
  savedPlace?: string | null;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    const next = URL.createObjectURL(screenshot.png);
    setUrl(next);
    setSaved(savedPlace !== null);
    setNotice(savedPlace === null ? null : { text: savedPlace, failed: false });
    return () => URL.revokeObjectURL(next);
  }, [screenshot, savedPlace]);

  const run = async (action: () => Promise<void>, failure: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      addLog("error", failure, {
        filename: screenshot.filename,
        error: (error as Error)?.message ?? String(error),
        stack: (error as Error)?.stack,
      });
      setNotice({ text: failure, failed: true });
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      const place = await saveScreenshot(screenshot);
      if (place === null) return;
      setSaved(true);
      setNotice({ text: place, failed: false });
    }, "Could not save the screenshot.");

  const share = () =>
    run(async () => {
      await shareScreenshot(screenshot);
    }, "Could not share the screenshot.");

  return (
    <Dialog open onOpenChange={(open) => !open && dismissScreenshot()}>
      <DialogContent data-testid="screenshot-dialog">
        <DialogHeader>
          <DialogTitle>Screenshot</DialogTitle>
          <DialogDescription>{screenshot.filename}</DialogDescription>
        </DialogHeader>
        {url && (
          <img
            src={url}
            alt="The screen of the C64"
            className="mx-auto max-h-[50vh] w-full object-contain [image-rendering:pixelated]"
            data-testid="screenshot-preview"
          />
        )}
        {notice && (
          <p
            role={notice.failed ? "alert" : "status"}
            className={notice.failed ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
            data-testid="screenshot-notice"
          >
            {notice.text}
          </p>
        )}
        <DialogFooter>
          {canShareScreenshot(screenshot) && (
            <Button onClick={() => void share()} disabled={busy} data-testid="screenshot-share">
              <Share2 className="mr-2 h-4 w-4" aria-hidden />
              Share
            </Button>
          )}
          {canSaveScreenshot() && (
            <Button
              variant="outline"
              onClick={() => void save()}
              disabled={busy || saved}
              data-testid="screenshot-save"
            >
              {saved ? (
                <Check className="mr-2 h-4 w-4" aria-hidden />
              ) : (
                <Download className="mr-2 h-4 w-4" aria-hidden />
              )}
              {saved ? "Saved" : "Save"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
