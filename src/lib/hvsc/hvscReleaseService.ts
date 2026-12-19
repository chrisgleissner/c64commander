/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { Capacitor } from "@capacitor/core";
import { internetFetch, internetRequest } from "@/lib/network/internetRequest";
import { variant } from "@/generated/variant";

export type HvscReleaseStatus = {
  baselineVersion: number;
  updateVersion: number;
  baseUrl: string;
  /** True when `baseUrl` is the release Demo Mode's simulated device serves. */
  simulated: boolean;
};

const DEFAULT_BASE_URL = variant.runtime.endpoints.hvsc_base_url ?? "https://hvsc.brona.dk/HVSC/";
const HVSC_BASE_URL_KEY = "c64u_hvsc_base_url";
const HVSC_UPDATE_CHECK_INTERVAL_DAYS_KEY = "c64u_hvsc_update_check_interval_days";
const HVSC_UPDATE_CHECK_INTERVAL_HOURS_KEY = "c64u_hvsc_update_check_interval_hours";
const HVSC_LAST_UPDATE_CHECK_AT_KEY = "c64u_hvsc_last_update_check_at";
export const DEFAULT_HVSC_UPDATE_CHECK_INTERVAL_DAYS = 7;
export const MIN_HVSC_UPDATE_CHECK_INTERVAL_DAYS = 1;
const MAX_HVSC_UPDATE_CHECK_INTERVAL_DAYS = 30;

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

const normalizeBaseUrl = (baseUrl: string) => (baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
const clampUpdateCheckIntervalDays = (value: number) =>
  Math.min(MAX_HVSC_UPDATE_CHECK_INTERVAL_DAYS, Math.max(MIN_HVSC_UPDATE_CHECK_INTERVAL_DAYS, Math.round(value)));

const normalizeUpdateCheckIntervalDays = (value?: string | number | null) => {
  if (value === null || value === undefined || value === "") {
    return DEFAULT_HVSC_UPDATE_CHECK_INTERVAL_DAYS;
  }
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return DEFAULT_HVSC_UPDATE_CHECK_INTERVAL_DAYS;
  }
  return clampUpdateCheckIntervalDays(numeric);
};

let runtimeHvscBaseUrl: string | null = null;
const runtimeHvscBaseUrlListeners = new Set<() => void>();

const resolveHvscBaseUrl = (override?: string) => {
  if (override) return normalizeBaseUrl(override);
  // Demo Mode first: while it is running there is no network in the case it exists for, so the
  // only collection that can answer is the one this device is serving itself. Checked here rather
  // than in getHvscBaseUrl() because every consumer resolves through this function, and an
  // override that only covered the public getter left the release check going to the internet
  // (it failed with "Unable to resolve host hvsc.brona.dk" on an offline phone).
  if (runtimeHvscBaseUrl) return runtimeHvscBaseUrl;
  if (typeof localStorage !== "undefined") {
    const stored = localStorage.getItem(HVSC_BASE_URL_KEY);
    if (stored) return normalizeBaseUrl(stored);
  }
  return DEFAULT_BASE_URL;
};

/*
 * Where HVSC comes from while Demo Mode is running.
 *
 * Session state, deliberately not the persisted override below: Demo Mode is entered and left
 * many times in a session, and a device left permanently pointed at a mock that is no longer
 * listening is worse than one pointed at the real collection. Mirrors the FTP and archive
 * overrides, which exist for the same reason.
 */
export const setRuntimeHvscBaseUrl = (value: string | null) => {
  const next = value ? normalizeBaseUrl(value) : null;
  if (next === runtimeHvscBaseUrl) return;
  runtimeHvscBaseUrl = next;
  runtimeHvscBaseUrlListeners.forEach((listener) => listener());
};

export const clearRuntimeHvscBaseUrl = () => setRuntimeHvscBaseUrl(null);

/** Whether HVSC currently resolves to Demo Mode's simulated release. */
export const isRuntimeHvscBaseUrlActive = () => runtimeHvscBaseUrl !== null;

/** Called whenever Demo Mode starts or stops serving HVSC. */
export const subscribeRuntimeHvscBaseUrl = (listener: () => void) => {
  runtimeHvscBaseUrlListeners.add(listener);
  return () => {
    runtimeHvscBaseUrlListeners.delete(listener);
  };
};

export const getHvscBaseUrl = () => resolveHvscBaseUrl();

