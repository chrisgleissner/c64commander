/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ConnectedDoctorCard, useDoctorView } from "@/components/connection/ConnectedDoctorCard";
import {
  AppSheet,
  AppSheetBody,
  AppSheetContent,
  AppSheetDescription,
  AppSheetHeader,
  AppSheetTitle,
} from "@/components/ui/app-surface";
import { closeConnectionDoctor, useConnectionDoctorSheet } from "@/lib/connection/connectionDoctorSheet";

function DoctorSheetBody({ situation }: { situation: ReturnType<typeof useConnectionDoctorSheet>["situation"] }) {
  const { copy } = useDoctorView(situation ?? undefined);
  return (
    <>
      <AppSheetHeader>
        <AppSheetTitle data-testid="connection-doctor-sheet-title">{copy.title}</AppSheetTitle>
        <AppSheetDescription className="sr-only">{copy.lead}</AppSheetDescription>
      </AppSheetHeader>
      <AppSheetBody className="px-4 py-4">
        <ConnectedDoctorCard
          situation={situation ?? undefined}
          close={closeConnectionDoctor}
          showAllGood
          showTitle={false}
        />
      </AppSheetBody>
    </>
  );
}

/** The one app-level sheet that every "show me how" button opens. */
export function ConnectionDoctorSheet() {
  const { open, situation } = useConnectionDoctorSheet();
  return (
    <AppSheet open={open} onOpenChange={(next) => !next && closeConnectionDoctor()}>
      <AppSheetContent data-testid="connection-doctor-sheet">
        {open ? <DoctorSheetBody situation={situation} /> : null}
      </AppSheetContent>
    </AppSheet>
  );
}
