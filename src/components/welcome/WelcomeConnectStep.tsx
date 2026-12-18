/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useConnectionHelp } from "@/hooks/useConnectionHelp";
import { LazyConnectedHelpCard } from "@/components/connection/lazyConnectionHelp";
import { SearchNetworkAction } from "@/components/connection/SearchNetworkAction";
import { HomeNetworkQuestion } from "@/components/welcome/HomeNetworkQuestion";
import { FoundDeviceCard } from "@/components/welcome/FoundDeviceCard";
import { WelcomeAddressForm } from "@/components/welcome/WelcomeAddressForm";
import { asksWhetherOnHomeNetwork, type HomeNetworkAnswer } from "@/lib/welcome/homeNetworkHelp";
import { SEARCH_NETWORK_COPY } from "@/lib/deviceDiscovery/searchNetworkCopy";
import type { WelcomeCopy } from "@/lib/welcome/welcomeCopy";
import type { WelcomeFoundDevice } from "@/lib/welcome/welcomeDevice";

export type WelcomeConnectStepProps = {
  copy: WelcomeCopy["connect"];
  variantId: string;
  networkAnswer: HomeNetworkAnswer | null;
  onNetworkAnswer: (answer: HomeNetworkAnswer) => void;
  foundCopy: WelcomeCopy["choose"]["found"];
  found: WelcomeFoundDevice[];
  busyDeviceId: string | null;
  addressOpen: boolean;
  addressInitialValue: string;
  onOpenAddress: () => void;
  onCloseAddress: () => void;
  onConnectAddress: (input: string) => void;
  onUseFound: (device: WelcomeFoundDevice, password?: string) => void;
  /** The search that asks every address of the network, offered once an automatic search ended without a result. */
  networkSearch: { available: boolean; running: boolean; onSearch: () => void };
};

/**
 * Why the C64 does not answer yet, and what to do about it, shown in full on the step itself. The
 * step keeps checking by itself and moves on when the C64 answers.
 */
export function WelcomeConnectStep({
  copy,
  variantId,
  networkAnswer,
  onNetworkAnswer,
  foundCopy,
  found,
  busyDeviceId,
  addressOpen,
  addressInitialValue,
  onOpenAddress,
  onCloseAddress,
  onConnectAddress,
  onUseFound,
  networkSearch,
}: WelcomeConnectStepProps) {
  const { diagnosis } = useConnectionHelp();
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
      {found.length === 0 ? (
        <>
          <p
            className="text-sm text-muted-foreground"
            data-guided-type="caption"
            data-testid="welcome-connect-watching"
          >
            {copy.watching}
          </p>
          {networkSearch.running ? (
            <p
              className="text-base text-muted-foreground"
              data-guided-type="caption"
              role="status"
              data-testid="welcome-search-network-running"
            >
              {SEARCH_NETWORK_COPY.searching}
            </p>
          ) : networkSearch.available ? (
            <SearchNetworkAction onSearch={networkSearch.onSearch} testIdPrefix="welcome" />
          ) : null}
          {asksWhetherOnHomeNetwork(diagnosis.id) ? (
            <HomeNetworkQuestion
              copy={copy.network}
              variantId={variantId}
              answer={networkAnswer}
              onAnswer={onNetworkAnswer}
            />
          ) : null}
          <LazyConnectedHelpCard
            className="space-y-2 p-3"
            testIdPrefix="welcome"
            fallback="c64-not-answering"
            omit={["retry"]}
            waiting=""
            enterAddress={onOpenAddress}
          />
        </>
      ) : null}
      {addressOpen ? (
        <WelcomeAddressForm
          label={copy.addressLabel}
          connectLabel={copy.addressConnect}
          invalidMessage={copy.addressInvalid}
          initialValue={addressInitialValue}
          onConnect={onConnectAddress}
          onClose={onCloseAddress}
        />
      ) : null}
    </>
  );
}
