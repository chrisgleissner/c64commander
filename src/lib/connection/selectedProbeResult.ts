/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export type ProbeRequestOptions = { signal?: AbortSignal; timeoutMs?: number };

/** "selection-changed": another device was selected while the probe ran, so it says nothing about either device. */
export type SelectedProbeResult = "reachable" | "unreachable" | "selection-changed";
