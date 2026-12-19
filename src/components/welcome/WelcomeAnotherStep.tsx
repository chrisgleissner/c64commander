/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { SearchNetworkAction } from "@/components/connection/SearchNetworkAction";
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
  sweeping: boolean;
  /** False where the app cannot ask the network, so the action that would do nothing is not shown. */
  searchSupported: boolean;
  /** The search that found nothing ended before it had asked every address. */
  incomplete: boolean;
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
  sweeping,
  searchSupported,
  incomplete,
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
        <p className="text-base text-muted-foreground" data-guided-type="caption" data-testid="welcome-searching">
          {copy.searching}
        </p>
      ) : found.length === 0 ? (
        <p className="text-base" data-guided-type="body" data-testid="welcome-another-none">
          {incomplete ? copy.incomplete : copy.none}
        </p>
      ) : null}
      {searchSupported ? (
        <SearchNetworkAction onSearch={onSearchAgain} running={sweeping} testIdPrefix="welcome" />
      ) : null}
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
