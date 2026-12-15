/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { LazyConnectedHelpCard } from "@/components/connection/lazyConnectionHelp";
import type { LiveViewRequirement } from "@/lib/connection/liveViewRequirements";

export type WelcomeConnectedStepProps = {
  body: string;
  liveViewHeading: string;
  /** Empty for a device that cannot stream, which gets no Live View list. */
  liveViewRequirements: LiveViewRequirement[];
};

/** The C64 answered. Anything it still needs to be set up is offered here, where the user already is. */
export function WelcomeConnectedStep({ body, liveViewHeading, liveViewRequirements }: WelcomeConnectedStepProps) {
  return (
    <>
      <p className="text-base" data-guided-type="body" data-testid="welcome-connected-body">
        {body}
      </p>
      <LazyConnectedHelpCard testIdPrefix="welcome-setup" only={["finish-setup"]} waiting="" />
      {liveViewRequirements.length > 0 ? (
        <section className="space-y-2" data-testid="welcome-live-view">
          <h3 className="text-base font-semibold" data-guided-type="body">
            {liveViewHeading}
          </h3>
          <ul className="space-y-2">
            {liveViewRequirements.map((item) => (
              <li key={item.id} data-testid={`welcome-live-view-${item.id}`}>
                <p className="text-base font-semibold" data-guided-type="body">
                  {item.title}
                </p>
                <p className="text-sm text-muted-foreground" data-guided-type="caption">
                  {item.detail}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
