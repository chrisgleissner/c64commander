/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { describe, expect, it } from "vitest";

import { STATIC_SEARCH_ENTRIES } from "@/generated/searchIndex";
import { getSearchEntries, staticSearchEntriesLoaded } from "@/lib/search/registry";

describe("search registry tier 0", () => {
  it("holds every static entry once the separately loaded index has arrived", async () => {
    await staticSearchEntriesLoaded;

    const ids = new Set(getSearchEntries().map((entry) => entry.id));
    expect(STATIC_SEARCH_ENTRIES.every((entry) => ids.has(entry.id))).toBe(true);
    expect(STATIC_SEARCH_ENTRIES.length).toBeGreaterThan(0);
  });
});
