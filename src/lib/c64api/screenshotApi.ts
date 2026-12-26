/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";

/** The error for a refused screenshot, with the status and the reasons that the C64 gave. */
export const screenshotFailure = async (response: Response): Promise<Error> => {
  let reasons: string[] = [];
  const text = await response.text();
  try {
    const errors = (JSON.parse(text) as { errors?: unknown }).errors;
    if (Array.isArray(errors)) reasons = errors.filter((entry): entry is string => typeof entry === "string");
  } catch (error) {
    addLog("debug", "The refusal of a screenshot is not JSON", { status: response.status, error: String(error) });
    reasons = text.trim() ? [text.trim().slice(0, 200)] : [];
  }
  const message = `screenshot failed: HTTP ${response.status}${reasons.length > 0 ? `: ${reasons.join("; ")}` : ""}`;
  return Object.assign(new Error(message), { c64uHttpStatus: response.status, c64uFirmwareErrors: reasons });
};
