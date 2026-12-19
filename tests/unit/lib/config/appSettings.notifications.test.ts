/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { APP_SETTINGS_KEYS } from "@/lib/config/appSettings";
import {
  DEFAULT_AUTO_ROTATION_ENABLED,
  DEFAULT_SCREEN_ORIENTATION_MODE,
  clampNotificationDurationMs,
  DEFAULT_NOTIFICATION_DURATION_MS,
  DEFAULT_NOTIFICATION_VISIBILITY,
  loadAutoRotationEnabled,
  loadNotificationDurationMs,
  loadNotificationVisibility,
  loadScreenOrientationMode,
  NOTIFICATION_DURATION_MAX_MS,
  NOTIFICATION_DURATION_MIN_MS,
  saveAutoRotationEnabled,
  saveNotificationDurationMs,
  saveNotificationVisibility,
  saveScreenOrientationMode,
} from "@/lib/config/appSettings";

beforeEach(() => {
  localStorage.clear();
});

describe("loadNotificationVisibility", () => {
  it("returns errors-only by default", () => {
    expect(loadNotificationVisibility()).toBe(DEFAULT_NOTIFICATION_VISIBILITY);
    expect(loadNotificationVisibility()).toBe("errors-only");
  });

  it("returns all when saved as all", () => {
    saveNotificationVisibility("all");
    expect(loadNotificationVisibility()).toBe("all");
  });

  it("returns errors-only when saved as errors-only", () => {
    saveNotificationVisibility("errors-only");
    expect(loadNotificationVisibility()).toBe("errors-only");
  });

  it("falls back to errors-only for unknown stored values", () => {
    localStorage.setItem(APP_SETTINGS_KEYS.NOTIFICATION_VISIBILITY_KEY, "bogus");
    expect(loadNotificationVisibility()).toBe("errors-only");
  });
});

describe("saveNotificationVisibility", () => {
  it("persists the value to localStorage", () => {
    saveNotificationVisibility("all");
    expect(localStorage.getItem(APP_SETTINGS_KEYS.NOTIFICATION_VISIBILITY_KEY)).toBe("all");
  });

  it("broadcasts a settings-updated event", () => {
    const events: CustomEvent[] = [];
    const handler = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener("c64u-app-settings-updated", handler);
    saveNotificationVisibility("all");
    window.removeEventListener("c64u-app-settings-updated", handler);
    expect(events).toHaveLength(1);
    expect(events[0].detail.key).toBe(APP_SETTINGS_KEYS.NOTIFICATION_VISIBILITY_KEY);
    expect(events[0].detail.value).toBe("all");
  });
});

describe("clampNotificationDurationMs", () => {
  it("returns default for NaN", () => {
    expect(clampNotificationDurationMs(NaN)).toBe(DEFAULT_NOTIFICATION_DURATION_MS);
  });

  it("clamps to minimum", () => {
    expect(clampNotificationDurationMs(0)).toBe(NOTIFICATION_DURATION_MIN_MS);
    expect(clampNotificationDurationMs(1000)).toBe(NOTIFICATION_DURATION_MIN_MS);
  });

  it("clamps to maximum", () => {
    expect(clampNotificationDurationMs(99999)).toBe(NOTIFICATION_DURATION_MAX_MS);
  });

  it("rounds to nearest 500ms", () => {
    expect(clampNotificationDurationMs(4200)).toBe(4000);
    expect(clampNotificationDurationMs(4300)).toBe(4500);
    expect(clampNotificationDurationMs(4000)).toBe(4000);
  });

  it("allows 4 to 10 seconds", () => {
    expect([NOTIFICATION_DURATION_MIN_MS, NOTIFICATION_DURATION_MAX_MS]).toEqual([4000, 10000]);
    expect(clampNotificationDurationMs(10_000)).toBe(10_000);
    expect(clampNotificationDurationMs(12_000)).toBe(10_000);
  });

  it("accepts exact boundary values", () => {
    expect(clampNotificationDurationMs(NOTIFICATION_DURATION_MIN_MS)).toBe(NOTIFICATION_DURATION_MIN_MS);
    expect(clampNotificationDurationMs(NOTIFICATION_DURATION_MAX_MS)).toBe(NOTIFICATION_DURATION_MAX_MS);
  });
});

