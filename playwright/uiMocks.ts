/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { TOUR_STATE_KEY, TOUR_TAKEN_STATE, WELCOME_DONE_STATE, WELCOME_STATE_KEY } from "./tourState";
import { ensureValidSidBase64 } from "./sidFixture";
import { variant } from "../src/generated/variant";

type UiMockSeedOptions = {
  seedFeatureFlagsByDefault?: boolean;
  clearStorageBeforeSeeding?: boolean;
};

type InitialSnapshotConfigUpdates = Record<string, Record<string, string | number>>;

type InitialSnapshotConfigSeedWindow = Window & {
  __c64uInitialSnapshotConfigUpdates?: Record<string, InitialSnapshotConfigUpdates>;
};

type HvscFixture = {
  version: number;
  songs: Array<{
    virtualPath: string;
    fileName: string;
    dataBase64: string;
    durationSeconds?: number;
    durations?: number[];
  }>;
};

/**
 * Record the first-run tour as taken, before the first navigation.
 *
 * The tour is a full-screen overlay that opens on a launch where nothing has been recorded, and it
 * routes to Home first, so on any other page it both covers and navigates away from what a walk is
 * there to drive. seedUiMocks writes the same key; this is for specs that run against a real server
 * and so do not seed anything else.
 */
export async function markTourTaken(page: Page) {
  await page.addInitScript(
    ({ tour, welcome }: { tour: string; welcome: string }) => {
      localStorage.setItem(TOUR_STATE_KEY, tour);
      localStorage.setItem(WELCOME_STATE_KEY, welcome);
    },
    { tour: TOUR_TAKEN_STATE, welcome: WELCOME_DONE_STATE },
  );
}

export async function dismissStartupDiscoveryDialog(page: Page) {
  const clickIfVisible = async (locator: Locator, label: string) => {
    const button = locator.first();
    let visible = false;
    try {
      visible = (await locator.count()) > 0 && (await button.isVisible());
    } catch (error) {
      console.warn(`Unable to inspect startup discovery ${label}.`, error);
      return false;
    }
    if (!visible) {
      return false;
    }

    try {
      const handle = await button.elementHandle();
      if (!handle) {
        return false;
      }
      await page.evaluate((node) => (node as HTMLElement).click(), handle);
      return true;
    } catch (error) {
      console.warn(`Startup discovery ${label} changed while being dismissed.`, error);
      try {
        if ((await locator.count()) === 0 || !(await button.isVisible())) {
          return true;
        }
      } catch (visibilityError) {
        console.warn(`Unable to recheck startup discovery ${label}.`, visibilityError);
        return true;
      }
      await button.click({ timeout: 5000, force: true, noWaitAfter: true });
      return true;
    }
  };

  const dismissButton = page.getByTestId("startup-device-discovery-dismiss");
  if (await clickIfVisible(dismissButton, "dismiss button")) {
    await dismissButton.waitFor({ state: "detached", timeout: 5000 });
    return true;
  }
  const closeButton = page.getByTestId("startup-device-discovery-close");
  const dismissed = await clickIfVisible(closeButton, "close button");
  if (dismissed) await closeButton.waitFor({ state: "detached", timeout: 5000 });
  return dismissed;
}

const configState = JSON.parse(
  fs.readFileSync(path.resolve("playwright/fixtures/c64u/configState.json"), "utf8"),
) as Record<string, Record<string, any>>;

const baselineFixture = JSON.parse(
  fs.readFileSync(path.resolve("playwright/fixtures/hvsc/baseline.json"), "utf8"),
) as HvscFixture;

const primarySong = baselineFixture.songs[0];
const fixtureBase64 = primarySong
  ? ensureValidSidBase64(primarySong.dataBase64, primarySong.durations?.length ?? 1)
  : "";

/**
 * The rest of the fixture, served alongside the primary song.
 *
 * `getHvscSong` used to know about one song only, so a test that wanted a tune
 * with real credits — a composer, a year, a publisher — had no way to ask for
 * one. These are additional; the primary song is untouched, so every existing
 * test sees exactly what it saw before.
 */
const additionalSongs = baselineFixture.songs.slice(1).map((entry, index) => ({
  id: index + 2,
  virtualPath: entry.virtualPath,
  fileName: entry.fileName,
  durationSeconds: entry.durationSeconds ?? 0,
  dataBase64: ensureValidSidBase64(entry.dataBase64, entry.durations?.length ?? 1),
}));

