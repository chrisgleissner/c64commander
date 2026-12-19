/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDeviceDiscovery } from "@/hooks/useDeviceDiscovery";
import { SEARCH_NETWORK_COPY } from "@/lib/deviceDiscovery/searchNetworkCopy";

export type SearchNetworkActionProps = {
  onSearch: () => void;
  testIdPrefix: string;
  disabled?: boolean;
  /** The search is running or waits for the one before it: the button stays where it is, and keeps focus, but reports it and ignores taps. */
  running?: boolean;
};

/** The one control that asks every address of the network, with what it does written beside it. */
export function SearchNetworkAction({
  onSearch,
  testIdPrefix,
  disabled = false,
  running = false,
}: SearchNetworkActionProps) {
  const waiting = Boolean(useDeviceDiscovery().sweepRequested);
  const runningLabel = waiting ? SEARCH_NETWORK_COPY.waiting : SEARCH_NETWORK_COPY.searching;
  const explanationId = `${testIdPrefix}-search-network-explanation`;
  return (
    <div className="space-y-2" data-testid={`${testIdPrefix}-search-network-action`}>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        onClick={running ? undefined : onSearch}
        disabled={disabled}
        aria-disabled={running || undefined}
        aria-busy={running || undefined}
        aria-describedby={explanationId}
        data-guided-type="button"
        data-testid={`${testIdPrefix}-search-network`}
      >
        {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
        {running ? runningLabel : SEARCH_NETWORK_COPY.action}
      </Button>
      <p className="sr-only" role="status" data-testid={`${testIdPrefix}-search-network-running`}>
        {running ? runningLabel : ""}
      </p>
      <p id={explanationId} className="text-base text-muted-foreground" data-guided-type="caption">
        {SEARCH_NETWORK_COPY.explanation}
      </p>
    </div>
  );
}