export const getHvscBaseUrlOverride = () => {
  if (typeof localStorage === "undefined") return null;
  const stored = localStorage.getItem(HVSC_BASE_URL_KEY);
  return stored ? normalizeBaseUrl(stored) : null;
};

export const setHvscBaseUrlOverride = (value?: string | null) => {
  if (typeof localStorage === "undefined") return;
  const trimmed = value?.trim() ?? "";
  if (!trimmed) {
    localStorage.removeItem(HVSC_BASE_URL_KEY);
    return;
  }
  localStorage.setItem(HVSC_BASE_URL_KEY, normalizeBaseUrl(trimmed));
};

const getStoredHvscUpdateCheckIntervalDays = () => {
  if (typeof localStorage === "undefined") {
    return DEFAULT_HVSC_UPDATE_CHECK_INTERVAL_DAYS;
  }
  const storedDays = localStorage.getItem(HVSC_UPDATE_CHECK_INTERVAL_DAYS_KEY);
  if (storedDays !== null) {
    return normalizeUpdateCheckIntervalDays(storedDays);
  }

  const legacyHours = localStorage.getItem(HVSC_UPDATE_CHECK_INTERVAL_HOURS_KEY);
  if (legacyHours !== null) {
    const numeric = Number(legacyHours);
    if (Number.isFinite(numeric)) {
      return normalizeUpdateCheckIntervalDays(Math.max(1, Math.round(numeric / 24)));
    }
  }

  return DEFAULT_HVSC_UPDATE_CHECK_INTERVAL_DAYS;
};

export const getHvscUpdateCheckIntervalDays = () => getStoredHvscUpdateCheckIntervalDays();

export const setHvscUpdateCheckIntervalDays = (value?: string | number | null) => {
  const normalized = normalizeUpdateCheckIntervalDays(value);
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(HVSC_UPDATE_CHECK_INTERVAL_DAYS_KEY, String(normalized));
    localStorage.removeItem(HVSC_UPDATE_CHECK_INTERVAL_HOURS_KEY);
  }
  return normalized;
};

export const getHvscLastUpdateCheckAt = () => {
  if (typeof localStorage === "undefined") return null;
  const stored = localStorage.getItem(HVSC_LAST_UPDATE_CHECK_AT_KEY);
  return stored || null;
};

export const markHvscUpdateCheckAt = (timestamp = new Date().toISOString()) => {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(HVSC_LAST_UPDATE_CHECK_AT_KEY, timestamp);
};

export const shouldCheckForHvscUpdates = (now = Date.now()) => {
  const lastCheckedAt = getHvscLastUpdateCheckAt();
  if (!lastCheckedAt) return true;
  const parsed = Date.parse(lastCheckedAt);
  if (Number.isNaN(parsed)) return true;
  const intervalMs = getHvscUpdateCheckIntervalDays() * 24 * 60 * 60 * 1000;
  return now - parsed >= intervalMs;
};

export const HVSC_NO_NETWORK_MESSAGE =
  "No internet connection. HVSC downloads from the internet, so connect to a network and try again.";

const isNoNetworkFailure = (message: string) =>
  /unable to resolve host|unknown host|enotfound|failed to fetch|networkerror|network is unreachable/i.test(message);

// The platform's own words ("Unable to resolve host "hvsc.brona.dk"") told an offline user nothing.
const fetchHvscIndex = async (baseUrl: string) => {
  try {
    return await fetchHvscIndexOnce(baseUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isNoNetworkFailure(message)) throw new Error(HVSC_NO_NETWORK_MESSAGE, { cause: error });
    throw error;
  }
};

const fetchHvscIndexOnce = async (baseUrl: string) => {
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

export const fetchLatestHvscVersions = async (baseUrl?: string): Promise<HvscReleaseStatus> => {
  // Decided with the URL, before the fetch: Demo Mode may start or stop while it is in flight.
  const simulated = !baseUrl && runtimeHvscBaseUrl !== null;
  const resolvedBaseUrl = resolveHvscBaseUrl(baseUrl);
  const html = await fetchHvscIndex(resolvedBaseUrl);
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
  return { baselineVersion, updateVersion, baseUrl: resolvedBaseUrl, simulated };
};

export const buildHvscBaselineUrl = (version: number, baseUrl?: string) =>
  `${resolveHvscBaseUrl(baseUrl)}HVSC_${version}-all-of-them.7z`;

export const buildHvscUpdateUrl = (version: number, baseUrl?: string) =>
  `${resolveHvscBaseUrl(baseUrl)}HVSC_Update_${version}.7z`;
