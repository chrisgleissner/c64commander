/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { FoundDeviceCard } from "@/components/welcome/FoundDeviceCard";
import { WelcomeChoiceCard } from "@/components/welcome/WelcomeChoiceCard";
import type { WelcomeCopy } from "@/lib/welcome/welcomeCopy";
import type { WelcomeFoundDevice } from "@/lib/welcome/welcomeDevice";
import type { WelcomeChoice } from "@/lib/welcome/welcomeState";

export type WelcomeChooseStepProps = {
  copy: WelcomeCopy["choose"];
  selected: WelcomeChoice | null;
  searching: boolean;
  found: WelcomeFoundDevice[];
  busyDeviceId: string | null;
  onChoose: (choice: WelcomeChoice) => void;
  onUseFound: (device: WelcomeFoundDevice, password?: string) => void;
};

/** The question, with whatever the background search has found shown above the three answers. */
export function WelcomeChooseStep({
  copy,
  selected,
  searching,
  found,
  busyDeviceId,
  onChoose,
  onUseFound,
}: WelcomeChooseStepProps) {
  return (
    <>
      {searching ? (
        <p
          role="status"
          className="text-sm leading-none text-muted-foreground"
          data-guided-type="caption"
          data-testid="welcome-searching"
        >
          {copy.searching}
        </p>
      ) : null}
      {found.map((device) => (
        <FoundDeviceCard
          key={device.id}
          device={device}
          heading={copy.found.title}
          useLabel={copy.found.use}
          busyLabel={copy.found.connecting}
          passwordLabel={copy.found.password}
          busy={busyDeviceId === device.id}
          anyBusy={busyDeviceId !== null}
          onUse={onUseFound}
        />
      ))}
      <div className="grid auto-rows-fr gap-0.5">
        <WelcomeChoiceCard
          testId="welcome-choice-c64"
          title={copy.c64.title}
          line={copy.c64.line}
          selected={selected === "c64"}
          initialFocus
          onChoose={() => onChoose("c64")}
        />
        <WelcomeChoiceCard
          testId="welcome-choice-sid-player"
          title={copy.sidPlayer.title}
          line={copy.sidPlayer.line}
          selected={selected === "sid-player"}
          onChoose={() => onChoose("sid-player")}
        />
        <WelcomeChoiceCard
          testId="welcome-choice-demo"
          title={copy.demo.title}
          line={copy.demo.line}
          selected={selected === "demo"}
          onChoose={() => onChoose("demo")}
        />
      </div>
    </>
  );
}
