/* C64 Commander — GPL-3.0-or-later, Copyright (C) 2026 Christian Gleissner. */

/**
 * The Ultimate's own Joystick Swapper, held at Normal while a harness steers the C64.
 *
 * Measured on a C64 Ultimate with firmware 1.2.1: the setting also applies to the ports `machine:input`
 * drives. With Swapped, a direction relayed to port 2 arrives on port 1, so a program reading $DC00 sees
 * no input at all although every relay request succeeds.
 */

const ITEM = "Joystick Swapper";
const CATEGORY = "U64 Specific Settings";
export const UNSWAPPED = "Normal";

/** Reads and writes the setting over REST. `read` resolves to null on a device without the item. */
export const joystickSwapperClient = ({ host, headers = {}, fetchImpl = fetch }) => {
  const url = `http://${host}/v1/configs/${encodeURIComponent(CATEGORY)}/${encodeURIComponent(ITEM)}`;
  return {
    read: async () => {
      const response = await fetchImpl(url, { headers });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`reading ${ITEM} -> HTTP ${response.status}`);
      const body = await response.json();
      return body?.[CATEGORY]?.[ITEM]?.current ?? null;
    },
    write: async (value) => {
      const response = await fetchImpl(`${url}?value=${encodeURIComponent(value)}`, { method: "PUT", headers });
      const errors = (await response.json().catch(() => ({})))?.errors ?? [];
      if (!response.ok || errors.length) {
        throw new Error(`setting ${ITEM} to ${value} -> HTTP ${response.status} ${errors.join("; ")}`.trim());
      }
    },
  };
};

/**
 * Run `body` with the ports unswapped and put the found value back however it ends. `body` receives a
 * note for the stage's result line, empty when nothing had to be changed.
 */
export const withJoystickPortsUnswapped = async (swapper, body, warn = console.error) => {
  const found = await swapper.read();
  if (found === null || found === UNSWAPPED) return body("");
  try {
    await swapper.write(UNSWAPPED);
    return await body(`, ${ITEM} was ${found}, set to ${UNSWAPPED} for this stage`);
  } finally {
    try {
      await swapper.write(found);
    } catch (error) {
      warn(`  WARN could not put ${ITEM} back to ${found}: ${error instanceof Error ? error.stack : String(error)}`);
    }
  }
};
