/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export type SupersededSavedDeviceSwitch = { readonly superseded: true };

export const SAVED_DEVICE_SWITCH_SUPERSEDED: SupersededSavedDeviceSwitch = Object.freeze({ superseded: true });

export const isSupersededSavedDeviceSwitch = (value: unknown): value is SupersededSavedDeviceSwitch =>
  value === SAVED_DEVICE_SWITCH_SUPERSEDED;

export type CanceledSavedDeviceSwitch = { readonly canceled: true };

/** The caller no longer wanted the switch: it ended without a connection being claimed for it. */
export const SAVED_DEVICE_SWITCH_CANCELED: CanceledSavedDeviceSwitch = Object.freeze({ canceled: true });

export const isCanceledSavedDeviceSwitch = (value: unknown): value is CanceledSavedDeviceSwitch =>
  value === SAVED_DEVICE_SWITCH_CANCELED;

export const isOfflineSwitchResult = (
  value: unknown,
): value is { ok: false; error?: string | null; authRequired?: boolean } =>
  typeof value === "object" && value !== null && "ok" in value && (value as { ok?: unknown }).ok === false;

// The device answered but rejected the password (HTTP 401/403) — this is not the same
// failure as an unreachable device, and must not be reported as one (HARD9-028).
export const describeSwitchFailure = (
  verification: { error?: string | null; authRequired?: boolean },
  fallbackMessage: string,
): string =>
  verification.authRequired
    ? "The device rejected the password. Check the password and try again."
    : (verification.error ?? fallbackMessage);

/** The switch ended without connecting and without a failure to report: a newer choice or the caller took over. */
export const isUnfinishedSavedDeviceSwitch = (
  value: unknown,
): value is SupersededSavedDeviceSwitch | CanceledSavedDeviceSwitch =>
  isSupersededSavedDeviceSwitch(value) || isCanceledSavedDeviceSwitch(value);