describe("loadNotificationDurationMs", () => {
  it("returns the default of 6 s when nothing stored", () => {
    expect(DEFAULT_NOTIFICATION_DURATION_MS).toBe(6000);
    expect(loadNotificationDurationMs()).toBe(6000);
  });

  it.each(["2000", "3000", "3500"])(
    "raises a stored %s ms, from the old 2 to 8 s range, to 4 s on reading",
    (stored) => {
      localStorage.setItem(APP_SETTINGS_KEYS.NOTIFICATION_DURATION_MS_KEY, stored);
      expect(loadNotificationDurationMs()).toBe(4000);
    },
  );

  it("reads a stored value above the old maximum of 8 s", () => {
    localStorage.setItem(APP_SETTINGS_KEYS.NOTIFICATION_DURATION_MS_KEY, "9500");
    expect(loadNotificationDurationMs()).toBe(9500);
  });

  it("returns clamped value after save", () => {
    saveNotificationDurationMs(6000);
    expect(loadNotificationDurationMs()).toBe(6000);
  });
});

describe("saveNotificationDurationMs", () => {
  it("persists clamped value", () => {
    saveNotificationDurationMs(99999);
    expect(loadNotificationDurationMs()).toBe(NOTIFICATION_DURATION_MAX_MS);
  });

  it("broadcasts a settings-updated event with the clamped value", () => {
    const events: CustomEvent[] = [];
    const handler = (e: Event) => events.push(e as CustomEvent);
    window.addEventListener("c64u-app-settings-updated", handler);
    saveNotificationDurationMs(5000);
    window.removeEventListener("c64u-app-settings-updated", handler);
    expect(events).toHaveLength(1);
    expect(events[0].detail.key).toBe(APP_SETTINGS_KEYS.NOTIFICATION_DURATION_MS_KEY);
    expect(events[0].detail.value).toBe(5000);
  });
});

describe("auto rotation", () => {
  it("defaults to disabled and persists changes through the orientation mode", () => {
    expect(loadAutoRotationEnabled()).toBe(DEFAULT_AUTO_ROTATION_ENABLED);
    expect(loadScreenOrientationMode()).toBe(DEFAULT_SCREEN_ORIENTATION_MODE);

    saveAutoRotationEnabled(true);
    expect(loadAutoRotationEnabled()).toBe(true);
    expect(loadScreenOrientationMode()).toBe("auto");

    saveAutoRotationEnabled(false);
    expect(loadAutoRotationEnabled()).toBe(false);
    expect(loadScreenOrientationMode()).toBe("portrait");
  });

  it("persists explicit orientation modes", () => {
    saveScreenOrientationMode("landscape");
    expect(loadScreenOrientationMode()).toBe("landscape");
    expect(loadAutoRotationEnabled()).toBe(false);

    saveScreenOrientationMode("auto");
    expect(loadScreenOrientationMode()).toBe("auto");
    expect(loadAutoRotationEnabled()).toBe(true);
  });
});

describe("notification settings without localStorage", () => {
  let originalLocalStorage: Storage;

  beforeEach(() => {
    originalLocalStorage = global.localStorage;
    // @ts-expect-error intentionally removing storage for fallback coverage
    delete global.localStorage;
  });

  afterEach(() => {
    global.localStorage = originalLocalStorage;
  });

  it("falls back cleanly when storage is unavailable", () => {
    expect(loadNotificationVisibility()).toBe(DEFAULT_NOTIFICATION_VISIBILITY);
    expect(loadNotificationDurationMs()).toBe(DEFAULT_NOTIFICATION_DURATION_MS);
    expect(loadAutoRotationEnabled()).toBe(DEFAULT_AUTO_ROTATION_ENABLED);
    expect(loadScreenOrientationMode()).toBe(DEFAULT_SCREEN_ORIENTATION_MODE);

    expect(() => saveNotificationVisibility("all")).not.toThrow();
    expect(() => saveNotificationDurationMs(5000)).not.toThrow();
    expect(() => saveAutoRotationEnabled(true)).not.toThrow();
    expect(() => saveScreenOrientationMode("landscape")).not.toThrow();
  });
});
