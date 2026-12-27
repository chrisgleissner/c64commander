/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useCallback, useState } from "react";
import { Volume2, VolumeX, Tv, TvMinimal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAvMirror } from "@/hooks/useAvMirror";
import type { AvMirrorSession } from "@/lib/streams/avMirrorSession";
import { saveMirrorC64Audio, saveMirrorC64Video } from "@/lib/config/appSettings";
import { describeLinksInUse } from "@/lib/streams/streamLink";
import { describeSenderAdoption } from "@/lib/streams/senderMismatch";

/** A subtle pulsing "live" dot, so an active-but-invisible stream isn't ambiguous. */
export const LiveDot = ({ className }: { className?: string }) => (
  <span
    aria-hidden
    className={cn("inline-block h-2 w-2 rounded-full bg-success shadow-[0_0_0_2px] shadow-success/30", className)}
  />
);

export interface AvMirrorControlsProps {
  showAudio?: boolean;
  showVideo?: boolean;
  size?: "sm" | "default";
  iconOnly?: boolean;
  session?: AvMirrorSession;
  className?: string;
}

/**
 * Compact Audio + Video toggles for the shared A/V mirror session. Reused on every
 * surface (Home, Remote Input, Play, Disks) so control is never duplicated. Each
 * button lights up and shows a live dot while its stream is running.
 */
export function AvMirrorControls({
  showAudio = true,
  showVideo = true,
  size = "sm",
  iconOnly = false,
  session,
  className,
}: AvMirrorControlsProps) {
  const {
    audioLive,
    videoLive,
    audio,
    video,
    videoPausedForAudio,
    toggleAudio,
    toggleVideo,
    links,
    soundFormatNotice,
    takeOver,
    session: mirror,
  } = useAvMirror(session);
  const linkInUse = describeLinksInUse(videoLive ? links.video.link : null, audioLive ? links.audio.link : null);
  const heldStreams = (["video", "audio"] as const).filter(
    (stream) => links[stream].heldBy !== null && (stream === "video" ? video : audio).state === "error",
  );

  // The session reports the failures it knows how to describe (a blocked route, a refused
  // start) through its own snapshot, but a toggle can still reject — a socket that will not
  // open, a plugin that is not there. Discarding that promise would lose the failure entirely
  // and leave the button looking as though nothing had happened, so it is caught and shown in
  // the same place as every other mirror error.
  const [toggleError, setToggleError] = useState<string | null>(null);
  // `await` rather than `.catch`, so a toggle that throws synchronously, one that rejects, and
  // one that returns nothing at all are all handled by the same three lines.
  const runToggle = useCallback((toggle: () => Promise<void> | void) => {
    setToggleError(null);
    void (async () => {
      try {
        await toggle();
      } catch (cause: unknown) {
        setToggleError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
  }, []);

  const error = audio.error ?? video.error ?? toggleError;
  // The stream IS arriving, from an address the native filter refuses (a dual-homed Ultimate, or a
  // saved host that is the machine's other interface). The plugin knows the address, so the user is
  // offered it rather than sent to check the C64 and the cable.
  const mismatch = video.senderMismatch ?? audio.senderMismatch;

  const buttonSize = iconOnly ? "icon" : size;
  const iconGap = iconOnly ? "" : "mr-1.5";
  const audioLabel = audio.state === "connecting" ? "Connecting…" : audioLive ? "Listening" : "Listen";
  const videoLabel = video.state === "connecting" ? "Connecting…" : videoLive ? "Watching" : "Watch";

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)} data-testid="av-mirror-controls">
      {showAudio && (
        <Button
          size={buttonSize}
          variant={audioLive ? "default" : "outline"}
          aria-pressed={audioLive}
          aria-label={iconOnly ? `Listen: ${audioLabel}` : undefined}
          title={iconOnly ? audioLabel : undefined}
          onClick={() => {
            // The same question the Play page's "Listen on" asks, so it records the same answer.
            // Turning listening off here and having the next track switch it back on again is the
            // identical defect wearing a different hat.
            saveMirrorC64Audio(!audioLive);
            runToggle(toggleAudio);
          }}
          data-testid="av-audio-toggle"
          data-state={audio.state}
        >
          {audioLive ? (
            <Volume2 className={cn(iconGap, "h-4 w-4")} aria-hidden />
          ) : (
            <VolumeX className={cn(iconGap, "h-4 w-4")} aria-hidden />
          )}
          {iconOnly ? null : audioLabel}
          {audioLive && <LiveDot className={iconOnly ? "ml-0.5" : "ml-1.5"} />}
        </Button>
      )}
      {showVideo && (
        <Button
          size={buttonSize}
          variant={videoLive ? "default" : "outline"}
          aria-pressed={videoLive}
          aria-label={iconOnly ? `Watch: ${videoLabel}` : undefined}
          title={iconOnly ? videoLabel : undefined}
          onClick={() => {
            // The same record Listen keeps, for the same reason: a C64 wired to a television
            // needs Watch turned off once, not at every Game Mode launch.
            saveMirrorC64Video(!videoLive);
            runToggle(toggleVideo);
          }}
          data-testid="av-video-toggle"
          data-state={video.state}
        >
          {videoLive ? (
            <Tv className={cn(iconGap, "h-4 w-4")} aria-hidden />
          ) : (
            <TvMinimal className={cn(iconGap, "h-4 w-4")} aria-hidden />
          )}
          {iconOnly ? null : videoLabel}
          {videoLive && <LiveDot className={iconOnly ? "ml-0.5" : "ml-1.5"} />}
        </Button>
      )}
      {linkInUse && (
        <Badge variant="outline" aria-label={`Connection: ${linkInUse}`} data-testid="av-mirror-link">
          {linkInUse}
        </Badge>
      )}
      {error && (
        <span
          role="alert"
          className={cn("text-xs", video.reconnecting ? "text-warning" : "text-destructive")}
          data-testid="av-mirror-error"
        >
          {error}
        </span>
      )}
      {heldStreams.length > 0 && (
        <Button
          size={size}
          variant="outline"
          onClick={() =>
            runToggle(async () => {
              for (const stream of heldStreams) await takeOver(stream);
            })
          }
          data-testid="av-mirror-take-over"
        >
          Take over
        </Button>
      )}
      {mismatch && !mismatch.isFixed && (
        <Button
          size={size}
          variant="outline"
          onClick={() => runToggle(() => mirror.adoptSender(mismatch.source))}
          data-testid="av-mirror-adopt-sender"
        >
          {describeSenderAdoption(mismatch)}
        </Button>
      )}
      {videoPausedForAudio && (
        <span role="status" className="text-xs text-muted-foreground" data-testid="av-mirror-video-paused-notice">
          {videoPausedForAudio}
        </span>
      )}
      {soundFormatNotice && (
        <span role="status" className="text-xs text-muted-foreground" data-testid="av-mirror-sound-format-notice">
          {soundFormatNotice}
        </span>
      )}
      {audio.foreignSenderNotice && (
        <span role="status" className="text-xs text-muted-foreground" data-testid="av-mirror-foreign-sender-notice">
          {audio.foreignSenderNotice}
        </span>
      )}
    </div>
  );
}
