/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ConnectedHelpCard, useConnectionHelpView } from "@/components/connection/ConnectedHelpCard";
import {
  AppSheet,
  AppSheetBody,
  AppSheetContent,
  AppSheetDescription,
  AppSheetHeader,
  AppSheetTitle,
} from "@/components/ui/app-surface";
import { closeConnectionHelp, useConnectionHelpSheet } from "@/lib/connection/connectionHelpSheet";

function ConnectionHelpSheetBody({ situation }: { situation: ReturnType<typeof useConnectionHelpSheet>["situation"] }) {
  const { copy } = useConnectionHelpView(situation ?? undefined);
  return (
    <>
      <AppSheetHeader>
        <AppSheetTitle data-testid="connection-help-sheet-title">{copy.title}</AppSheetTitle>
        <AppSheetDescription className="sr-only">{copy.lead}</AppSheetDescription>
      </AppSheetHeader>
      <AppSheetBody className="px-4 py-4">
        <ConnectedHelpCard
          situation={situation ?? undefined}
          close={closeConnectionHelp}
          showAllGood
          showTitle={false}
        />
      </AppSheetBody>
    </>
  );
}

/** The one app-level sheet that every "show me how" button opens. */
export function ConnectionHelpSheet() {
  const { open, situation } = useConnectionHelpSheet();
  return (
    <AppSheet open={open} onOpenChange={(next) => !next && closeConnectionHelp()}>
      <AppSheetContent data-testid="connection-help-sheet">
        {open ? <ConnectionHelpSheetBody situation={situation} /> : null}
      </AppSheetContent>
    </AppSheet>
  );
}
