const LIVE_VIEW = "live-view-card";
const PLAYBACK = "play-section-playback";
const PLAYBACK_SETTINGS = "play-section-playback-settings";

const pageScript = (body) => `(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
const toggle=(card)=>card?.querySelector('button[aria-expanded][aria-controls]');
${body}})()`;

export const createGateCards = (js) => {
  const opened = new Map();

  const open = async (tab, id, missing) => {
    const state = await js(
      pageScript(`const card=q(${JSON.stringify(id)});
if(!card){
  const sidPlayer=${id === LIVE_VIEW}&&!q("tab-home")&&q("tab-play");
  return JSON.stringify({error:sidPlayer?"the app is in SID Player mode; switch to Full App before running the gate":${JSON.stringify(missing)}});
}
if(card.getAttribute("data-force-closed")==="true")
  return JSON.stringify({error:"Home is in its offline arrangement, so the Live View card cannot open - the rig is not connected to its C64"});
card.scrollIntoView({block:"center"});await wait(400);
const button=toggle(card);
const changed=button?.getAttribute("aria-expanded")==="false";
if(changed){button.click();await wait(800);card.scrollIntoView({block:"center"});await wait(400);}
return JSON.stringify({opened:changed});`),
    );
    if (state.error) throw new Error(state.error);
    if (state.opened) opened.set(id, tab);
  };

  const close = async (id, tab) => {
    const state = await js(
      pageScript(`const tab=q(${JSON.stringify(tab)});
if(tab&&tab.getAttribute("aria-current")!=="page"){tab.click();await wait(2000);}
const button=toggle(q(${JSON.stringify(id)}));
if(!button)return JSON.stringify({closed:false});
if(button.getAttribute("aria-expanded")==="true"){button.click();await wait(400);}
return JSON.stringify({closed:button.getAttribute("aria-expanded")==="false"});`),
    );
    if (!state.closed) throw new Error(`could not close ${id}`);
  };

  return {
    openLiveView: () => open("tab-home", LIVE_VIEW, "the Live View card is not on Home"),
    openPlayback: () => open("tab-play", PLAYBACK, "the Playback controls card is not on the Play page"),
    openPlaybackSettings: () =>
      open("tab-play", PLAYBACK_SETTINGS, "the Playback settings card is not on the Play page"),
    takeRestoreSteps: () => {
      const steps = [...opened].reverse().map(([id, tab]) => [id, tab, () => close(id, tab)]);
      opened.clear();
      return steps;
    },
  };
};
