/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { connectionSurfaceCopy } from "@/lib/connection/connectionSurfaceCopy";

const variantIds = Object.keys(
  (parse(readFileSync(join(process.cwd(), "variants/variants.yaml"), "utf8")) as { variants: Record<string, unknown> })
    .variants,
);

describe.each(variantIds)("connectionSurfaceCopy for %s", (variantId) => {
  it("ends the Home card with a sentence that refers to the C64 as 'it'", () => {
    const { body } = connectionSurfaceCopy(variantId).homeCard;

    expect(body.endsWith("Everything above works without it.")).toBe(true);
  });
});
