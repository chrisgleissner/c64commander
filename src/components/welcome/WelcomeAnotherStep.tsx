/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Button } from "@/components/ui/button";
import { SEARCH_NETWORK_COPY } from "@/lib/deviceDiscovery/searchNetworkCopy";
import { FoundDeviceCard } from "@/components/welcome/FoundDeviceCard";
import { WelcomeAddressForm } from "@/components/welcome/WelcomeAddressForm";
import type { WelcomeCopy } from "@/lib/welcome/welcomeCopy";
import type { WelcomeFoundDevice } from "@/lib/welcome/welcomeDevice";

export type WelcomeAnotherStepProps = {
  copy: WelcomeCopy["another"];
  connectCopy: WelcomeCopy["connect"];
  foundCopy: WelcomeCopy["choose"]["found"];
  found: WelcomeFoundDevice[];
  searching: boolean;
  busyDeviceId: string | null;
  addressOpen: boolean;
  addressInitialValue: string;
  onSearchAgain: () => void;
  onCloseAddress: () => void;
  onConnectAddress: (input: string) => void;
  onUseFound: (device: WelcomeFoundDevice, password?: string) => void;
};

/** Looking for a second C64 while the first stays connected: what the search found, a way to repeat it, and the address. */
export function WelcomeAnotherStep({
  copy,
  connectCopy,
  foundCopy,
  found,
  searching,
  busyDeviceId,
  addressOpen,
  addressInitialValue,
  onSearchAgain,
  onCloseAddress,
  onConnectAddress,
  onUseFound,
}: WelcomeAnotherStepProps) {
  return (
    <>
      {found.map((device) => (
        <FoundDeviceCard
          key={device.id}
          device={device}
          heading={foundCopy.title}
          useLabel={foundCopy.use}
          busyLabel={foundCopy.connecting}
          passwordLabel={foundCopy.password}
          busy={busyDeviceId === device.id}
          anyBusy={busyDeviceId !== null}
          onUse={onUseFound}
        />
      ))}
      {searching ? (
        <p className="text-sm text-muted-foreground" data-guided-type="caption" data-testid="welcome-searching">
          {copy.searching}
        </p>
      ) : (
        <div className="space-y-2" data-testid="welcome-another-idle">
          {found.length === 0 ? (
            <p className="text-base" data-guided-type="body" data-testid="welcome-another-none">
              {copy.none}
            </p>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={onSearchAgain}
            data-guided-type="button"
            data-testid="welcome-search-again"
          >
            {copy.searchAgain}
          </Button>
          <p
            className="text-sm text-muted-foreground"
            data-guided-type="caption"
            data-testid="welcome-search-again-help"
          >
            {SEARCH_NETWORK_COPY.explanation}
          </p>
        </div>
      )}
      {addressOpen ? (
        <WelcomeAddressForm
          label={connectCopy.addressLabel}
          connectLabel={connectCopy.addressConnect}
          invalidMessage={connectCopy.addressInvalid}
          initialValue={addressInitialValue}
          onConnect={onConnectAddress}
          onClose={onCloseAddress}
        />
      ) : null}
    </>
  );
}
