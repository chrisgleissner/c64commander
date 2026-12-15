/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ReuProgressDialog } from "@/pages/home/dialogs/ReuProgressDialog";
import type { ReuProgressState } from "@/lib/reu/reuSnapshotTypes";

const progress = { title: "Saving REU", description: "Copying memory", progress: 40 } as ReuProgressState;

describe("ReuProgressDialog", () => {
  it("declares that Back does nothing, because the dialog cannot be closed while it works", () => {
    render(<ReuProgressDialog open progress={progress} />);

    expect(screen.getByTestId("reu-progress-dialog")).toHaveAttribute("data-back-action", "none");
  });
});
