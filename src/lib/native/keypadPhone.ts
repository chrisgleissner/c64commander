/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { addLog } from "@/lib/logging";
import { getPlatform } from "@/lib/native/platform";

export interface PhoneIdentity {
  readonly manufacturer: string;
  readonly device: string;
}

const KEYPAD_PHONE_MANUFACTURER = "commodore";
const KEYPAD_PHONE_DEVICE = "f671";

/** The keypad phone as Android names it: `Build.MANUFACTURER` and `Build.DEVICE`. */
export const isKnownKeypadPhone = ({ manufacturer, device }: PhoneIdentity): boolean =>
  manufacturer.trim().toLowerCase() === KEYPAD_PHONE_MANUFACTURER &&
  device.trim().toLowerCase() === KEYPAD_PHONE_DEVICE;

export const readKnownKeypadPhone = async (): Promise<boolean> => {
  if (getPlatform() !== "android") return false;
  try {
    const { getNativeDeviceIdentity } = await import("@/lib/native/diagnosticsBridge");
    return isKnownKeypadPhone(await getNativeDeviceIdentity());
  } catch (error) {
    addLog("warn", "Could not read the phone's identity to confirm the keypad phone", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return false;
  }
};
