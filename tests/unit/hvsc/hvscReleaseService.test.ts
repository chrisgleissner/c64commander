/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HVSC_UPDATE_CHECK_INTERVAL_DAYS,
  HVSC_NO_NETWORK_MESSAGE,
  MIN_HVSC_UPDATE_CHECK_INTERVAL_DAYS,
  buildHvscBaselineUrl,
  buildHvscUpdateUrl,
  clearRuntimeHvscBaseUrl,
  fetchLatestHvscVersions,
  getHvscBaseUrlOverride,
  getHvscUpdateCheckIntervalDays,
  isRuntimeHvscBaseUrlActive,
  markHvscUpdateCheckAt,
  setHvscBaseUrlOverride,
  setHvscUpdateCheckIntervalDays,
  setRuntimeHvscBaseUrl,
  shouldCheckForHvscUpdates,
  subscribeRuntimeHvscBaseUrl,
} from "@/lib/hvsc/hvscReleaseService";
import { Capacitor, CapacitorHttp } from "@capacitor/core";

const HVSC_BASE_URL_KEY = "c64u_hvsc_base_url";
const HVSC_UPDATE_CHECK_INTERVAL_DAYS_KEY = "c64u_hvsc_update_check_interval_days";
const HVSC_UPDATE_CHECK_INTERVAL_HOURS_KEY = "c64u_hvsc_update_check_interval_hours";
const HVSC_LAST_UPDATE_CHECK_AT_KEY = "c64u_hvsc_last_update_check_at";

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => false),
    getPlatform: vi.fn(() => "web"),
  },
  CapacitorHttp: {
    request: vi.fn(),
  },
  registerPlugin: vi.fn(() => ({})),
}));

