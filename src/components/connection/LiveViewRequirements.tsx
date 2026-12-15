/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { variant } from "@/generated/variant";
import { liveViewRequirements } from "@/lib/connection/liveViewRequirements";
import { appDeviceName } from "@/lib/docs/deviceNames";

/** The plain-language list of what Live View needs, shown under the Live View connection help. */
export function LiveViewRequirements() {
  return (
    <section className="space-y-2 text-base" data-testid="live-view-requirements">
      <h4 className="font-semibold leading-tight">What Live View needs</h4>
      <ul className="list-disc space-y-2 pl-6">
        {liveViewRequirements(appDeviceName(variant.appId)).map(({ id, title, detail }) => (
          <li key={id} data-testid={`live-view-requirement-${id}`}>
            <span className="font-medium">{title}.</span> {detail}
          </li>
        ))}
      </ul>
    </section>
  );
}
