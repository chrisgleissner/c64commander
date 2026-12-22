// @vitest-environment jsdom
/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { PICK_OUTPUT } from "../../../tools/hil/pick_output.mjs";

type PageOptions = { transport: "Play" | "Stop"; stops?: boolean };

/** The Play page as the gate meets it: a loaded tune is launched again when the output changes. */
const openPlayPage = ({ transport, stops = true }: PageOptions) => {
  document.body.innerHTML = `
    <button data-testid="playlist-play" aria-label="${transport}"></button>
    <button data-testid="playback-engine-toggle" data-engine="local"></button>`;
  const button = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
  const events: string[] = [];
  button("playlist-play").addEventListener("click", () => {
    const wasLoaded = button("playlist-play").getAttribute("aria-label") === "Stop";
    events.push(wasLoaded ? "stop" : "play");
    if (wasLoaded) button("playlist-play").setAttribute("aria-label", stops ? "Play" : "Stopping…");
  });
  button("playback-engine-toggle").addEventListener("click", () => {
    const option = document.createElement("button");
    option.dataset.testid = "playback-listen-both";
    option.addEventListener("click", () => {
      events.push("output chosen");
      if (button("playlist-play").getAttribute("aria-label") !== "Play") events.push("loaded tune launched again");
    });
    document.body.append(option);
  });
  return events;
};

const pickBoth = (): Promise<string | null> =>
  new Function(`const wait=async()=>{};const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
    ${PICK_OUTPUT} return pickOutput("playback-listen-both","Remote");`)();

afterEach(() => {
  document.body.innerHTML = "";
});

describe("choosing the output a playback stage grades", () => {
  it("stops the loaded tune first, so the app does not launch it again on the new output", async () => {
    const events = openPlayPage({ transport: "Stop" });
    expect(await pickBoth()).toBeNull();
    expect(events).toEqual(["stop", "output chosen"]);
  });

  it("does not press the transport button when nothing is loaded, because it would start a tune", async () => {
    const events = openPlayPage({ transport: "Play" });
    expect(await pickBoth()).toBeNull();
    expect(events).toEqual(["output chosen"]);
  });

  it("reports a tune that does not stop and leaves the output alone", async () => {
    const events = openPlayPage({ transport: "Stop", stops: false });
    expect(await pickBoth()).toMatch(/did not stop \(the transport button reads Stopping…\)/);
    expect(events).toEqual(["stop"]);
  });

  it("is what every playback stage of the merge gate uses", () => {
    const gate = readFileSync("tools/hil/merge_gate.mjs", "utf8");
    expect(gate).toContain('import { PICK_OUTPUT } from "./pick_output.mjs"');
    expect(gate.match(/^\$\{PICK_OUTPUT\}$/gm)).toHaveLength(2);
  });
});
