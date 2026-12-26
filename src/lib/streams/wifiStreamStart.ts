/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** The questions around the start of a Wi-Fi stream: where it has to go, who has it now and who sends it. */

import { getC64API } from "@/lib/c64api";
import { addLog } from "@/lib/logging";
import { StreamInUseError, WifiStreamError, logDetails, wifiStreamRefusal } from "./streamLinkErrors";
import type { StreamName, StreamReceiver } from "./streamReceiver";
import { wifiStreamDestination } from "./wifiStreamDestination";
import { findWifiStream, hasNoStreamList, holderName } from "./wifiStreamHolder";

export const findDestination = async (destination: string, noEthernet: boolean): Promise<string> => {
  let cause: unknown = null;
  try {
    const target = await wifiStreamDestination(destination, getC64API().getDeviceHost());
    if (target) return target;
  } catch (error) {
    cause = error;
    addLog("warn", "Live View: could not find out which address the C64 has to send to", logDetails(error));
  }
  throw new WifiStreamError("no-address", noEthernet, cause);
};

/**
 * The other receiver that loses its stream through this start, or null. Throws unless the user agreed to that. A C64
 * that cannot list its streams is asked to start anyway, and says itself why it cannot. One that does not answer is
 * not, because then nobody knows whose stream the start would end.
 */
export const receiverToEnd = async (
  stream: StreamName,
  target: string,
  own: string | undefined,
  mayEnd: string | null,
  noEthernet: boolean,
): Promise<string | null> => {
  let receiver: string | null;
  try {
    receiver = (await findWifiStream(getC64API(), stream))?.ip ?? null;
  } catch (error) {
    if (hasNoStreamList(error)) return null;
    throw new WifiStreamError(wifiStreamRefusal(error), noEthernet, error);
  }
  if (receiver === null || receiver === target || receiver === own) return null;
  const name = holderName(receiver, target);
  if (name !== mayEnd) throw new StreamInUseError(stream, name);
  return receiver;
};

/** Whether the C64 ended a stream for a start that then failed, which it does for some failures only. */
export const hasEnded = async (stream: StreamName, receiver: string): Promise<boolean> => {
  try {
    return (await findWifiStream(getC64API(), stream))?.ip !== receiver;
  } catch (error) {
    addLog("info", "Live View: the C64 did not list its streams", { ...logDetails(error), stack: undefined });
    return false;
  }
};

/** The packets come from the Wi-Fi address of the C64, which can differ from the one the app talks to. */
export const expectWifiSender = async (stream: StreamName, receiver: StreamReceiver | undefined): Promise<void> => {
  if (!receiver?.setExpectedSource) return;
  try {
    const source = (await findWifiStream(getC64API(), stream))?.source_ip;
    if (source) await receiver.setExpectedSource(source);
  } catch (error) {
    addLog("warn", "Live View: could not set the address that the Wi-Fi stream comes from", logDetails(error));
  }
};
