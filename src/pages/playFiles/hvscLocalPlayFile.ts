/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { LocalPlayFile } from "@/lib/playback/playbackRouter";

/**
 * A library song as a playable file, read from the library once however often it is asked for.
 *
 * Starting a tune reads it three times (its metadata, its ROM needs, the engine), each a round trip
 * to the native library on a busy thread. Every caller gets its own copy: the engine hands its
 * buffer to a worker, which detaches it. A failed read is not kept, so the next caller tries again.
 */
export const createHvscLocalPlayFile = (
  path: string,
  name: string,
  readSong: (path: string) => Promise<Uint8Array>,
): LocalPlayFile => {
  let bytes: Promise<Uint8Array> | null = null;
  return {
    name,
    webkitRelativePath: path,
    lastModified: Date.now(),
    arrayBuffer: async () => {
      bytes ??= readSong(path).catch((error: unknown) => {
        bytes = null;
        throw error;
      });
      return (await bytes).slice().buffer;
    },
  };
};
