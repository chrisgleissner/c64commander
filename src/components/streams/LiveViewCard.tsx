/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Suspense, lazy, useState } from "react";
import { Camera, Maximize2, MonitorPlay } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import { useScreenshotTaking } from "@/hooks/useScreenshotTaking";
import { requestScreenshot } from "@/lib/screenshot/screenshotStore";
import { useAvMirror } from "@/hooks/useAvMirror";
import { LiveViewConnectionHelpCard } from "@/components/connection/LiveViewConnectionHelpCard";
import { AvMirrorControls } from "./AvMirrorControls";
import { AvMirrorPreview } from "./AvMirrorPreview";
import { AvSyncPanel } from "./AvSyncPanel";
import { StreamStatsPanel } from "./StreamStatsPanel";

const LiveViewFullScreen = lazy(async () => ({
  default: (await import("./LiveViewFullScreen")).LiveViewFullScreen,
}));

export interface LiveViewCardProps {
  /**
   * Draws the card's header without its body while Home is in its offline arrangement, WITHOUT
   * writing to the section store, so the user's own open/closed choice survives (spec.md 6.2).
   */
  forceClosed?: boolean;

  audioEnabled?: boolean;
  videoEnabled?: boolean;
  /** Show the A/V Sync + Tap latency measurement tools (gated by the av_sync_tests feature flag). */
  showAvSyncTests?: boolean;
  className?: string;
}

/**
 * The compact "Live View" control for Home / Play: Audio + Video toggles and a
 * collapsible small "check" preview of the running machine. Deliberately small —
 * audio-only shows just the lit toggle; video shows a thumbnail that opens full screen on a tap.
 */
export function LiveViewCard({
  forceClosed,
  audioEnabled = true,
  videoEnabled = true,
  showAvSyncTests = true,
  className,
}: LiveViewCardProps) {
  const { video, anyLive, anyStoppable, stopAll } = useAvMirror();
  const takingScreenshot = useScreenshotTaking();
  const [fullScreen, setFullScreen] = useState(false);
  const showPreview = videoEnabled && video.state !== "off";

  return (
    <CollapsibleSection
      scope="home"
      id="live-view"
      forceClosed={forceClosed}
      title="Live View"
      icon={MonitorPlay}
      testId="live-view-card"
      className={className}
      // Closed on a first visit. Mirroring is something a listener turns on deliberately, and the
      // card carries a preview, the stream statistics and the A/V measurement tools underneath it.
      defaultOpen={false}
      actions={
        anyStoppable ? (
          // Stops both streams without opening the card. Mirroring keeps a multicast receiver and
          // an audio track running, so "stop it now" has to be reachable from the closed card. A feed
          // that failed counts too: its toggle reads "Listen", but the device may still be sending.
          // "Stop", not "Reset": it sits under Home's machine Reset, and stopping both feeds leaves the C64 untouched.
          <Button
            variant="outline"
            size="sm"
            className="px-2 text-xs"
            onClick={stopAll}
            aria-label="Stop Live View"
            data-testid="live-view-stop"
          >
            Stop
          </Button>
        ) : null
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <AvMirrorControls showAudio={audioEnabled} showVideo={videoEnabled} />
        {videoEnabled && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void requestScreenshot()}
            disabled={takingScreenshot}
            data-testid="live-view-screenshot"
          >
            <Camera className="mr-1.5 h-4 w-4" aria-hidden />
            {takingScreenshot ? "Taking…" : "Screenshot"}
          </Button>
        )}
      </div>

      <LiveViewConnectionHelpCard />

      {showPreview && (
        <div className="flex justify-center">
          <button
            type="button"
            className="relative w-full max-w-[220px] rounded-md focus-visible:ring-2 focus-visible:ring-ring"
            aria-label="Show the picture full screen"
            onClick={() => setFullScreen(true)}
            data-testid="live-view-full-screen-open"
          >
            <AvMirrorPreview />
            <span className="pointer-events-none absolute bottom-1 right-1 rounded-sm bg-media-scrim/60 p-1 text-media-on-scrim">
              <Maximize2 className="h-4 w-4" aria-hidden />
            </span>
          </button>
        </div>
      )}

      {fullScreen && (
        <Suspense fallback={null}>
          <LiveViewFullScreen onClose={() => setFullScreen(false)} />
        </Suspense>
      )}

      {anyLive && <StreamStatsPanel />}

      {showPreview && showAvSyncTests && <AvSyncPanel />}
    </CollapsibleSection>
  );
}
