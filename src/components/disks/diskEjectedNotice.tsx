/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { ToastAction } from "@/components/ui/toast";
import { toast } from "@/hooks/use-toast";
import { archiveDiskTtlLeftMs } from "@/lib/archive/archiveDiskCache";
import type { ArchiveDiskCopyOffer } from "@/lib/disks/diskMount";

/** The offer is always shown: it is the only prompt to keep changes that are lost with the session. */
export const showDiskEjected = (
  driveLabel: string,
  offer: ArchiveDiskCopyOffer | undefined,
  saveCopy: (offer: ArchiveDiskCopyOffer) => void,
): void => {
  if (!offer) {
    toast({ title: "Disk ejected", description: `${driveLabel} cleared` });
    return;
  }
  const notice = toast({
    title: "Disk ejected",
    description: `${driveLabel} cleared. Changes are kept only for this session — save a local copy to keep them.`,
    alwaysVisible: true,
    action: (
      <ToastAction altText="Save a local copy" onClick={() => saveCopy(offer)}>
        Save a local copy
      </ToastAction>
    ),
  });
  setTimeout(() => notice.dismiss(), archiveDiskTtlLeftMs(offer.archiveRef));
};
