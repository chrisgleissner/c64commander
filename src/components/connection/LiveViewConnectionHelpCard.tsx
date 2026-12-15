/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ConnectedHelpCard } from "@/components/connection/ConnectedHelpCard";
import { LiveViewRequirements } from "@/components/connection/LiveViewRequirements";
import { useAvMirror } from "@/hooks/useAvMirror";
import { useConnectionHelp } from "@/hooks/useConnectionHelp";
import type { SituationId } from "@/lib/connection/connectionHelp";

const LIVE_VIEW_SITUATIONS: readonly SituationId[] = [
  "live-view-needs-cable",
  "live-view-phone-unreachable",
  "live-view-needs-firmware",
  "live-view-stream-stopped",
];

/**
 * Explains a refused or lost stream in the Live View card, with what Live View needs beneath it.
 * Absent on a cartridge, which never reaches these situations. A firmware without streaming gets
 * no list: no setting on the user's side can fix it.
 */
export function LiveViewConnectionHelpCard() {
  const { audio, video } = useAvMirror();
  const { diagnosis } = useConnectionHelp({ includeStreamStart: true });
  if (audio.state !== "error" && video.state !== "error") return null;
  if (!LIVE_VIEW_SITUATIONS.includes(diagnosis.id)) return null;
  return (
    <div className="space-y-3">
      <ConnectedHelpCard testIdPrefix="live-view" options={{ includeStreamStart: true }} only={LIVE_VIEW_SITUATIONS} />
      {diagnosis.id === "live-view-needs-firmware" ? null : <LiveViewRequirements />}
    </div>
  );
}
