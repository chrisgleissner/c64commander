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

/** The caller no longer wanted the switch: nothing of it was committed, or it was undone before this was returned. */
export const SAVED_DEVICE_SWITCH_CANCELED: CanceledSavedDeviceSwitch = Object.freeze({ canceled: true });

export const isCanceledSavedDeviceSwitch = (value: unknown): value is CanceledSavedDeviceSwitch =>
  value === SAVED_DEVICE_SWITCH_CANCELED;
