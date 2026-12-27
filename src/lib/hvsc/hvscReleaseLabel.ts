/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import type { HvscArchiveRelease } from "./hvscTypes";

const releaseDateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

export const formatHvscRelease = ({ type, version, date }: HvscArchiveRelease) =>
  `${type === "update" ? "Update to " : ""}HVSC #${version}${date ? `, released ${releaseDateFormat.format(new Date(date))}` : ""}`;
