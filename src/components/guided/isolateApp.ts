/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/** Takes the app out of reach while a guide is up, and returns what puts it back as it was. */
export const isolateApp = (): (() => void) | undefined => {
  const root = document.getElementById("root");
  if (!root) return undefined;
  const previousHidden = root.getAttribute("aria-hidden");
  const wasInert = root.hasAttribute("inert");
  root.setAttribute("aria-hidden", "true");
  root.setAttribute("inert", "");
  return () => {
    if (previousHidden === null) root.removeAttribute("aria-hidden");
    else root.setAttribute("aria-hidden", previousHidden);
    if (!wasInert) root.removeAttribute("inert");
  };
};
