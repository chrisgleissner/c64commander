/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

export const isUltimateProduct = (product: string | null | undefined) => {
  const normalized = (product?.trim().toLowerCase() ?? "").replace(/[^a-z0-9]+/g, "");
  return normalized.includes("ultimate") || normalized === "c64u";
};