const buildSnapshotData = () => {
  const data: Record<string, any> = {};
  Object.entries(configState).forEach(([category, items]) => {
    const payloadItems: Record<string, any> = {};
    Object.entries(items).forEach(([name, entry]) => {
      payloadItems[name] = {
        selected: entry.value,
        options: entry.options ?? [],
        details: entry.details ?? undefined,
      };
    });
    data[category] = { [category]: { items: payloadItems }, errors: [] };
  });
  return data;
};

const initialSnapshot = {
  savedAt: new Date().toISOString(),
  data: buildSnapshotData(),
};

export const uiFixtures = {
  configState,
  initialSnapshot,
  fixtureBase64,
};

export async function seedInitialSnapshotConfig(page: Page, baseUrl: string, updates: InitialSnapshotConfigUpdates) {
  await page.addInitScript(
    ({ baseUrl: baseUrlArg, updates: updatesArg }: { baseUrl: string; updates: InitialSnapshotConfigUpdates }) => {
      type Snapshot = {
        data?: Record<string, Record<string, { items?: Record<string, { selected?: string | number }> }>>;
      };
      type ConfigUpdates = InitialSnapshotConfigUpdates;
      const snapshotKeys = Array.from(
        new Set([
          `c64u_initial_snapshot:${baseUrlArg}`,
          `c64u_initial_snapshot:${baseUrlArg.replace(/\/$/, "")}`,
          `c64u_initial_snapshot:${new URL(baseUrlArg).toString()}`,
        ]),
      );
      const updatesKeys = Array.from(
        new Set([
          `c64u_initial_snapshot_updates:${baseUrlArg}`,
          `c64u_initial_snapshot_updates:${baseUrlArg.replace(/\/$/, "")}`,
          `c64u_initial_snapshot_updates:${new URL(baseUrlArg).toString()}`,
        ]),
      );
      const mergeUpdates = (left: ConfigUpdates, right: ConfigUpdates) => {
        const merged: ConfigUpdates = { ...left };
        Object.entries(right).forEach(([category, items]) => {
          merged[category] = { ...(merged[category] ?? {}), ...items };
        });
        return merged;
      };

      const seededWindow = window as InitialSnapshotConfigSeedWindow;
      const seededUpdates = seededWindow.__c64uInitialSnapshotConfigUpdates?.[baseUrlArg] ?? {};
      let pendingUpdates = mergeUpdates(seededUpdates, updatesArg);
      seededWindow.__c64uInitialSnapshotConfigUpdates = {
        ...(seededWindow.__c64uInitialSnapshotConfigUpdates ?? {}),
        [baseUrlArg]: pendingUpdates,
      };

      const rawPendingUpdates = updatesKeys.map((updatesKey) => localStorage.getItem(updatesKey)).find(Boolean);
      if (rawPendingUpdates) {
        try {
          pendingUpdates = mergeUpdates(JSON.parse(rawPendingUpdates) as ConfigUpdates, updatesArg);
        } catch (error) {
          console.warn("Unable to parse seeded initial snapshot updates", error);
        }
      }
      updatesKeys.forEach((updatesKey) => localStorage.setItem(updatesKey, JSON.stringify(pendingUpdates)));

      const raw = snapshotKeys.map((snapshotKey) => localStorage.getItem(snapshotKey)).find(Boolean);
      if (!raw) return;
      try {
        const snapshot = JSON.parse(raw) as Snapshot;
        Object.entries(pendingUpdates).forEach(([category, items]) => {
          Object.entries(items).forEach(([itemName, value]) => {
            const item = snapshot.data?.[category]?.[category]?.items?.[itemName];
            if (item) {
              item.selected = value;
            }
          });
        });
        snapshotKeys.forEach((snapshotKey) => localStorage.setItem(snapshotKey, JSON.stringify(snapshot)));
      } catch (error) {
        console.warn("Unable to apply seeded initial snapshot updates", error);
      }
    },
    { baseUrl, updates },
  );
}

