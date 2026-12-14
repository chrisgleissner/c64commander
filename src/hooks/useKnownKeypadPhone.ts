/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { useEffect, useState } from "react";
import { readKnownKeypadPhone } from "@/lib/native/keypadPhone";

let confirmation: Promise<boolean> | null = null;

/** False until Android has confirmed that the app runs on the keypad phone. Asked once per launch. */
export const useKnownKeypadPhone = (): boolean => {
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    let active = true;
    confirmation ??= readKnownKeypadPhone();
    void confirmation.then((value) => {
      if (active) setConfirmed(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return confirmed;
};

export const __resetKnownKeypadPhoneForTests = () => {
  confirmation = null;
};
