/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { STATIC_SEARCH_ENTRIES } from "@/generated/searchIndex";
import { resolveSearchHandler } from "@/lib/search/handlers";
import { scoreTerm, toScorableText } from "@/lib/search/score";
import { getWelcomeMode, isWelcomeActive, resetWelcomeSessionForTests } from "@/lib/welcome/welcomeSession";

const entry = STATIC_SEARCH_ENTRIES.find((candidate) => candidate.id === "action.connect-c64");

describe("Connect your C64 in app search", () => {
  beforeEach(() => resetWelcomeSessionForTests());

  it("is an action that needs no connected device, so it is never disabled", () => {
    expect(entry?.titleDefault).toBe("Connect your C64");
    expect(entry?.requires ?? []).toEqual([]);
    expect(entry?.target).toEqual({ kind: "action", handlerId: "openConnectWizard" });
  });

  it.each(["connect", "setup", "wizard", "wifi", "wi-fi", "find", "not working", "cable"])(
    "is found by the word '%s'",
    (term) => {
      const found = scoreTerm(
        toScorableText({ title: entry!.titleDefault, subtitle: entry!.subtitleDefault, keywords: entry!.keywords }),
        term,
      );
      expect(found, term).toBeGreaterThan(0);
    },
  );

  it("opens the connection wizard by hand", () => {
    resolveSearchHandler("openConnectWizard")!({ navigate: () => undefined, currentPath: "/" });

    expect(isWelcomeActive()).toBe(true);
    expect(getWelcomeMode()).toBe("manual");
  });
});
