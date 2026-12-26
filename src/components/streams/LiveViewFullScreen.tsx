/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AppSheet, AppSheetContent, AppSheetTitle } from "@/components/ui/app-surface";
import { useDeviceRotation } from "@/hooks/useDeviceRotation";
import { isDeviceRotationAvailable } from "@/lib/native/deviceRotation";
import { AvMirrorImmersive } from "./AvMirrorImmersive";

/**
 * Live View over the whole app, for watching: nothing here sends input to the C64. The stream is the one the card
 * shows, so opening and closing it neither restarts the picture nor touches the sound.
 */
export function LiveViewFullScreen({ onClose }: { onClose: () => void }) {
  const { frameRotation } = useDeviceRotation();
  return (
    <AppSheet open onOpenChange={(open) => !open && onClose()}>
      <AppSheetContent
        fullScreen
        showClose={false}
        aria-describedby={undefined}
        className="bg-media-letterbox sm:left-0 sm:w-full sm:translate-x-0 pb-[var(--safe-area-inset-bottom)] pl-[var(--safe-area-inset-left)] pr-[var(--safe-area-inset-right)]"
        data-testid="live-view-full-screen"
      >
        <AppSheetTitle className="sr-only">Live View</AppSheetTitle>
        <div className="relative flex min-h-0 flex-1 flex-col">
          {/* Without the sensor the window angle says nothing about the picture, so it is not turned. */}
          <AvMirrorImmersive fill viewOnly rotation={isDeviceRotationAvailable() ? frameRotation : 0} />
          <Button
            size="icon"
            variant="ghost"
            className="absolute left-2 top-2 z-20 h-11 w-11 rounded-full bg-media-scrim/55 text-media-on-scrim hover:bg-media-scrim/70"
            aria-label="Close full screen"
            onClick={onClose}
            data-testid="live-view-full-screen-close"
          >
            <X className="h-5 w-5" />
          </Button>
        </div>
      </AppSheetContent>
    </AppSheet>
  );
}
