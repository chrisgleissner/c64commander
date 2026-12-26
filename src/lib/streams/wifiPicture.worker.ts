/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { WifiPictureDecoder } from "./wifiPictureDecoder";

const decoder = new WifiPictureDecoder();
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Uint8Array>) => void) | null;
  postMessage: (message: Uint8Array, transfer: Transferable[]) => void;
};

scope.onmessage = (event) => {
  const frame = decoder.decode(event.data);
  scope.postMessage(frame, [frame.buffer]);
};
