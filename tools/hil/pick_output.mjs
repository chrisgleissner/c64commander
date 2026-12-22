/* C64 Commander — GPL-3.0-or-later, Copyright (C) 2026 Christian Gleissner. */

/**
 * A JS fragment defining `pickOutput(id, label)`, which returns null or an error string. It needs `q` and `wait`.
 * It stops the loaded tune first: the app launches a loaded tune again on a newly chosen output, and the gate
 * then took that tune's clock for its own and recorded before its tone had started.
 */
export const PICK_OUTPUT = `const stopLoadedTune=async()=>{
  const label=()=>q("playlist-play")?.getAttribute("aria-label");
  if(label()==="Stop") q("playlist-play").click();
  for(let i=0;i<40&&label()!=="Play";i++) await wait(200);
  return label()==="Play"?null:"the loaded tune did not stop (the transport button reads "+label()+")";
};
const pickOutput=async(id,label)=>{
  const stopError=await stopLoadedTune();
  if(stopError) return stopError;
  let e=q(id);
  if(!e){
    const t=q("playback-engine-toggle");
    if(!t) return "the output button is not on the page";
    t.click();await wait(900);
    e=q(id);
  }
  if(!e) return "the "+label+" output option is not on the page";
  e.click();await wait(1200);
  return null;};`;
