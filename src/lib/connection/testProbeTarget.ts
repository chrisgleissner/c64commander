/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";

export const isTestProbeEnabled = () => {
  const env = import.meta.env as { VITE_ENABLE_TEST_PROBES?: string } | undefined;
  if (env?.VITE_ENABLE_TEST_PROBES === "1") return true;
  if (typeof window !== "undefined") {
    const win = window as Window & { __c64uTestProbeEnabled?: boolean };
    if (win.__c64uTestProbeEnabled) return true;
  }
  return false;
};

export const normalizeUrl = (value?: string | null) => {
  if (!value) return "";
  try {
    return new URL(value).toString();
  } catch (error) {
    addLog("warn", "Invalid URL encountered while normalizing", {
      value,
      error: (error as Error).message,
    });
    return value;
  }
};

export const resolveTestBaseUrl = () => {
  if (typeof window === "undefined" || !isTestProbeEnabled()) return null;
  const win = window as Window & {
    __c64uExpectedBaseUrl?: string;
    __c64uMockServerBaseUrl?: string;
  };
  return normalizeUrl(win.__c64uExpectedBaseUrl ?? win.__c64uMockServerBaseUrl ?? null) || null;
};

export const isRuntimeUsingTestTarget = (runtimeBaseUrl: string) => {
  const testBaseUrl = resolveTestBaseUrl();
  return Boolean(testBaseUrl && runtimeBaseUrl.startsWith(testBaseUrl));
};
