// @vitest-environment jsdom

import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createGateCards } from "../../../tools/hil/gate_cards.mjs";
import { restoreFoundState } from "../../../tools/hil/merge_gate.mjs";

const evaluate = async (expression: string) =>
  JSON.parse(await runInNewContext(expression, { document, setTimeout: (callback: () => void) => callback() }));

const addCard = (id: string, controlId: string, expanded: boolean) => {
  const card = document.createElement("section");
  card.dataset.testid = id;
  card.scrollIntoView = vi.fn();
  const toggle = document.createElement("button");
  toggle.setAttribute("aria-controls", `${id}-body`);
  const control = document.createElement("input");
  control.dataset.testid = controlId;
  const render = () => {
    toggle.setAttribute("aria-expanded", String(expanded));
    if (expanded) card.append(control);
    else control.remove();
  };
  toggle.onclick = () => {
    expanded = !expanded;
    render();
  };
  card.append(toggle);
  render();
  return { card, control };
};

describe("merge gate cards", () => {
  beforeEach(() => {
    document.body.replaceChildren();
  });

  it("mounts both closed Play card bodies before reading their controls and closes them after navigating back", async () => {
    const playback = addCard("play-section-playback", "playback-engine-toggle", false);
    const settings = addCard("play-section-playback-settings", "duration-input", false);
    const play = document.createElement("button");
    play.dataset.testid = "tab-play";
    play.onclick = () => {
      play.setAttribute("aria-current", "page");
      document.body.append(playback.card, settings.card);
    };
    document.body.append(play);
    play.click();
    const cards = createGateCards(evaluate);

    expect(playback.control.isConnected).toBe(false);
    await cards.openPlayback();
    expect(playback.control.isConnected).toBe(true);
    expect(settings.control.isConnected).toBe(false);
    await cards.openPlaybackSettings();
    expect(settings.control.isConnected).toBe(true);

    play.removeAttribute("aria-current");
    playback.card.remove();
    settings.card.remove();
    const warn = vi.fn();
    await restoreFoundState(cards.takeRestoreSteps(), warn);
    expect(warn).not.toHaveBeenCalled();
    expect(playback.card.isConnected).toBe(true);
    expect(playback.control.isConnected).toBe(false);
    expect(settings.control.isConnected).toBe(false);
    expect(cards.takeRestoreSteps()).toEqual([]);
  });

  it("restores Live View and leaves an initially open Playback controls card open", async () => {
    const liveView = addCard("live-view-card", "av-audio-toggle", false);
    const playback = addCard("play-section-playback", "playback-engine-toggle", true);
    document.body.append(liveView.card, playback.card);
    const cards = createGateCards(evaluate);

    await cards.openLiveView();
    await cards.openLiveView();
    await cards.openPlayback();
    expect(liveView.control.isConnected).toBe(true);

    await restoreFoundState(cards.takeRestoreSteps());
    expect(liveView.control.isConnected).toBe(false);
    expect(playback.control.isConnected).toBe(true);
  });

  it("asks for Full App in SID Player mode without interacting with the Play tab", async () => {
    document.body.innerHTML = '<button data-testid="tab-play">Play</button>';
    const click = vi.fn();
    document.querySelector("button")?.addEventListener("click", click);
    await expect(createGateCards(evaluate).openLiveView()).rejects.toThrow("SID Player mode; switch to Full App");
    expect(click).not.toHaveBeenCalled();
  });

  it("keeps the missing-card and offline errors distinct from SID Player mode", async () => {
    document.body.innerHTML =
      '<button data-testid="tab-home">Home</button><button data-testid="tab-play">Play</button>';
    const cards = createGateCards(evaluate);
    await expect(cards.openLiveView()).rejects.toThrow("the Live View card is not on Home");

    const { card } = addCard("live-view-card", "av-audio-toggle", false);
    card.dataset.forceClosed = "true";
    document.body.append(card);
    await expect(cards.openLiveView()).rejects.toThrow("Home is in its offline arrangement");
    expect(cards.takeRestoreSteps()).toEqual([]);
  });
});