export async function seedUiMocks(page: Page, baseUrl: string, options: UiMockSeedOptions = {}) {
  const { seedFeatureFlagsByDefault = true, clearStorageBeforeSeeding = false } = options;
  const currentDeviceHostKey = `${variant.id}:device_host`;
  await page.addInitScript(
    ({
      baseUrl: baseUrlArg,
      songData,
      extraSongs,
      snapshot,
      seedFeatureFlagsByDefault: seedFeatureFlags,
      clearStorageBeforeSeeding: clearStorage,
      currentDeviceHostKey: currentDeviceHostKeyArg,
      tourTakenState,
      welcomeDoneState,
    }: {
      baseUrl: string;
      songData: string;
      extraSongs: Array<{
        id: number;
        virtualPath: string;
        fileName: string;
        durationSeconds: number;
        dataBase64: string;
      }>;
      snapshot: unknown;
      seedFeatureFlagsByDefault: boolean;
      clearStorageBeforeSeeding: boolean;
      currentDeviceHostKey: string;
      tourTakenState: string;
      welcomeDoneState: string;
    }) => {
      if (clearStorage) {
        localStorage.clear();
        sessionStorage.clear();
      }
      // The offer to finish setup opens a sheet over the page, which specs about anything else must not meet.
      if (!localStorage.getItem("c64u_repair_consent")) {
        localStorage.setItem("c64u_repair_consent", JSON.stringify({ "TEST-123": "declined" }));
      }

      const parseStoredPort = (value: string | null, fallback: number) => {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : fallback;
      };

      const applyInitialSnapshotConfigUpdates = (snapshotArg: unknown) => {
        type Snapshot = {
          data?: Record<string, Record<string, { items?: Record<string, { selected?: string | number }> }>>;
        };
        const mergeUpdates = (left: InitialSnapshotConfigUpdates, right: InitialSnapshotConfigUpdates) => {
          const merged: InitialSnapshotConfigUpdates = { ...left };
          Object.entries(right).forEach(([category, items]) => {
            merged[category] = { ...(merged[category] ?? {}), ...items };
          });
          return merged;
        };
        const updatesKeys = Array.from(
          new Set([
            `c64u_initial_snapshot_updates:${baseUrlArg}`,
            `c64u_initial_snapshot_updates:${baseUrlArg.replace(/\/$/, "")}`,
            `c64u_initial_snapshot_updates:${new URL(baseUrlArg).toString()}`,
          ]),
        );
        const seededUpdates =
          (window as InitialSnapshotConfigSeedWindow).__c64uInitialSnapshotConfigUpdates?.[baseUrlArg] ?? {};
        const rawUpdates = updatesKeys.map((updatesKey) => localStorage.getItem(updatesKey)).find(Boolean);
        if (!rawUpdates && Object.keys(seededUpdates).length === 0) return snapshotArg;
        try {
          const storedUpdates = rawUpdates ? (JSON.parse(rawUpdates) as InitialSnapshotConfigUpdates) : {};
          const configUpdates = mergeUpdates(seededUpdates, storedUpdates);
          const mutableSnapshot = snapshotArg as Snapshot;
          Object.entries(configUpdates).forEach(([category, items]) => {
            Object.entries(items).forEach(([itemName, value]) => {
              const item = mutableSnapshot.data?.[category]?.[category]?.items?.[itemName];
              if (item) {
                item.selected = value;
              }
            });
          });
          return mutableSnapshot;
        } catch (error) {
          console.warn("Unable to apply pending initial snapshot updates", error);
          return snapshotArg;
        }
      };

      const readSeededSavedDevice = () => {
        const savedDevicesRaw = localStorage.getItem("c64u_saved_devices:v1");
        if (!savedDevicesRaw) return null;
        try {
          const parsed = JSON.parse(savedDevicesRaw) as {
            selectedDeviceId?: string;
            devices?: Array<{
              id?: string;
              ftpPort?: number;
              telnetPort?: number;
              hasPassword?: boolean;
            }>;
          };
          const devices = Array.isArray(parsed.devices) ? parsed.devices : [];
          return devices.find((device) => device.id === parsed.selectedDeviceId) ?? devices[0] ?? null;
        } catch (error) {
          console.warn("Unable to read seeded saved device", error);
          return null;
        }
      };

      try {
        Object.defineProperty(window, "showDirectoryPicker", {
          configurable: true,
          writable: true,
          value: undefined,
        });
      } catch (error) {
        console.warn("Unable to clear showDirectoryPicker", error);
      }
      const routingWindow = window as Window & {
        __c64uExpectedBaseUrl?: string;
        __c64uAllowedBaseUrls?: string[];
        __c64uTestProbeEnabled?: boolean;
        __c64uSeedVerifiedIdentity?: () => Promise<void>;
        __c64uConnectionTestProbe?: {
          noteReachable: (
            host: string,
            source: "rest",
            deviceInfo: {
              product: string;
              firmware_version: string;
              fpga_version: string;
              core_version: string;
              hostname: string;
              unique_id: string;
              errors: string[];
            },
          ) => void;
        };
      };
      routingWindow.__c64uExpectedBaseUrl = baseUrlArg;
      routingWindow.__c64uTestProbeEnabled = true;
      const allowedBaseUrls = new Set<string>();
      if (Array.isArray(routingWindow.__c64uAllowedBaseUrls)) {
        routingWindow.__c64uAllowedBaseUrls.forEach((url) => {
          if (url) allowedBaseUrls.add(url);
        });
      }
      if (baseUrlArg) {
        allowedBaseUrls.add(baseUrlArg);
      }
      try {
        const ftpBridgeUrl = localStorage.getItem("c64u_ftp_bridge_url");
        if (ftpBridgeUrl) {
          allowedBaseUrls.add(ftpBridgeUrl);
        }
      } catch (error) {
        console.warn("Unable to read seeded FTP bridge URL", error);
      }
      routingWindow.__c64uAllowedBaseUrls = Array.from(allowedBaseUrls);
      const host = baseUrlArg?.replace(/^https?:\/\//, "");
      routingWindow.__c64uSeedVerifiedIdentity = async () => {
        const probe = routingWindow.__c64uConnectionTestProbe;
        if (!probe) {
          throw new Error("C64U connection test probe is not installed");
        }
        probe.noteReachable(baseUrlArg || host || "c64u", "rest", {
          product: "C64 Ultimate",
          firmware_version: "3.12.0",
          fpga_version: "1.0.0",
          core_version: "1.0.0",
          hostname: "c64u",
          unique_id: "TEST-123",
          errors: [],
        });
      };
      try {
        const seededSavedDevice = readSeededSavedDevice();
        const seededFtpPort = parseStoredPort(
          localStorage.getItem("c64u_ftp_port"),
          typeof seededSavedDevice?.ftpPort === "number" ? seededSavedDevice.ftpPort : 21,
        );
        const seededTelnetPort = parseStoredPort(
          localStorage.getItem("c64u_telnet_port"),
          typeof seededSavedDevice?.telnetPort === "number" ? seededSavedDevice.telnetPort : 64,
        );
        const preservedPassword = (
          window as Window & {
            __c64uSecureStorageOverride?: { password?: string | null };
          }
        ).__c64uSecureStorageOverride?.password;
        const hasPassword = localStorage.getItem("c64u_has_password") === "1" || preservedPassword != null;
        localStorage.removeItem("c64u_password");
        if (hasPassword && preservedPassword != null) {
          localStorage.setItem("c64u_has_password", "1");
          (
            window as Window & {
              __c64uSecureStorageOverride?: { password?: string | null };
            }
          ).__c64uSecureStorageOverride = {
            password: preservedPassword,
          };
        } else {
          localStorage.removeItem("c64u_has_password");
          delete (window as Window & { __c64uSecureStorageOverride?: unknown }).__c64uSecureStorageOverride;
        }
        let deviceHost = "c64u";
        let deviceHttpPort = 80;
        if (baseUrlArg) {
          try {
            const parsedUrl = new URL(baseUrlArg);
            deviceHost = parsedUrl.hostname || "c64u";
            deviceHttpPort = Number(parsedUrl.port) || 80;
          } catch (error) {
            console.warn("Unable to parse seeded mock base URL", error);
          }
        }
        const testDeviceId = "test-device-mock";
        localStorage.setItem(
          "c64u_saved_devices:v1",
          JSON.stringify({
            version: 1,
            selectedDeviceId: testDeviceId,
            devices: [
              {
                id: testDeviceId,
                name: "C64U",
                nameSource: "custom",
                host: deviceHost,
                httpPort: deviceHttpPort,
                ftpPort: seededFtpPort,
                telnetPort: seededTelnetPort,
                lastKnownProduct: "C64U",
                lastKnownHostname: deviceHost,
                lastKnownUniqueId: null,
                lastSuccessfulConnectionAt: null,
                lastUsedAt: null,
                hasPassword,
              },
            ],
            summaries: {},
            summaryLru: [],
            hasEverHadMultipleDevices: false,
          }),
        );
        localStorage.setItem("c64u_device_host", host || "c64u");
        localStorage.setItem("c64commander:device_host", host || "c64u");
        localStorage.setItem(currentDeviceHostKeyArg, host || "c64u");
        if (baseUrlArg) {
          localStorage.setItem("c64u_base_url", baseUrlArg);
        }
        localStorage.setItem("c64u_notification_visibility", "all");
        const snapshotText = JSON.stringify(applyInitialSnapshotConfigUpdates(snapshot));
        Array.from(
          new Set([
            `c64u_initial_snapshot:${baseUrlArg}`,
            `c64u_initial_snapshot:${baseUrlArg.replace(/\/$/, "")}`,
            `c64u_initial_snapshot:${new URL(baseUrlArg).toString()}`,
          ]),
        ).forEach((snapshotKey) => localStorage.setItem(snapshotKey, snapshotText));
        Array.from(
          new Set([
            `c64u_initial_snapshot_session:${baseUrlArg}`,
            `c64u_initial_snapshot_session:${baseUrlArg.replace(/\/$/, "")}`,
            `c64u_initial_snapshot_session:${new URL(baseUrlArg).toString()}`,
          ]),
        ).forEach((snapshotSessionKey) => sessionStorage.setItem(snapshotSessionKey, "1"));
        // Settings is a set of collapsible chapters, and a first visit opens only Connection.
        // Every spec that drives a Settings control is about that control, not about the
        // collapse, so the fixture starts from the state a returning user is in: all open.
        // The collapsed default has its own test in `settingsSections.spec.ts`.
        //
        // Settings' open/closed memory lives in the shared collapsibleSectionStore key
        // ("c64u_open_sections"), scoped per page ("settings:<id>"), not in a Settings-only
        // key. Seeding is still written only once: this init script re-runs on every
        // navigation, and writing unconditionally would overwrite a chapter the test had
        // just opened or closed, so no test could show that the choice survives leaving the
        // page. "Once" is judged by whether any "settings:" entry exists yet, rather than by
        // whether the shared key exists at all, because the key can already be non-empty
        // from another scope (e.g. Docs) seeded earlier in the same test - and unlike the
        // Settings-only key this one is never deleted out from under that check, so the
        // guard only fires on a page's genuine first visit to Settings.
        //
        // The real store (`collapsibleSectionStore.ts`) only ever persists this key as an
        // id -> open object; the bare array below is merely how THIS seed writes its very
        // first value. Reading it back with an array-only parse meant that the instant a
        // test toggled one section - converting the key to the real object shape - this
        // script stopped recognizing any "settings:" id as already seeded, and rewrote the
        // key as a fresh all-open array on the next navigation, silently discarding whatever
        // the test had just closed (a chapter closed on one visit did not stay closed on the
        // next). Parsing both shapes into one entries map, and always writing the object
        // shape back, keeps this guard correct once the real store has touched the key.
        (() => {
          // The store has two shapes and the guard has to read both. A bare array of open ids is
          // the legacy shape, and what this seed used to write; the app itself writes an object of
          // `{id: open}`, because it has to record an explicit close as well as an open. Reading
          // only the array shape meant the guard never fired once the app had written, so the seed
          // overwrote the state on the next navigation and reopened every chapter the test had
          // just closed — which is precisely what "still closed on the next visit" asserts.
          let parsed: unknown = [];
          try {
            parsed = JSON.parse(localStorage.getItem("c64u_open_sections") ?? "[]");
          } catch {
            parsed = [];
          }
          const entries: Record<string, boolean> = {};
          if (Array.isArray(parsed)) {
            for (const id of parsed) if (typeof id === "string") entries[id] = true;
          } else if (parsed && typeof parsed === "object") {
            for (const [id, open] of Object.entries(parsed as Record<string, unknown>)) {
              if (typeof open === "boolean") entries[id] = open;
            }
          }
          if (Object.keys(entries).some((id) => id.startsWith("settings:"))) return;
          const settingsIds = [
            "appearance",
            "connection",
            "diagnostics",
            "play-and-disk",
            "feature-group-stable",
            "feature-group-experimental",
            "sid-radio",
            "hvsc",
            "online-archive",
            "device-safety",
            "notifications",
            "about",
          ].map((id) => `settings:${id}`);
          // Written in the object shape the app uses, so a later read does not have to guess.
          for (const id of settingsIds) entries[id] = true;
          localStorage.setItem("c64u_open_sections", JSON.stringify(entries));
        })();
        /*
         * The first-run tour, marked as already taken.
         *
         * It is a full-screen overlay that opens on a launch where nothing has been recorded, and
         * every one of these tests starts from exactly that state — so without this it covers the
         * page each walk is there to drive. A test that wants to SEE the tour clears this key
         * itself; see playwright/tour.spec.ts.
         */
        localStorage.setItem("c64u_tour_state:v1", tourTakenState);
        localStorage.setItem("c64u_welcome_state:v1", welcomeDoneState);
        if (seedFeatureFlags) {
          localStorage.setItem("c64u_dev_mode_enabled", "1");
          localStorage.setItem("c64u_feature_flag:demo_mode_enabled", "1");
          localStorage.setItem("c64u_feature_flag:hvsc_enabled", "1");
          localStorage.setItem("c64u_feature_flag:commoserve_enabled", "1");
          localStorage.setItem("c64u_feature_flag:lighting_studio_enabled", "1");
          localStorage.setItem("c64u_feature_flag:ram_snapshots_enabled", "1");
        }
      } catch (error) {
        console.warn("Unable to seed UI mocks", error);
        return;
      }

      const listeners: Array<(event: any) => void> = [];
      const song = {
        id: 1,
        virtualPath: "/DEMOS/0-9/10_Orbyte.sid",
        fileName: "10_Orbyte.sid",
        durationSeconds: 77,
        dataBase64: songData,
      };

      window.__hvscMock__ = {
        addListener: (_event: string, listener: (event: any) => void) => {
          listeners.push(listener);
          return { remove: async () => {} };
        },
        getHvscStatus: async () => ({
          installedBaselineVersion: 83,
          installedVersion: 84,
          ingestionState: "ready",
          lastUpdateCheckUtcMs: Date.now(),
          ingestionError: null as string | null,
        }),
        getHvscCacheStatus: async () => ({
          baselineVersion: null as number | null,
          updateVersions: [] as number[],
        }),
        checkForHvscUpdates: async () => ({
          latestVersion: 84,
          installedVersion: 84,
          baselineVersion: null as number | null,
          requiredUpdates: [] as number[],
        }),
        installOrUpdateHvsc: async () => ({
          installedBaselineVersion: 83,
          installedVersion: 84,
          ingestionState: "ready",
          lastUpdateCheckUtcMs: Date.now(),
          ingestionError: null as string | null,
        }),
        cancelHvscInstall: async () => {},
        getHvscFolderListing: async ({ path }: { path: string }) => {
          const normalized = path || "/";
          if (normalized === "/") {
            return {
              path: "/",
              folders: ["/DEMOS/0-9"],
              songs: [] as Array<any>,
            };
          }
          if (normalized === "/DEMOS/0-9") {
            return {
              path: normalized,
              folders: [],
              songs: [
                {
                  id: song.id,
                  virtualPath: song.virtualPath,
                  fileName: song.fileName,
                  durationSeconds: song.durationSeconds,
                },
              ],
            };
          }
          return { path: normalized, folders: [], songs: [] };
        },
        getHvscSong: async ({ id, virtualPath }: { id?: number; virtualPath?: string }) => {
          const match = [song, ...extraSongs].find(
            (candidate) => candidate.id === id || candidate.virtualPath === virtualPath,
          );
          if (!match) throw new Error("Song not found");
          return {
            id: match.id,
            virtualPath: match.virtualPath,
            fileName: match.fileName,
            durationSeconds: match.durationSeconds,
            dataBase64: match.dataBase64,
          };
        },
        getHvscDurationByMd5: async () => ({
          durationSeconds: 42,
        }),
        getHvscDurationsByMd5: async () => ({
          durationsSeconds: [42],
        }),
      };
    },
    {
      baseUrl: baseUrl,
      songData: fixtureBase64,
      extraSongs: additionalSongs,
      snapshot: initialSnapshot,
      seedFeatureFlagsByDefault,
      clearStorageBeforeSeeding,
      currentDeviceHostKey,
      tourTakenState: TOUR_TAKEN_STATE,
      welcomeDoneState: WELCOME_DONE_STATE,
    },
  );
}
