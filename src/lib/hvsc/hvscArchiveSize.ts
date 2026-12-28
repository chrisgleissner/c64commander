/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useState } from "react";
import { addLog } from "@/lib/logging";
import type { HvscArchiveRelease } from "@/lib/hvsc/hvscTypes";
import { fetchContentLength } from "@/lib/hvsc/hvscDownload";
import { buildHvscBaselineUrl, fetchLatestHvscVersions } from "@/lib/hvsc/hvscReleaseService";

export const HVSC_SIZE_LOOKUP_TIMEOUT_MS = 5000;

/** The size of the newest baseline archive from the HVSC host, or null when it cannot be read in time. */
export const fetchHvscBaselineSizeBytes = async (
  onRelease?: (release: HvscArchiveRelease) => void,
): Promise<number | null> => {
  let active = true;
  const lookup = (async () => {
    const { baselineVersion, baselineDates, baseUrl } = await fetchLatestHvscVersions();
    if (!active || baselineVersion <= 0) return null;
    onRelease?.({ type: "baseline", version: baselineVersion, date: baselineDates?.[baselineVersion] });
    return fetchContentLength(buildHvscBaselineUrl(baselineVersion, baseUrl));
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), HVSC_SIZE_LOOKUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([lookup, timeout]);
  } catch (error) {
    addLog("warn", "Could not read the size of the HVSC archive", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return null;
  } finally {
    active = false;
    clearTimeout(timer);
  }
};

/** Asks the HVSC host for the archive size once, and only while `wanted`: after the person opened the consent. */
export const useHvscArchiveSize = (wanted: boolean) => {
  const [release, setRelease] = useState<HvscArchiveRelease | null>(null);
  const [bytes, setBytes] = useState<number | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    setRelease(null);
    setBytes(null);
    void fetchHvscBaselineSizeBytes((nextRelease) => {
      if (current) setRelease(nextRelease);
    }).then((value) => {
      if (current) setBytes(value);
    });
    return () => {
      current = false;
    };
  }, [wanted]);
  return { bytes, release };
};
