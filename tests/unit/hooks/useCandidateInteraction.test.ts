/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useCandidateInteraction } from "@/hooks/useCandidateInteraction";
import {
  isCandidateInteractionActive,
  pinnedCandidateIds,
  resetCandidateInteractionForTests,
} from "@/lib/deviceDiscovery/candidateInteraction";

describe("useCandidateInteraction", () => {
  afterEach(resetCandidateInteractionForTests);

  it("publishes the interaction and its pinned cards while it is active", () => {
    renderHook(() => useCandidateInteraction("field", true, ["id:a", "id:b"]));

    expect(isCandidateInteractionActive()).toBe(true);
    expect([...pinnedCandidateIds()]).toEqual(["id:a", "id:b"]);
  });

  it("releases the interaction when the component that published it unmounts", () => {
    const { unmount } = renderHook(() => useCandidateInteraction("field", true, ["id:a"]));
    expect(isCandidateInteractionActive()).toBe(true);

    unmount();

    expect(isCandidateInteractionActive()).toBe(false);
    expect(pinnedCandidateIds().size).toBe(0);
  });

  it("releases the interaction when it ends while the component stays", () => {
    const { rerender } = renderHook(({ active }) => useCandidateInteraction("field", active), {
      initialProps: { active: true },
    });

    rerender({ active: false });

    expect(isCandidateInteractionActive()).toBe(false);
  });
});
