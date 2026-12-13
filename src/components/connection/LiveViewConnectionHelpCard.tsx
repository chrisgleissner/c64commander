/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ConnectedHelpCard } from "@/components/connection/ConnectedHelpCard";
import { useAvMirror } from "@/hooks/useAvMirror";

const LIVE_VIEW_SITUATIONS = ["live-view-needs-cable", "live-view-phone-unreachable"] as const;

/** Explains a refused stream start in the Live View card. Absent on a cartridge, which never reaches these situations. */
export function LiveViewConnectionHelpCard() {
  const { audio, video } = useAvMirror();
  if (audio.state !== "error" && video.state !== "error") return null;
  return (
    <ConnectedHelpCard testIdPrefix="live-view" options={{ includeStreamStart: true }} only={LIVE_VIEW_SITUATIONS} />
  );
}
