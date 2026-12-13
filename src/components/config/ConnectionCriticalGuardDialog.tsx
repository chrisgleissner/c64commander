/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useRef, useSyncExternalStore } from "react";
import { ConfirmDestructiveDialog } from "@/components/ConfirmDestructiveDialog";
import { answerGuard, getPendingGuard, subscribeGuard } from "@/lib/config/connectionCriticalGuard";
import { GUARD_COPY } from "@/lib/connection/connectionHelpActionMessages";

export const ConnectionCriticalGuardDialog = () => {
  const request = useSyncExternalStore(subscribeGuard, getPendingGuard, getPendingGuard);
  const lastRequest = useRef(request);
  if (request) lastRequest.current = request;
  const shown = request ?? lastRequest.current;
  const copy = GUARD_COPY[shown?.level ?? "warn"];
  return (
    <ConfirmDestructiveDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) answerGuard(false);
      }}
      onConfirm={() => answerGuard(true)}
      title={shown?.item ?? ""}
      description={copy.message}
      confirmLabel={copy.confirm}
      idPrefix="connection-guard"
    />
  );
};