describe("hvscReleaseService", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("localStorage", { getItem: vi.fn() });

    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    vi.mocked(CapacitorHttp.request).mockReset();
  });

  it("parses latest baseline and update versions", async () => {
    const html = `
      <html>
        <a href="HVSC_83-all-of-them.7z">HVSC_83-all-of-them.7z</a>
        <a href="HVSC_84-all-of-them.7z">HVSC_84-all-of-them.7z</a>
        <a href="HVSC_Update_84.7z">HVSC_Update_84.7z</a>
        <a href="HVSC_Update_85.7z">HVSC_Update_85.7z</a>
      </html>
    `;

    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(html, { status: 200 }));

    const result = await fetchLatestHvscVersions("https://example.com/hvsc/");
    expect(result).toEqual({
      baselineVersion: 84,
      updateVersion: 85,
      baseUrl: "https://example.com/hvsc/",
      simulated: false,
    });
    expect(result.baselineDates).toBeUndefined();
    expect(result.updateDates).toBeUndefined();
    expect(buildHvscBaselineUrl(84, result.baseUrl)).toBe("https://example.com/hvsc/HVSC_84-all-of-them.7z");
    expect(buildHvscUpdateUrl(85, result.baseUrl)).toBe("https://example.com/hvsc/HVSC_Update_85.7z");
  });

  it("reads valid dates from each archive row without borrowing a neighboring date", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(`
      <a href="HVSC_86-all-of-them.7z">HVSC_86-all-of-them.7z   2026-12-24 19:46     82M
      <a href="HVSC_Update_85.7z">HVSC_Update_85.7z</a> 2025-12-24 19:46 1M
      <a href="HVSC_Update_86.7z">HVSC_Update_86.7z 2026-12-24 19:46 1M
      <a href="HVSC_Update_87.7z">HVSC_Update_87.7z 2027-02-30 19:46 1M
      <a href="HVSC_Update_88.7z">HVSC_Update_88.7z</a>
      2027-12-24 unrelated row
      <tr><td><a href="HVSC_Update_89.7z">HVSC_Update_89.7z</a></td><td align="right">2028-06-24 19:46  </td></tr>
    `),
    );
    const release = await fetchLatestHvscVersions("https://example.com/hvsc/");
    expect(release.baselineDates).toEqual({ 86: "2026-12-24" });
    expect(release.updateDates).toEqual({ 85: "2025-12-24", 86: "2026-12-24", 89: "2028-06-24" });
    expect(release.updateVersion).toBe(89);
  });

  it("defaults update version to baseline when none found", async () => {
    const html = `
      <html>
        <a href="HVSC_82-all-of-them.7z">HVSC_82-all-of-them.7z</a>
      </html>
    `;

    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(html, { status: 200 }));

    const result = await fetchLatestHvscVersions("https://example.com/hvsc/");
    expect(result.baselineVersion).toBe(82);
    expect(result.updateVersion).toBe(82);
  });

  it("throws on non-ok response", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response("nope", { status: 500, statusText: "Server Error" }));

    await expect(fetchLatestHvscVersions("https://example.com/hvsc/")).rejects.toThrow(
      "HVSC release fetch failed: 500 Server Error",
    );
  });

  it("uses CapacitorHttp for native HVSC index fetches", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    const html = '<a href="HVSC_90-all-of-them.7z">HVSC_90-all-of-them.7z</a>';
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 200,
      data: html,
      headers: {},
      url: "https://example.com/hvsc/",
    });

    const result = await fetchLatestHvscVersions("https://example.com/hvsc/");
    expect(result.baselineVersion).toBe(90);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    expect(vi.mocked(CapacitorHttp.request)).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://example.com/hvsc/",
        method: "GET",
      }),
    );
  });

  it("says there is no internet connection rather than repeating the platform's DNS error", async () => {
    // On the offline Pixel 4 the user was shown: Unable to resolve host "hvsc.brona.dk": No address
    // associated with hostname.
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(CapacitorHttp.request).mockRejectedValue(
      new Error('Unable to resolve host "hvsc.brona.dk": No address associated with hostname'),
    );

    await expect(fetchLatestHvscVersions("https://hvsc.brona.dk/HVSC/")).rejects.toThrow(HVSC_NO_NETWORK_MESSAGE);
  });

  it("passes other index failures through unchanged", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(CapacitorHttp.request).mockRejectedValue(new Error("TLS handshake failed"));

    await expect(fetchLatestHvscVersions("https://hvsc.brona.dk/HVSC/")).rejects.toThrow("TLS handshake failed");
  });

  it("handles native platform check exception", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockImplementationOnce(() => {
      throw new Error("explode");
    });
    // Should fallback to fetch (non-native)
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response("<html></html>", { status: 200 }));

    await fetchLatestHvscVersions("http://foo.com");
    // If it didn't crash, it caught the error and returned false (web)
    expect(fetchMock).toHaveBeenCalled();
  });

  it("resolves base URL from localStorage if available", async () => {
    // Stub localStorage
    const getItem = vi.fn().mockReturnValue("https://stored.com/hvsc");
    vi.stubGlobal("localStorage", { getItem });

    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response("<html></html>", { status: 200 }));

    // Pass empty/undefined url to trigger lookup
    const result = await fetchLatestHvscVersions();

    expect(result.baseUrl).toBe("https://stored.com/hvsc/");
    expect(fetchMock).toHaveBeenCalledWith("https://stored.com/hvsc/", expect.anything());
  });

  it("throws on native HTTP error", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 404,
      data: "Not Found",
      headers: {},
      url: "",
    });

    await expect(fetchLatestHvscVersions("http://foo.com")).rejects.toThrow("HVSC release fetch failed: 404");
  });

  it("falls back to default URL when localStorage has no stored value", async () => {
    // getItem returns null → covers the if(stored) FALSE branch in resolveHvscBaseUrl
    vi.stubGlobal("localStorage", { getItem: vi.fn().mockReturnValue(null) });
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response("<html></html>", { status: 200 }));

    const result = await fetchLatestHvscVersions(); // no override arg
    expect(fetchMock).toHaveBeenCalled();
    expect(result.baseUrl).toBeDefined();
  });

  it("handles native response with non-string data", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    // Return object instead of string → covers the ternary FALSE branch (line 68)
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 200,
      data: { nested: '<a href="HVSC_91-all-of-them.7z">link</a>' },
      headers: {},
      url: "https://example.com/hvsc/",
    });

    const result = await fetchLatestHvscVersions("https://example.com/hvsc/");
    expect(result).toHaveProperty("baselineVersion");
  });

  it("handles native response with null data (nullish coalescing branch)", async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    // null data → JSON.stringify(null ?? '') = JSON.stringify('') → covers the ?? branch (line 68)
    vi.mocked(CapacitorHttp.request).mockResolvedValue({
      status: 200,
      data: null,
      headers: {},
      url: "https://example.com/hvsc/",
    });

    const result = await fetchLatestHvscVersions("https://example.com/hvsc/");
    expect(result).toHaveProperty("baselineVersion");
  });

  describe("getHvscBaseUrlOverride", () => {
    it("returns null when no override URL is stored in localStorage", () => {
      vi.mocked(localStorage.getItem).mockReturnValue(null);
      expect(getHvscBaseUrlOverride()).toBeNull();
    });

    it("returns the normalized stored URL when an override is present", () => {
      vi.mocked(localStorage.getItem).mockReturnValue("https://custom.com/hvsc");
      expect(getHvscBaseUrlOverride()).toBe("https://custom.com/hvsc/");
    });

    it("returns the stored URL unchanged when it already has a trailing slash", () => {
      vi.mocked(localStorage.getItem).mockReturnValue("https://custom.com/hvsc/");
      expect(getHvscBaseUrlOverride()).toBe("https://custom.com/hvsc/");
    });
  });

  describe("setHvscBaseUrlOverride", () => {
    it("stores the normalized URL in localStorage", () => {
      const mockLS = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
      vi.stubGlobal("localStorage", mockLS);
      setHvscBaseUrlOverride("https://example.com/hvsc");
      expect(mockLS.setItem).toHaveBeenCalledWith(HVSC_BASE_URL_KEY, "https://example.com/hvsc/");
    });

    it("removes the stored URL when called with an empty string", () => {
      const mockLS = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
      vi.stubGlobal("localStorage", mockLS);
      setHvscBaseUrlOverride("");
      expect(mockLS.removeItem).toHaveBeenCalledWith(HVSC_BASE_URL_KEY);
    });

    it("removes the stored URL when called with null", () => {
      const mockLS = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
      vi.stubGlobal("localStorage", mockLS);
      setHvscBaseUrlOverride(null);
      expect(mockLS.removeItem).toHaveBeenCalledWith(HVSC_BASE_URL_KEY);
    });

    it("removes the stored URL when called with undefined", () => {
      const mockLS = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
      vi.stubGlobal("localStorage", mockLS);
      setHvscBaseUrlOverride(undefined);
      expect(mockLS.removeItem).toHaveBeenCalledWith(HVSC_BASE_URL_KEY);
    });
  });

  describe("HVSC automatic update check cadence", () => {
    it("defaults to the standard automatic check interval when nothing is stored", () => {
      vi.mocked(localStorage.getItem).mockReturnValue(null);
      expect(getHvscUpdateCheckIntervalDays()).toBe(DEFAULT_HVSC_UPDATE_CHECK_INTERVAL_DAYS);
    });

    it("clamps stored intervals to the configured minimum", () => {
      vi.mocked(localStorage.getItem).mockImplementation((key) =>
        key === HVSC_UPDATE_CHECK_INTERVAL_DAYS_KEY ? "0" : null,
      );
      expect(getHvscUpdateCheckIntervalDays()).toBe(MIN_HVSC_UPDATE_CHECK_INTERVAL_DAYS);
    });

    it("stores the normalized interval when a lower value is entered", () => {
      const mockLS = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
      vi.stubGlobal("localStorage", mockLS);

      expect(setHvscUpdateCheckIntervalDays("0")).toBe(MIN_HVSC_UPDATE_CHECK_INTERVAL_DAYS);
      expect(mockLS.setItem).toHaveBeenCalledWith(
        HVSC_UPDATE_CHECK_INTERVAL_DAYS_KEY,
        String(MIN_HVSC_UPDATE_CHECK_INTERVAL_DAYS),
      );
      expect(mockLS.removeItem).toHaveBeenCalledWith(HVSC_UPDATE_CHECK_INTERVAL_HOURS_KEY);
    });

    it("migrates legacy hour-based cadence values to whole days", () => {
      vi.mocked(localStorage.getItem).mockImplementation((key) => {
        if (key === HVSC_UPDATE_CHECK_INTERVAL_DAYS_KEY) return null;
        if (key === HVSC_UPDATE_CHECK_INTERVAL_HOURS_KEY) return "48";
        return null;
      });

      expect(getHvscUpdateCheckIntervalDays()).toBe(2);
    });

    it("runs an automatic check immediately when none has been recorded", () => {
      vi.mocked(localStorage.getItem).mockImplementation((key) =>
        key === HVSC_LAST_UPDATE_CHECK_AT_KEY ? null : String(DEFAULT_HVSC_UPDATE_CHECK_INTERVAL_DAYS),
      );
      expect(shouldCheckForHvscUpdates(Date.UTC(2026, 0, 2, 12, 0, 0))).toBe(true);
    });

    it("defers automatic checks until the interval has elapsed", () => {
      vi.mocked(localStorage.getItem).mockImplementation((key) => {
        if (key === HVSC_UPDATE_CHECK_INTERVAL_DAYS_KEY) {
          return "7";
        }
        if (key === HVSC_LAST_UPDATE_CHECK_AT_KEY) {
          return "2026-01-02T00:00:00.000Z";
        }
        return null;
      });

      expect(shouldCheckForHvscUpdates(Date.UTC(2026, 0, 8, 23, 59, 59))).toBe(false);
      expect(shouldCheckForHvscUpdates(Date.UTC(2026, 0, 9, 0, 0, 1))).toBe(true);
    });

    it("records the last automatic check timestamp", () => {
      const mockLS = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
      vi.stubGlobal("localStorage", mockLS);

      markHvscUpdateCheckAt("2026-01-02T12:34:56.000Z");
      expect(mockLS.setItem).toHaveBeenCalledWith(HVSC_LAST_UPDATE_CHECK_AT_KEY, "2026-01-02T12:34:56.000Z");
    });
  });

  describe("Demo Mode's simulated release", () => {
    const DEMO_BASE_URL = "http://127.0.0.1:41955/hvsc/per-boot-token/";

    afterEach(() => {
      clearRuntimeHvscBaseUrl();
    });

    it("marks a release resolved through the Demo Mode base URL as simulated", async () => {
      vi.mocked(fetch).mockResolvedValue(new Response('<a href="HVSC_84-all-of-them.7z">x</a>', { status: 200 }));
      setRuntimeHvscBaseUrl(DEMO_BASE_URL);

      const result = await fetchLatestHvscVersions();

      expect(result).toEqual({ baselineVersion: 84, updateVersion: 84, baseUrl: DEMO_BASE_URL, simulated: true });
      expect(isRuntimeHvscBaseUrlActive()).toBe(true);
    });

    it("marks a release as real when no Demo Mode base URL is set, or an explicit URL is given", async () => {
      vi.mocked(fetch).mockImplementation(async () => new Response("<html></html>", { status: 200 }));

      expect((await fetchLatestHvscVersions()).simulated).toBe(false);
      setRuntimeHvscBaseUrl(DEMO_BASE_URL);
      expect((await fetchLatestHvscVersions("https://example.com/hvsc/")).simulated).toBe(false);
    });

    it("notifies subscribers only when Demo Mode starts or stops serving HVSC", () => {
      const listener = vi.fn();
      const unsubscribe = subscribeRuntimeHvscBaseUrl(listener);

      clearRuntimeHvscBaseUrl();
      expect(listener).not.toHaveBeenCalled();
      setRuntimeHvscBaseUrl(DEMO_BASE_URL);
      setRuntimeHvscBaseUrl(DEMO_BASE_URL);
      expect(listener).toHaveBeenCalledTimes(1);
      clearRuntimeHvscBaseUrl();
      expect(listener).toHaveBeenCalledTimes(2);
      expect(isRuntimeHvscBaseUrlActive()).toBe(false);

      unsubscribe();
      setRuntimeHvscBaseUrl(DEMO_BASE_URL);
      expect(listener).toHaveBeenCalledTimes(2);
    });
  });
});
