/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Capacitor } from "@capacitor/core";
import { internetFetch, internetRequest } from "@/lib/network/internetRequest";
import type { HvscReleaseStatus } from "./hvscReleaseService";

const isNativePlatform = () => {
  try {
    return Capacitor.isNativePlatform();
  } catch (error) {
    console.warn("Failed to detect native platform for HVSC release service", {
      error,
    });
    return false;
  }
};

const fetchHvscIndex = async (baseUrl: string) => {
  if (isNativePlatform()) {
    const response = await internetRequest({
      url: baseUrl,
      method: "GET",
      headers: { "Cache-Control": "no-store" },
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`HVSC release fetch failed: ${response.status}`);
    }
    return typeof response.data === "string" ? response.data : JSON.stringify(response.data ?? "");
  }

  const response = await internetFetch(baseUrl, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`HVSC release fetch failed: ${response.status} ${response.statusText}`);
  }
  return response.text();
};

const readReleaseDates = (html: string, pattern: RegExp) => {
  const dates: Record<number, string> = {};
  for (const [, version, date] of html.matchAll(pattern)) {
    const parsed = new Date(date);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date) {
      dates[Number(version)] = date;
    }
  }
  return Object.keys(dates).length ? dates : undefined;
};

export const fetchHvscReleaseListing = async (baseUrl: string, simulated: boolean): Promise<HvscReleaseStatus> => {
  const html = await fetchHvscIndex(baseUrl);
  const baselineRegex = /HVSC_(\d+)-all-of-them\.7z/gi;
  const updateRegex = /HVSC_Update_(\d+)\.7z/gi;
  const baselineVersions = Array.from(html.matchAll(baselineRegex))
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value));
  const updateVersions = Array.from(html.matchAll(updateRegex))
    .map((match) => Number(match[1]))
    .filter((value) => Number.isFinite(value));

  const baselineVersion = baselineVersions.length ? Math.max(...baselineVersions) : 0;
  const updateVersion = updateVersions.length ? Math.max(...updateVersions) : baselineVersion;
  const baselineDates = readReleaseDates(
    html,
    /HVSC_(\d+)-all-of-them\.7z(?:<\/a>)?(?:[^\S\r\n]|<\/?td[^>]*>)+(\d{4}-\d{2}-\d{2})(?=\s|<|$)/gi,
  );
  const updateDates = readReleaseDates(
    html,
    /HVSC_Update_(\d+)\.7z(?:<\/a>)?(?:[^\S\r\n]|<\/?td[^>]*>)+(\d{4}-\d{2}-\d{2})(?=\s|<|$)/gi,
  );
  return { baselineVersion, updateVersion, baseUrl, simulated, baselineDates, updateDates };
};
