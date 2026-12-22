#!/usr/bin/env node
/*
 * C64 Commander - Configure and control your Commodore 64 Ultimate over your local network
 * Copyright (C) 2026 Christian Gleissner
 *
 * Licensed under the GNU General Public License v3.0 or later.
 * See <https://www.gnu.org/licenses/> for details.
 */

/**
 * The hardware merge gate: what a Pixel 4 and a real Ultimate have to agree on before a PR lands.
 *
 * WHY THIS EXISTS AS ONE COMMAND
 *
 * The properties below have all shipped broken at least once while every automated test was
 * green, because each of them lives somewhere CI cannot go: a real Wi-Fi link, a real speaker,
 * a real AudioTrack, a real CIA. They were checked by hand, in different orders, with different
 * stimuli, and the results were compared against memories of previous runs. That is not a gate.
 * This runs them in a fixed order with fixed stimuli, prints one table, and exits non-zero if
 * anything regressed.
 *
 * WHAT IT COVERS, AND WHY EACH ONE NEEDS HARDWARE
 *
 *   preflight   The rig itself: phone attached, Ultimate answering, WebView reachable, and the
 *               speaker neither muted nor loud. Every later stage misreads a bad rig as a defect.
 *   input       A held direction keeps moving the C64, and the key-to-direction mapping survives
 *               rotation. Needs the CIA at the far end of the relay.
 *   search-latency
 *               Keystroke to painted list in the search overlay, 120 samples, p95 under 100 ms.
 *               Needs the real handset: a shared CI runner cannot settle a latency budget.
 *   wire        What the Ultimate SENDS, measured on the host's own link. Rules the network in or
 *               out BEFORE anything is blamed on the app — the single most common wrong turn here.
 *   av-clarity  The tone ladder as it comes out of the phone's speaker, graded per note for
 *               length, pitch, dropouts and progression. Needs a microphone in the room.
 *   av-latency  How long a sound takes to get from the Ultimate to the air. Needs both at once.
 *   sid-remote  A SID played by the Ultimate, heard through the mirror.
 *   sid-local   The same tune rendered by the on-device engine. The two paths reach the speaker
 *               through different code and have sounded materially different before.
 *   crossfade   The join between two tunes: seamless, gapped, hard cut or ragged. A moving piece
 *               of music cannot settle this and neither can listening once.
 *
 * AUDIO DISCIPLINE — this runs in someone's room
 *
 * Every audible second here is heard by whoever is sitting next to the phone. So:
 *
 *   - The phone is set to {@link GATE_VOLUME} of 25 for the run and put back afterwards, and the
 *     gate REFUSES to run above {@link MAX_VOLUME}. The graders are band-limited to 300-6000 Hz,
 *     where the room's noise floor is ~30 dB below its broadband value, so a quiet phone still
 *     measures (AGENTS.md records 27 dB median SNR at volume 10 with the mic at the grille).
 *   - Each stage plays for only as long as its grader needs, and the C64 is SILENCED between
 *     stages rather than left running. The total audible time is reported at the end so it can
 *     be argued down.
 *   - `--quiet-check` runs everything that makes no sound and skips the rest, for iterating on a
 *     non-audio change without disturbing anyone.
 *
 * USAGE
 *
 *   node tools/hil/merge_gate.mjs [--host c64u] [--iface <host ip>] [--only input,wire]
 *                                [--quiet-check] [--volume 5] [--tone-volume 8] [--json artifacts/hil-gate.json]
 *                                [--keep-dir artifacts/gate-runs] [--target auto|handset|pixel]
 *
 * `--target auto` (the default) drives the keypad handset when droidctl lists it as ready, and the
 * Pixel otherwise. On the handset the gate forwards the WebView itself, and the stages that need
 * the microphone at the Pixel's speaker, or control of the phone's media volume, are reported as
 * skipped with the reason. See gate_target.mjs.
 *
 * `--keep-dir` keeps each run's evidence in `<dir>/<timestamp>-<host>/<stage>/`: the microphone
 * recordings, the wire capture taken over the same span, each probe's full output, and the app's
 * own audio pipeline stats sampled during the audio stages. Without it, recordings go to `--tmp`
 * and the next run overwrites them.
 *
 * Requires: the branch's APK installed and foregrounded on the phone being driven (the `c64u-remote`
 * edition on the handset, the default edition on the Pixel); on the Pixel, the WebView DevTools
 * forwarded with droid_device.forward_webview (see the `hil-attach` skill); the Ultimate reachable;
 * and, for the audio stages, a microphone in front of the Pixel.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createDroidDevice, listDroidTargetReport } from "./droidctl_device.mjs";
import {
  DROIDCTL_FREE_STAGES,
  assertPageApp,
  controlsVolume,
  inputLayoutFor,
  preparePhone,
  resolveGatePlan,
  runPhases,
} from "./gate_target.mjs";
import { percentile } from "./percentile.mjs";
import { createGateEvidence } from "./gate_evidence.mjs";

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");

const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);

const HOST = arg("host", "c64u");
const PASSWORD = arg("password", "pwd");
const CDP_PORT = arg("cdp-port", "9333");
const IFACE = arg("iface", "");
const JSON_OUT = arg("json", "");
const QUIET = flag("quiet-check");
const ONLY = arg("only", "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * The volume the audible stages run at, and the ceiling the gate will not cross.
 *
 * The ceiling is not a tuning parameter. Someone sits next to this phone, and an earlier agent
 * raised the volume to improve a measurement and had to be stopped. If a grader cannot read a
 * signal at this level, the answer is a better grader or a closer microphone.
 */
const GATE_VOLUME = Number(arg("volume", "5"));
const MAX_VOLUME = 10;

/** The Ultimate answers 401 to every call when it has a password and the header is absent. */
const authHeaders = PASSWORD ? { "X-Password": PASSWORD } : {};

/** Forwarded to every child that talks to the Ultimate, so one `--password` covers the whole run. */
const passwordArgs = PASSWORD ? ["--password", PASSWORD] : [];

/**
 * Arguments shared by the two input harnesses.
 *
 * The parent gate and its harnesses must inspect the same foreground WebView.  In
 * particular, a caller using a non-default CDP forward (as droidctl does) must
 * not leave a child connected to the legacy default port 9333.
 */
export const inputHarnessArgs = (script, host, password, cdpPort) => [
  path.join("tools", "hil", script),
  "--host",
  host,
  ...password,
  "--cdp-port",
  cdpPort,
];

const MIC_DEVICE = arg("device", "plughw:CARD=SF558,DEV=0");
const TMP = arg("tmp", "/tmp");
const evidence = createGateEvidence({
  keepDir: arg("keep-dir", ""),
  host: HOST,
  tmp: TMP,
  cdpPort: CDP_PORT,
  repo: REPO,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/*
 * Every phone operation goes through droidctl, which names its target on every call. Through it the
 * gate steps the media volume with key events and reads `wm size`; with a CI emulator attached
 * alongside the phone, a call without a target could pick the wrong one. ANDROID_SERIAL is honoured
 * as the default for `--serial`.
 */
const SERIAL = arg("serial", process.env.ANDROID_SERIAL ?? "");
/** `auto` drives the keypad handset when it is attached, and the Pixel for what it cannot run. */
const TARGET_MODE = arg("target", "auto");
const MODE_EXPLICIT = argv.includes("--target");
/** The phones this run uses (gate_target.mjs), or null on a run that needs no droidctl. */
let plan = null;
/** The phone the current phase drives. Every phone operation goes to it. */
let active = null;
const devices = {};
const phone = () => {
  // Resolved on first use, not at module load: this file exports pure parsers that unit tests
  // import on a machine with no device attached.
  if (!active) throw new Error("this stage needs a phone, and none is bound (droidctl was not used)");
  const bound = active;
  devices[bound.kind] ??= createDroidDevice({
    choose: (targets) => targets.find((target) => target.targetId === bound.targetId),
  });
  return devices[bound.kind];
};

const run = async (command, args, { timeoutMs = 600_000, env } = {}) => {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd: REPO,
      timeout: timeoutMs,
      maxBuffer: 1 << 24,
      env: { ...process.env, ...env },
    });
    return { ok: true, out: `${stdout}${stderr}` };
  } catch (error) {
    return { ok: false, out: `${error.stdout ?? ""}${error.stderr ?? ""}${error.message ?? ""}` };
  }
};

/** The balanced `open`..`close` span starting at `from`, ignoring brackets inside strings. */
const sliceBalanced = (text, from, open, close) => {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(from, i + 1);
    }
  }
  throw new Error("the grader's JSON never closed");
};

const js = async (expression) => {
  const { stdout } = await execFileAsync("node", [path.join(REPO, "scripts", "bughunt-cdp.mjs"), "eval", expression], {
    env: { ...process.env, CDP_PORT },
    maxBuffer: 1 << 22,
  });
  try {
    return JSON.parse(stdout.trim());
  } catch {
    return stdout.trim();
  }
};

/**
 * Put Listen and Watch where a stage needs them.
 *
 * The audible stages grade what comes out of the speaker, so they need Listen on — and the
 * clarity stage needs Watch on too, because contention with the video multicast is the condition
 * it exists to catch. A fresh install starts with both off, so a gate that assumed the mirror was
 * already live graded silence and reported it as a parse failure.
 */
/**
 * Read Listen and Watch without changing them, so the run can put them back.
 *
 * The card has to be OPENED first, the same way setMirror already does it: Live View is a
 * collapsible card, its toggles are not in the tree while it is closed, and Home now also draws
 * every device card closed while nothing is connected. A card left closed reported the toggles as
 * missing, which reads as a broken build rather than as a rig that is not talking to its machine.
 */
const readMirror = async () => {
  const state = await js(`(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
q("tab-home")?.click();await wait(1800);
const card=q("live-view-card"); if(!card) return JSON.stringify({error:"the Live View card is not on Home"});
card.scrollIntoView({block:"center"});await wait(300);
if(card.getAttribute("data-force-closed")==="true")
  return JSON.stringify({error:"Home is in its offline arrangement, so the Live View card cannot open - the rig is not connected to its C64"});
const toggle=card.querySelector('button[aria-expanded="false"][aria-controls]');
if(toggle){toggle.click();await wait(800);card.scrollIntoView({block:"center"});await wait(400);}
const audio=q("av-audio-toggle"), video=q("av-video-toggle");
if(!audio||!video) return JSON.stringify({error:"the mirror toggles are not on the Live View card"});
return JSON.stringify({audio:audio.getAttribute("aria-pressed")==="true",
  video:video.getAttribute("aria-pressed")==="true"});})()`);
  if (state.error) throw new Error(state.error);
  return { audio: state.audio, video: state.video };
};

/**
 * The script that sets how the page asks the Ultimate to stream. Exported so the value that reaches
 * the page can be tested: the app reads "multicast" and treats anything else as unicast.
 */
export const streamTransportScript = (transport) => {
  if (transport !== "unicast" && transport !== "multicast") throw new Error(`unknown stream transport "${transport}"`);
  return `(()=>{localStorage.setItem("c64u_stream_transport","${transport}");return 1})()`;
};

/**
 * Run `body` with the mirror asking for the multicast groups, and put the app back on unicast after.
 *
 * The app always asks for a stream sent straight to the phone, which a PC cannot see. `wire` and
 * `av-latency` measure the stream from the PC, so they need it in the groups. The mirror is stopped
 * first and restarted by the stage, because the transport is read when a stream starts.
 */
const withMulticastTransport = async (body) => {
  await setMirror({ video: false, audio: false });
  await js(streamTransportScript("multicast"));
  try {
    return await body();
  } finally {
    await setMirror({ video: false, audio: false });
    await js(streamTransportScript("unicast"));
  }
};

const setMirror = async ({ video, audio }) => {
  const state = await js(`(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
q("remote-input-restore-chrome")?.click();await wait(300);
q("remote-input-close")?.click();await wait(800);
q("tab-home")?.click();await wait(2000);
const card=q("live-view-card");
if(!card) return JSON.stringify({error:"the Live View card is not on Home"});
card.scrollIntoView({block:"center"});await wait(400);
if(card.getAttribute("data-force-closed")==="true")
  return JSON.stringify({error:"Home is in its offline arrangement, so the Live View card cannot open - the rig is not connected to its C64"});
// Live View is a collapsible card and is closed on a first visit, so the mirror toggles are not
// in the tree until it is opened. The toggle is a button that says it is not expanded.
const toggle=card.querySelector('button[aria-expanded="false"][aria-controls]');
if(toggle){toggle.click();await wait(800);card.scrollIntoView({block:"center"});await wait(400);}
for(const [id,want] of [["av-audio-toggle",${audio}],["av-video-toggle",${video}]]){
  const b=q(id); if(!b) return JSON.stringify({error:id+" is not on the card"});
  if((b.getAttribute("aria-pressed")==="true")!==want){
    b.click();
    // A stop is shown only once the Ultimate has answered it, which took 3.3 s on a busy device.
    for(let i=0;i<40&&(q(id)?.getAttribute("aria-pressed")==="true")!==want;i++)await wait(250);
    await wait(500);
  }
}
return JSON.stringify({audio:q("av-audio-toggle")?.getAttribute("aria-pressed"),
  video:q("av-video-toggle")?.getAttribute("aria-pressed")});})()`);
  if (state.error) throw new Error(state.error);
  if ((state.audio === "true") !== audio || (state.video === "true") !== video) {
    throw new Error(`the mirror would not go to audio=${audio} video=${video} (got ${state.audio}/${state.video})`);
  }
  // The pipeline needs a moment to open its socket and start filling before anything is graded.
  await sleep(3000);
};

/**
 * Leave the ROOM silent, so nothing plays while nothing is measuring.
 *
 * Two sources, and resetting the C64 only covers one of them. On-device playback renders on the
 * PHONE, so a stage that ended with a tune playing there — or that failed before its own pause —
 * left it playing through every stage that followed. Measured: with the phone still playing the
 * 550 Hz tone, a "room noise" recording read -16.1 dBFS RMS with 549.7 Hz as its loudest content,
 * and the crossfade grader answered "INCONCLUSIVE — the low tone is only 1.0x its own noise" on a
 * join that had graded SEAMLESS minutes earlier.
 *
 * A failure here is reported rather than swallowed, and loudly: it means something is still making
 * a sound in someone's room, and it means the next audible stage is grading a stimulus on top of
 * it. The run continues — a stage that cannot silence the rig is not a reason to abandon the
 * stages that do not need it — but the reason is on the record.
 */
const silenceC64 = async () => {
  // The phone first: it is the source a machine reset cannot reach. The button toggles, and on a session
  // restored paused it read "Resume": clicking it started the C64 playing again instead of silencing anything.
  await js(
    `(()=>{const b=document.querySelector('[data-testid="playlist-pause"]');if(b?.getAttribute("aria-label")==="Pause")b.click();return 1})()`,
  ).catch(() => {});
  try {
    const response = await fetch(`http://${HOST}/v1/machine:reset`, { method: "PUT", headers: authHeaders });
    if (!response.ok) throw new Error(`machine:reset -> HTTP ${response.status}`);
  } catch (error) {
    console.error(
      `  WARN could not silence the C64 — it may still be playing, and the next audible stage ` +
        `is grading on top of it: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  }
  await sleep(2500);
};

const readVolume = async () => {
  const stdout = await (await phone()).shell(["dumpsys", "audio"]);
  const block = stdout.split("- STREAM_MUSIC:")[1] ?? "";
  const muted = /Muted:\s*true/.test(block.split("- STREAM")[0] ?? "");
  const index = Number(/streamVolume:(\d+)/.exec(block)?.[1] ?? "-1");
  const speaker = Number(/Current:.*?\(speaker\):\s*(\d+)/.exec(block)?.[1] ?? "-1");
  return { muted, index, speaker };
};

/**
 * Step the volume with the hardware keys rather than `cmd media_session volume --set`.
 *
 * Measured on the Pixel 4: `--set` reports "will set volume to index=N" and leaves the stream
 * where it was when the stream is muted, so a run that trusted it played at whatever the phone
 * happened to be on — which is how this gate once ran at 11 of 25 in someone's room.
 */
export const nextVolumeKey = ({ muted, index }, target) => {
  if (index === target && (!muted || target === 0)) return null;
  return index < target || (muted && target > 0) ? 24 : 25;
};

const setVolume = async (target) => {
  if (!controlsVolume(active?.kind))
    throw new Error(`the ${active?.kind ?? "unbound"} phone's volume is not the gate's`);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const key = nextVolumeKey(await readVolume(), target);
    if (key === null) return;
    await (await phone()).pressKey(key);
    await sleep(250);
  }
  throw new Error(`could not set the media volume to ${target}`);
};

/**
 * How many of the probe's tones the microphone heard while no phone was playing.
 *
 * The probe counts only tones that are the ladder itself: at or above -60 dBFS, and in the ladder's
 * order and timing. It used to count every burst its detector read, and the detector also reads the
 * microphone's own hum near -70 dBFS as an 870 Hz note, up to nine times in 8 s of a silent room. A
 * loudspeaker wired to the Ultimate, or a phone left listening, shows as most of the ladder. Exported and
 * pure for the same reason as {@link gradeClarityOutput}: refusing to guess is the point.
 */
export const ROOM_MAX_BURSTS = 3;

export const gradeRoomOutput = (text) => {
  const match = /^ROOM\s+(\d+) ladder tones/m.exec(text);
  if (!match)
    throw new Error(
      `could not tell how many tones the microphone heard: ${text.trim().split("\n").slice(-2).join(" | ")}`,
    );
  return Number(match[1]);
};

export const roomVerdict = (bursts) =>
  bursts <= ROOM_MAX_BURSTS
    ? null
    : `the microphone heard ${bursts} of the probe's tones with both phones idle, so something other than the phone ` +
      "under test is audible: a loudspeaker wired to the Ultimate, or a phone still playing. Switch it off or stop " +
      "it, then run the gate again. Every audible stage would otherwise grade the room, not the phone";

/**
 * Read a verdict out of `audio_e2e_probe.py run`, or refuse to.
 *
 * Exported and pure so the refusal can be tested: this is the one place where a gate that
 * measured nothing could quietly report success, and the failure mode is invisible on a good
 * day. NOT keyed on the probe's exit code — it exits non-zero for its own strict "clean or
 * breaking up" verdict, which is a stricter bar than this gate's thresholds. What has to be true
 * is that its analysis ran to the end, and the VERDICT line is the last thing it prints.
 */
export const gradeClarityOutput = (text) => {
  if (!/^VERDICT\s+\S/m.test(text)) {
    throw new Error(`the probe did not finish its analysis: ${text.trim().split("\n").slice(-3).join(" | ")}`);
  }
  const read = (pattern, label) => {
    const match = pattern.exec(text);
    if (!match) throw new Error(`could not read ${label} from the output`);
    return Number(match[1]);
  };
  // The probe prints "defective notes  N of M" or "defective notes  none of M". Both are read;
  // ABSENT is neither, and must not be taken as a perfect run.
  const verdict = /defective notes\s+(none|\d+) of/.exec(text);
  if (!verdict) throw new Error("the probe printed no defect verdict");
  return {
    bursts: read(/bursts read\s+(\d+)/, "bursts read"),
    sequenceErrors: read(/sequence errors (\d+)/, "sequence errors"),
    dropouts: read(/DROPOUTS\s+([\d.]+)%/, "dropouts"),
    defective: verdict[1] === "none" ? 0 : Number(verdict[1]),
  };
};

/**
 * Read the `av-latency` result out of `mirror_audio_latency_hil.py`.
 *
 * The reading is the probe's LATENCY line, which is the per-tone lag. The broadband correlation peaks
 * once per 239.4 ms barcode slot and once reported 750 ms for a 272 ms path; when it lands in another
 * slot the probe prints a WARNING line, and that is carried into the stage detail rather than read.
 * Output that does not say which correlation its LATENCY came from is refused.
 */
export const gradeLatencyOutput = (text) => {
  const latency = /^LATENCY\s+(-?\d+) ms\b.*, (per-tone|broadband) \(/m.exec(text);
  if (!latency) throw new Error("the probe printed no LATENCY line naming the correlation it read");
  if (Number(latency[1]) < 0) {
    throw new Error(`the probe read a negative latency (${latency[1]} ms): the captures are misaligned`);
  }
  const strength = /correlation (-?[\d.]+) at/.exec(text);
  if (!strength) throw new Error("could not read correlation strength from the output");
  const toneScore = /^per-tone .*\(score (-?[\d.]+)\)/m.exec(text);
  if (!toneScore) throw new Error("could not read the per-tone score from the output");
  const warning = /^WARNING\s+(.+)$/m.exec(text)?.[1].trim() ?? null;
  const graded = {
    latencyMs: Number(latency[1]),
    source: latency[2],
    strength: Number(strength[1]),
    toneScore: Number(toneScore[1]),
    warning,
  };
  const detail =
    `${graded.latencyMs} ms wire -> speaker (${graded.source} lag, score ${graded.toneScore}; ` +
    `broadband correlation ${graded.strength})` +
    (warning ? `; measurement warning: ${warning}` : "");
  return { ...graded, detail };
};

/**
 * Why a latency reading cannot be trusted, or null when it can.
 *
 * Decided on the score of the correlation the reading comes from. The broadband correlation is not a
 * substitute: it follows overall loudness, so knocks on the desk beside the microphone took it to 0.17-0.25
 * in runs whose per-tone score was 0.88 or more and whose latency was 318-345 ms, against 319-331 ms in the others.
 * With no phone playing, the per-tone score stays below 0.07.
 */
export const MIN_LATENCY_TONE_SCORE = 0.3;

export const latencyRefusal = ({ toneScore, strength }) =>
  toneScore >= MIN_LATENCY_TONE_SCORE
    ? null
    : `the microphone did not hear the tones on the wire (per-tone score ${toneScore}, at least ` +
      `${MIN_LATENCY_TONE_SCORE} needed; broadband correlation ${strength})`;

/**
 * The two generated tunes the playback stages are graded against, and the pitch each holds.
 *
 * Real music cannot settle any of these questions — a listener cannot tell a stall from a rest,
 * and neither can a detector — so the stimulus is two tunes that each hold one steady tone. The
 * pitches are far apart and not an octave (an octave shares harmonics, and one tone is then
 * mistaken for the other), and both are where a phone speaker actually works.
 *
 * The high tone was 1850 Hz and is now 900. This runs next to somebody for a minute at a time, and
 * a sustained sawtooth up there is genuinely unpleasant to sit beside — reason enough on its own.
 * The graders lose nothing: 550 and 900 are a ratio of 1.64, so neither is an octave, a fifth or a
 * fourth of the other, and 550's second harmonic at 1100 Hz stays clear of the +-6% window the
 * pitch check draws around 900 (846-954 Hz).
 *
 * They have to be on the Ultimate and in the app's playlist before the gate runs; see
 * docs/testing/hil-merge-gate.md. The stages check and say so rather than grading whatever
 * happens to be queued, because grading an unknown tune is how a green run means nothing.
 */
const TONE_TUNES = [
  { title: "Tone-Low", hz: 550 },
  { title: "Tone-High", hz: 900 },
];
const TONE_SECONDS = 10;

/**
 * The playback stages' volume. At 3 or 4 the 550 Hz tone peaked at about -63 dBFS at the grille, below
 * the -60 dBFS floor the grader can separate from the room, so both stages failed as unmeasurable.
 * They measure at 8 and stay under the ceiling. `MAX_VOLUME` is still an absolute refusal.
 */
export const DEFAULT_TONE_VOLUME = 8;
export const TONE_PEAK_FLOOR_DBFS = -60;
const TONE_VOLUME = Number(arg("tone-volume", String(DEFAULT_TONE_VOLUME)));
const CROSSFADE_SECONDS = 12;

const results = [];
let audibleSeconds = 0;
/** The rig as preflight found it, so the run can put it back however it ends. */
let initialVolume = null;
let initialMirror = null;
/** The Ultimate's own master volume, which the app mutes on pause. */
let initialMasterVolume = null;

/**
 * Every stage name this gate knows, in run order.
 *
 * `--only` is checked against this list before the run starts, because an unrecognised name
 * silently selects nothing and the gate then reports success having measured nothing.
 */
export const STAGE_NAMES = [
  "preflight",
  "input",
  "search-latency",
  "wire",
  "av-clarity",
  "av-latency",
  "sid-remote",
  "sid-local",
  "crossfade",
];

/** Names in `--only` that no stage answers to. A non-empty result must stop the run. */
export const unknownOnlyStages = (only, known = STAGE_NAMES) => only.filter((name) => !known.includes(name));

/**
 * The gate's exit code, from its results alone.
 *
 * A run that executed no stage is not a pass. Neither is one whose every stage was skipped or is
 * still pending: both leave the gate green with nothing verified, which is the outcome a merge
 * gate exists to prevent.
 */
export const gateVerdict = (stageResults) => {
  const failed = stageResults.filter((r) => r.status === "fail");
  if (failed.length) {
    return { exitCode: 1, message: `${failed.length} stage(s) failed: ${failed.map((f) => f.name).join(", ")}` };
  }
  if (!stageResults.some((r) => r.status === "pass")) {
    return {
      exitCode: 2,
      message:
        stageResults.length === 0
          ? "no stage ran; this run verifies nothing (check --only against the stage list)"
          : `no stage passed; all ${stageResults.length} stage(s) were skipped or pending and this run verifies nothing`,
    };
  }
  return { exitCode: 0, message: "" };
};

/**
 * An error's message followed by the chain of causes behind it.
 *
 * `fetch` reports every network failure as "fetch failed" and keeps the reason (ECONNREFUSED, a
 * connect timeout, an unresolved host) on `cause`; recording the message alone leaves a preflight
 * failure undiagnosable. Only messages and error codes are read, never request headers.
 */
export const describeError = (error) => {
  const parts = [];
  const seen = new Set();
  for (let current = error; current !== undefined && current !== null && !seen.has(current); current = current.cause) {
    seen.add(current);
    const message = current instanceof Error ? current.message : String(current);
    const code = current?.code ? `${current.code}` : "";
    parts.push(code && !message.includes(code) ? `${message} (${code})` : message);
  }
  return parts.join(": caused by ");
};

/** What `--json` receives: the table, and why the run ended when it ended early. */
export const gateReport = ({ host, plan, results, audibleSeconds, exitCode, message }) => ({
  host,
  plan,
  results,
  audibleSeconds,
  exitCode,
  ...(message ? { message } : {}),
});

/** Write the report to `file` (resolved against `repo`) when one was requested. */
export const writeGateReport = async (file, repo, report) => {
  if (!file) return;
  const target = path.resolve(repo, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`wrote ${file}`);
};

const register = (name) => {
  if (!STAGE_NAMES.includes(name)) throw new Error(`stage "${name}" is missing from STAGE_NAMES`);
  return !ONLY.length || ONLY.includes(name);
};

/** A stage this gate is supposed to have and does not yet. Never counted as a pass. */
const pending = (name, what) => {
  if (!register(name)) return;
  results.push({ name, status: "pending", detail: what });
};

const stage = async (name, audible, body) => {
  if (!register(name)) return;
  if (QUIET && audible) {
    results.push({ name, status: "skipped", detail: "audible stage, --quiet-check" });
    console.log(`\n=== ${name}: skipped (audible) ===`);
    return;
  }
  console.log(`\n=== ${name}${active ? ` on the ${active.kind}` : ""} ===`);
  const startedAt = Date.now();
  try {
    if (audible) await ensureMachineAudible();
    const detail = await body();
    results.push({
      name,
      phone: active?.kind,
      status: "pass",
      detail: detail ?? "",
      seconds: (Date.now() - startedAt) / 1000,
    });
    console.log(`  PASS ${detail ?? ""}`);
  } catch (error) {
    const detail = describeError(error);
    results.push({ name, phone: active?.kind, status: "fail", detail });
    console.error(`  FAIL ${detail}`);
  }
  // After EVERY stage, not only the audible ones. `input` loads a probe program and leaves it
  // running, and the stages after it then measured on top of it: `av-clarity` read "0 tone bursts
  // found" and `sid-remote` read an empty room in a full run, while both passed on their own
  // minutes earlier on the same rig. A stage has to start from a known machine, and the only thing
  // that guarantees that is resetting after whatever ran last, whether or not it made a sound.
  await silenceC64();
};

/** Grade one number out of a tool's output, so a stage fails on the value rather than the exit code. */
const number = (text, pattern, label) => {
  const match = pattern.exec(text);
  if (!match) throw new Error(`could not read ${label} from the output`);
  return Number(match[1]);
};

/** Record the microphone for `seconds` into `path`, and fail loudly rather than silently. */
const recordMic = async (path, seconds) => {
  const result = await run("arecord", [
    "-D",
    MIC_DEVICE,
    "-f",
    "S16_LE",
    "-r",
    "48000",
    "-c",
    "1",
    "-d",
    String(seconds),
    path,
  ]);
  if (!result.ok)
    throw new Error(`the microphone would not record: ${result.out.trim().split("\n").slice(-2).join(" | ")}`);
};

/**
 * Put the app on the Play tab with the two tone tunes queued, and say what is missing if they
 * are not. Returns the playlist titles so a stage can index into them.
 */
const readPlaylist = async () => {
  const state = await js(`(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
q("tab-play")?.click();await wait(2500);
// After a relaunch the playlist hydrates from storage, which can outlast a fixed wait.
for(let i=0;i<50&&!document.querySelector('[data-testid="playlist-item"]');i++)await wait(250);
return JSON.stringify({titles:[...document.querySelectorAll('[data-testid="playlist-item"]')]
  .map(e=>(e.innerText||"").split(String.fromCharCode(10))[0].trim()),
  play:!!q("playlist-play"),next:!!q("playlist-next"),engine:!!q("playback-engine-toggle")});})()`);
  const missing = TONE_TUNES.map((t) => t.title).filter((title) => !state.titles?.includes(title));
  if (missing.length) {
    throw new Error(
      `the playlist does not hold ${missing.join(" and ")}. The playback stages grade a known tone, ` +
        `not whatever happens to be queued — see docs/testing/hil-merge-gate.md for how to prepare them ` +
        `(playlist now: ${(state.titles ?? []).join(", ") || "empty"})`,
    );
  }
  if (!state.engine) {
    // The control renders only while a SID is the CURRENT item, and after a fresh install, or
    // after any stage that launched something else, nothing is current. That is rig state rather
    // than a defect, and leaving it to be arranged by hand is how three stages sat unrunnable:
    // every attempt reported a missing control instead of grading anything.
    const nudged = await js(`(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
const rows=document.querySelectorAll('[data-testid="playlist-item"]');
const play=rows[0]?.querySelector('button[aria-label^="Play "]');
if(!play) return JSON.stringify({engine:false});
play.click();await wait(4000);
q("playlist-pause")?.click();await wait(800);
return JSON.stringify({engine:!!q("playback-engine-toggle")});})()`);
    if (!nudged.engine) {
      throw new Error(
        "the Listen-on control is not on the Play page, and starting the first tune did not bring it back",
      );
    }
  }
  return state.titles;
};

/**
 * Play the first tone tune on one engine and grade what reaches the microphone.
 *
 * The engine is chosen through the shipped control rather than by writing storage, because "the
 * same tune on the other path" is only a meaningful comparison if both paths were reached the way
 * a user reaches them.
 */
/** What the output button's `data-engine` reads once each option has been chosen. */
const OUTPUT_ENGINE = {
  "playback-engine-local": "local",
  "playback-engine-c64": "c64",
  "playback-listen-both": "both",
};

/**
 * A JS fragment that clicks one of the three output destinations, opening the chooser first.
 *
 * The destinations used to be three buttons sitting on the page, and the stages clicked one of
 * them directly. They are now options inside a popover anchored to the output button on the
 * volume row, so an option is not in the DOM until that button has been clicked — and a stage
 * that goes straight for the option id reads "the option is not on the page" while the control
 * is right there. Defines `pickOutput(id, label)`, which returns null or an error string.
 */
const PICK_OUTPUT = `const pickOutput=async(id,label)=>{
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

/**
 * The clock, in seconds, or null while it reads something that is not `m:ss`.
 *
 * Split rather than matched: a regex escape inside the template literal would have to be doubled
 * to survive into the page, and `\\d` silently became `d` on the first attempt.
 */
const READ_ELAPSED = `(()=>{const e=document.querySelector('[data-testid="playback-elapsed"]');
const parts=String(e?.innerText??"").trim().split(":");
if(parts.length!==2) return JSON.stringify({seconds:null});
const mins=Number(parts[0]),secs=Number(parts[1]);
return JSON.stringify({seconds:Number.isFinite(mins)&&Number.isFinite(secs)?mins*60+secs:null});})()`;

/**
 * Wait until the clock belongs to THIS tune and is counting.
 *
 * Two shapes have to be told apart, and each defeated a simpler rule. The previous tune's clock
 * keeps running for a second or two after the click, so "any reading that differs from the one
 * sampled a moment ago" stops on the old tune's next tick — measured on a Pixel 4 with the local
 * engine: 0:27, 0:28, then 0:00 for two seconds, then 0:01 and counting. Waiting only for the drop
 * to a lower number then stops on the new tune's standing 0:00, which the remote path holds for
 * longer than a second before it counts. So the wait requires both: a reading that has advanced on
 * the one before it, and one that belongs to the new tune rather than to the old one.
 *
 * The polling is done here rather than inside the page because a single evaluate is capped at 15 s
 * by `bughunt-cdp`, and a wait long enough for a slow start ran into that cap instead of failing on
 * what it was measuring.
 */
const waitForTuneToStart = async (staleSeconds, timeoutMs = 25000) => {
  const deadline = Date.now() + timeoutMs;
  let previous = null;
  while (Date.now() < deadline) {
    const { seconds } = await js(READ_ELAPSED);
    const belongsToThisTune = staleSeconds === 0 || seconds < staleSeconds;
    if (seconds !== null && seconds > 0 && previous !== null && seconds > previous && belongsToThisTune) {
      return seconds;
    }
    previous = seconds;
    await sleep(400);
  }
  return null;
};

const gradePlayback = async (testId, label) => {
  const titles = await readPlaylist();
  const index = titles.indexOf(TONE_TUNES[0].title);
  const started = await js(`(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
${PICK_OUTPUT}
const pickError=await pickOutput("${testId}","${label}");
if(pickError) return JSON.stringify({error:pickError});
const items=document.querySelectorAll('[data-testid="playlist-item"]');
const item=items[${index}]; if(!item) return JSON.stringify({error:"the tune left the playlist"});
// Start THIS row, not "the current track". The row Play button calls
// startPlaylist(playlist, index); the transport play button is a toggle that STOPS when
// something is already playing, which is why these stages recorded a clock frozen at 0:00.
const rowPlay=item.querySelector('button[aria-label^="Play "]');
if(!rowPlay) return JSON.stringify({error:"the row has no Play button"});
const parts=String(q("playback-elapsed")?.innerText??"").trim().split(":");
const stale=parts.length===2?Number(parts[0])*60+Number(parts[1]):0;
rowPlay.click();
return JSON.stringify({engine:q("playback-engine-toggle")?.getAttribute("data-engine"),
  stale:Number.isFinite(stale)?stale:0});})()`);
  if (started.error) throw new Error(started.error);
  // Read from the output button, not the option: clicking an option closes the chooser, so the
  // option's own aria-pressed is gone by the time playback has started.
  if (started.engine !== OUTPUT_ENGINE[testId]) {
    throw new Error(`the ${label} engine did not take (the output button reads ${started.engine})`);
  }
  const elapsed = await waitForTuneToStart(started.stale);
  if (elapsed === null) {
    throw new Error(`${label}: the transport says playing but the clock never started counting`);
  }
  // Then let the sound reach the speaker. The clock starts when playback is SCHEDULED; the sink
  // still has its buffer to fill, and the microphone is on the far side of that. Recording the
  // moment the clock moved put a 250-300 ms hole at the very start of every take — located in the
  // gate's own recording at 0.00-0.30 s, with the remaining 9.7 s clean. That is the rig's own
  // latency, not a defect in the tune.
  await sleep(700);

  const wav = evidence.recordingPath(
    await evidence.stageDir(label === "Local" ? "sid-local" : "sid-remote"),
    "mic.wav",
    `sid-${testId}.wav`,
  );
  await recordMic(wav, TONE_SECONDS);
  await js(`(()=>{document.querySelector('[data-testid="playlist-pause"]')?.click();return 1})()`);

  const graded = await run("python3", [
    path.join("tools", "hil", "steady_tone_grade.py"),
    wav,
    "--hz",
    String(TONE_TUNES[0].hz),
    "--min-peak-dbfs",
    String(TONE_PEAK_FLOOR_DBFS),
    "--json",
  ]);
  const report = JSON.parse((/\{.*\}/s.exec(graded.out) ?? ["{}"])[0]);
  if (!report.verdict) throw new Error(`the grader printed no verdict: ${graded.out.trim().slice(-200)}`);
  if (report.verdict === "NO TONE") {
    throw new Error(`${label}: nothing was playing — ${report.faults.join("; ")}`);
  }
  if (report.verdict === "TOO QUIET TO GRADE") {
    throw new Error(tooQuietMessage(label, report, TONE_VOLUME));
  }
  if (report.verdict !== "clean") throw new Error(`${label}: ${report.faults.join("; ")}`);
  return `${label}: tone present ${(report.present_fraction * 100).toFixed(1)}%, ${report.cents >= 0 ? "+" : ""}${report.cents} cents, longest gap ${report.longest_gap_ms} ms`;
};

/**
 * The refusal for a tone the grader cannot separate from the room, naming the measured peak, the
 * floor and the volume the stage ran at so the operator knows which of the three to change.
 */
export const tooQuietMessage = (label, report, volume, floor = TONE_PEAK_FLOOR_DBFS) =>
  `${label}: cannot be measured on this rig — the tone peaked at ${report.peak_dbfs} dBFS, ` +
  `${(floor - report.peak_dbfs).toFixed(1)} dB below the ${floor} dBFS floor, at phone volume ${volume} of 25 ` +
  `(ceiling ${MAX_VOLUME}). Move the microphone closer to the grille or raise --tone-volume, never above ${MAX_VOLUME}`;

/**
 * What the native pipeline hands the AudioTrack over the next `seconds`, after mixing and gain: the
 * samples the speaker plays. On-device playback is mixed natively now (`LocalAudioFeed`), so this
 * is the one place both tunes of a crossfade exist as PCM.
 */
const startPipelineCapture = (seconds) =>
  js(`(async()=>{await window.Capacitor.Plugins.StreamUdp.startAudioCapture({seconds:${seconds}});return 1})()`);

/** Write the capture to a WAV on the phone and pull it to `localPath`. */
const pullPipelineCapture = async (localPath) => {
  const captured = await js(
    `(async()=>JSON.stringify(await window.Capacitor.Plugins.StreamUdp.readAudioCapture({})))()`,
  );
  if (!captured?.bytes || !captured.path) throw new Error("the pipeline captured no audio across the skip");
  const device = await phone();
  await device.call("droid_device.pull_file", { targetId: device.targetId, remotePath: captured.path, localPath });
};

// The local player begins the automatic join a few seconds before this fixture ends.
const CROSSFADE_FIXTURE_SECONDS = 20;
const CROSSFADE_CAPTURE_START_SECONDS = 12;
const DURATION_INPUT = '[data-testid="duration-input"]';

const readDefaultDuration = () =>
  js(`JSON.stringify({duration:document.querySelector(${JSON.stringify(DURATION_INPUT)})?.value})`);

const setDefaultDuration = async (duration) => {
  const result = await js(`(()=>{const input=document.querySelector(${JSON.stringify(DURATION_INPUT)});
if(!input)return JSON.stringify({ok:false});
const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set;
set.call(input,${JSON.stringify(duration)});
input.dispatchEvent(new Event("input",{bubbles:true}));
input.dispatchEvent(new FocusEvent("focusout",{bubbles:true}));
return JSON.stringify({ok:true});})()`);
  if (!result.ok) throw new Error("the Default duration field is not on the Play page");
};

/** Record the playlist advancing automatically. Next intentionally cuts straight to the new tune. */
const gradeCrossfade = async () => {
  // Both tunes play locally here, so the mirror would only add the Ultimate's own copy.
  await setMirror({ video: false, audio: false });
  const titles = await readPlaylist();
  const index = titles.indexOf(TONE_TUNES[0].title);
  if (titles[index + 1] !== TONE_TUNES[1].title) throw new Error("Tone-High must immediately follow Tone-Low");
  const { duration } = await readDefaultDuration();
  if (!duration) throw new Error("the Default duration field is not on the Play page");
  await setDefaultDuration(`0:${CROSSFADE_FIXTURE_SECONDS}`);
  try {
    return await gradeAutomaticJoin(index);
  } finally {
    await setDefaultDuration(duration);
  }
};

const gradeAutomaticJoin = async (index) => {
  const started = await js(`(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
${PICK_OUTPUT}
const pickError=await pickOutput("playback-engine-local","Local");
if(pickError) return JSON.stringify({error:pickError});
const items=document.querySelectorAll('[data-testid="playlist-item"]');
const item=items[${index}]; if(!item) return JSON.stringify({error:"the tune left the playlist"});
// See the note in the sid-remote/sid-local starter: start the row, never the transport toggle.
const rowPlay=item.querySelector('button[aria-label^="Play "]');
if(!rowPlay) return JSON.stringify({error:"the row has no Play button"});
const parts=String(q("playback-elapsed")?.innerText??"").trim().split(":");
const stale=parts.length===2?Number(parts[0])*60+Number(parts[1]):0;
rowPlay.click();
return JSON.stringify({stale:Number.isFinite(stale)?stale:0});})()`);
  if (started.error) throw new Error(started.error);
  // The same wait as the other playback stages, rather than a fixed four seconds: the recording has
  // to start with the first tune already sounding, and a local start has taken up to nine.
  if ((await waitForTuneToStart(started.stale)) === null) {
    throw new Error("the first tune never started counting, so there is no join to record");
  }

  // Graded from the samples the pipeline hands the AudioTrack rather than from a microphone. The room
  // once masked a skip that did nothing at all: the first tune played on at full level, and the grader
  // reported the unchanging low tone as "only 1.0x its own noise; quieten the room". The samples
  // cannot be masked, and the stage no longer needs to be loud.
  const deadline = Date.now() + CROSSFADE_FIXTURE_SECONDS * 1000;
  let seconds = null;
  while (Date.now() < deadline) {
    ({ seconds } = await js(READ_ELAPSED));
    if (seconds !== null && seconds >= CROSSFADE_CAPTURE_START_SECONDS) break;
    await sleep(250);
  }
  if (seconds === null || seconds < CROSSFADE_CAPTURE_START_SECONDS) {
    throw new Error("the first tune did not reach the capture window");
  }
  await startPipelineCapture(CROSSFADE_SECONDS);
  await sleep(CROSSFADE_SECONDS * 1000);
  const wav = evidence.recordingPath(await evidence.stageDir("crossfade"), "app-pcm.wav", "crossfade.wav");
  await pullPipelineCapture(wav);
  await js(`(()=>{document.querySelector('[data-testid="playlist-pause"]')?.click();return 1})()`);
  const graded = await run("python3", [
    path.join("tools", "hil", "crossfade_probe.py"),
    wav,
    "--low-hz",
    String(TONE_TUNES[0].hz),
    "--high-hz",
    String(TONE_TUNES[1].hz),
    "--json",
  ]);
  // `crossfade_probe.py --json` prints a top-level ARRAY, one entry per recording. Parsing from
  // the first "{" to the last "}" happened to work for a single recording and would have silently
  // mis-parsed the moment a second one was passed; and there is no `recordings` key to fall back
  // on. Take the array and read the one entry that was asked for.
  // Slicing to the END of stdout only works while the array is the last thing printed. It is not:
  // the probe writes a human summary after its JSON, and the parse then failed with "unexpected
  // non-whitespace character after JSON" rather than reporting anything about the join. Read the
  // array by matching its brackets instead of assuming where the output stops.
  const first = graded.out.indexOf("[");
  if (first < 0) throw new Error(`the grader printed no JSON: ${graded.out.trim().slice(-240)}`);
  const parsed = JSON.parse(sliceBalanced(graded.out, first, "[", "]"));
  const report = Array.isArray(parsed) ? parsed[0] : parsed;
  const verdict = report?.verdict;
  if (!verdict) throw new Error(`the grader printed no verdict: ${graded.out.trim().slice(-240)}`);
  if (!/SEAMLESS/i.test(verdict)) throw new Error(`the join graded "${verdict}"`);
  return `join graded "${verdict}"`;
};

/**
 * The app's crossfade length, and a way to put it back.
 *
 * The `crossfade` stage grades the join between two tunes and its grader passes only on
 * SEAMLESS, which by definition needs an instant where both are audible. The app ships with
 * crossfade at 0 ms — a hard cut — so the stage was grading a feature nobody had turned on and
 * could not pass on a default install however well the app behaved. It asks for one now, and puts
 * the setting back afterwards like every other piece of rig state.
 */
const CROSSFADE_TEST_MS = 2000;

const readCrossfadeMs = async () => {
  const value = await js('(()=>JSON.stringify({ms:localStorage.getItem("c64u_playback_crossfade_ms")}))()');
  return typeof value === "object" ? value.ms : null;
};

const setCrossfadeMs = async (ms) => {
  await js(
    `(()=>{${ms === null ? 'localStorage.removeItem("c64u_playback_crossfade_ms")' : `localStorage.setItem("c64u_playback_crossfade_ms",${JSON.stringify(String(ms))})`};return 1})()`,
  );
};

/**
 * The Ultimate's master volume, and a way to put it back.
 *
 * The app mutes the machine when playback pauses, and the gate pauses between stages — so
 * `av-clarity` and `av-latency`, which start a tune over REST rather than through the app, played
 * into a muted machine and graded silence. They reported "0 tone bursts found — is the phone
 * audible?", which sent the search to the phone, the microphone and the mirror in turn, none of
 * which was the problem. The value is a string chosen from the item's own `values` list, spaces
 * included, because the firmware rejects anything else.
 */
const readMasterVolume = async () => {
  const response = await fetch(`http://${HOST}/v1/configs/Audio%20Mixer/Vol%20Master`, { headers: authHeaders });
  if (!response.ok) return null;
  const body = await response.json();
  const item = body?.["Audio Mixer"]?.["Vol Master"];
  return item ? { current: item.current, fallback: item.default ?? " 0 dB" } : null;
};

const setMasterVolume = async (value) => {
  const url = `http://${HOST}/v1/configs/Audio%20Mixer/Vol%20Master?value=${encodeURIComponent(value)}`;
  const response = await fetch(url, { method: "PUT", headers: authHeaders });
  const body = await response.json().catch(() => ({}));
  const errors = body?.errors ?? [];
  if (!response.ok || errors.length) throw new Error(`the Ultimate would not take Vol Master=${value}: ${errors}`);
};

/**
 * Un-mute the machine before an audible stage.
 *
 * Preflight already does this once, but it does not survive the run: the app mutes the machine
 * every time playback pauses and the gate pauses between stages, so `crossfade` graded silence
 * after `sid-local` had run, and a `--only` list that omits preflight graded silence throughout.
 * Whatever was found first is still what `restoreRig` puts back.
 */
const ensureMachineAudible = async () => {
  const master = await readMasterVolume().catch(() => null);
  if (!master || master.current !== "OFF") return;
  if (initialMasterVolume === null) initialMasterVolume = master.current;
  await setMasterVolume(master.fallback);
};

const preflight = async () => {
  // droidctl refuses a missing or ambiguous phone here, before anything is driven.
  const { serial } = await phone();
  const { kind, packageName } = active;

  const version = await fetch(`http://${HOST}/v1/version`, { headers: authHeaders });
  if (!version.ok) throw new Error(`the Ultimate at ${HOST} answered HTTP ${version.status}`);

  const page = await js(
    "(async()=>JSON.stringify({route:location.pathname,hidden:document.hidden,app:(await window.Capacitor?.Plugins?.App?.getInfo?.())?.id??null}))()",
  );
  if (typeof page !== "object")
    throw new Error("the WebView is not reachable over CDP — forward it with droid_device.forward_webview");
  if (page.hidden) throw new Error("the WebView is hidden; dismiss the keyguard and foreground the app");
  assertPageApp(page.app, active);

  /*
   * Refuse to run under a display-size override.
   *
   * A small-screen audit leaves `wm size 480x640` / `wm density 240` in force, and it survives
   * everything short of a reset. `input` then taps the on-screen stick at coordinates the page's
   * own devicePixelRatio says are right and the touch lands where the stick is not: the probe PRG
   * starts, its banner reads, and the machine reports 0 frames held and 0 cells moved — which
   * reads as a broken machine:input path rather than as rig state. `av-clarity` fails beside it
   * with "0 tone bursts found". Both pass after a reset with no code change, so the override is
   * worth one line here instead of two misattributed stage failures.
   */
  const override = /Override size:\s*(\S+)/.exec(await (await phone()).shell(["wm", "size"]))?.[1];
  if (override) {
    throw new Error(
      `the display is overridden to ${override}; run "wm size reset" and "wm density reset" through ` +
        "droid_device.run_shell, relaunch the app and forward the WebView again",
    );
  }

  /*
   * Start from a machine that is not running anything.
   *
   * `input` uploads a probe program and `av-clarity` starts a tune, and neither takes on a machine
   * left inside a previous stage's program: the probe's telemetry block never appears, which the
   * stage reports as "joystick-probe did not start", and the tone stimulus is heard as one burst
   * instead of eight. Both passed immediately after a reset with no code change. `silenceC64`
   * already resets between the audible stages, so this only extends the same treatment to the
   * start of the run — and the machine is one the gate is about to drive anyway.
   */
  await silenceC64();

  /*
   * Get the first-run tour out of the way.
   *
   * It is a full-screen overlay that opens on a launch where nothing has been recorded, which is
   * exactly what a fresh `--install-apk` leaves behind. `input` taps through droidctl input at
   * real screen coordinates, so a tour still up eats every one of them and the stage reports a
   * machine that never moved — rig state read as a broken machine:input path.
   */
  const tour = await js(`(()=>{const o=document.querySelector('[data-testid="tour-overlay"]');
if(!o) return JSON.stringify({dismissed:false});
document.querySelector('[data-testid="tour-skip"]')?.click();
return JSON.stringify({dismissed:true});})()`);
  const tourNote = tour?.dismissed ? ", skipped the first-run tour" : "";

  // The handset's media volume belongs to its host system, not to the container the gate drives,
  // so it is neither read nor stepped there; every stage that would need it is skipped on it.
  let speakerNote = "speaker volume not under the gate's control";
  if (controlsVolume(kind)) {
    const volume = await readVolume();
    if (volume.speaker > MAX_VOLUME) {
      throw new Error(
        `the phone's speaker volume is ${volume.speaker} of 25; this gate will not run above ${MAX_VOLUME}`,
      );
    }
    // Remembered here rather than at the first audible stage, because `--only` and a mid-run failure
    // both mean that stage may never be reached — and the phone is then left wherever the gate put it.
    initialVolume = volume.index;
    speakerNote = `speaker volume ${volume.speaker}`;
  }
  initialMirror = await readMirror();
  const master = await readMasterVolume();
  let masterNote = "";
  if (master) {
    initialMasterVolume = master.current;
    if (master.current === "OFF") {
      await setMasterVolume(master.fallback);
      masterNote = `, Ultimate master volume was OFF, set to ${master.fallback.trim()}`;
    }
  }
  let roomNote = "";
  if (kind === "pixel" && !QUIET) {
    await setMirror({ video: false, audio: false });
    const idle = await run("python3", [
      path.join("tools", "hil", "audio_e2e_probe.py"),
      "run",
      "--room",
      "--host",
      HOST,
      "--password",
      PASSWORD,
      "--seconds",
      "8",
      ...(IFACE ? ["--iface", IFACE] : []),
    ]);
    await silenceC64();
    const heard = gradeRoomOutput(idle.out);
    const refusal = roomVerdict(heard);
    if (refusal) throw new Error(refusal);
    roomNote = `, room quiet (${heard} of the probe's tones heard with both phones idle)`;
  }
  return (
    `${kind} ${serial} (${packageName}), route ${page.route}, ${speakerNote}, ` +
    `mirror audio=${initialMirror.audio} video=${initialMirror.video}${masterNote}${tourNote}${roomNote}`
  );
};

/** Puts back each thing that was found, and one that cannot be put back does not stop the rest. */
export const restoreFoundState = async (steps, warn = console.error) => {
  for (const [what, found, restore] of steps) {
    if (found === null) continue;
    try {
      await restore(found);
    } catch (error) {
      warn(
        `  WARN could not put back ${what} as it was found: ` +
          `${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
    }
  }
};

/**
 * Put the phone back the way it was found: its own volume, and its own Listen and Watch.
 *
 * Both matter beyond tidiness. A phone left at the gate volume misleads the next person to sit
 * next to it, and a mirror left running keeps the Ultimate pushing two multicast streams into the
 * room's Wi-Fi — which is exactly the traffic the next measurement is trying to characterise.
 */
const restoreRig = () =>
  restoreFoundState([
    ["the phone volume", initialVolume, setVolume],
    ["the mirror toggles", initialMirror, setMirror],
    ["the Ultimate master volume", initialMasterVolume, setMasterVolume],
  ]);

/** The stage bodies, registered in run order by `main` and run per phone by {@link runPlan}. */
const stageBodies = new Map([["preflight", { audible: false, body: () => preflight() }]]);
const defineStage = (name, audible, body) => {
  if (!STAGE_NAMES.includes(name)) throw new Error(`stage "${name}" is missing from STAGE_NAMES`);
  stageBodies.set(name, { audible, body });
};
const runStage = (name) => {
  const { audible, body } = stageBodies.get(name);
  return stage(name, audible, body);
};

/** Forget what one phone's preflight found, once it has been put back, before the next phone's. */
const resetFoundState = () => {
  initialVolume = null;
  initialMirror = null;
  initialMasterVolume = null;
};

/**
 * End the run with `exitCode`, leaving the `--json` report behind first.
 *
 * Every way out goes through here, so the file a caller asked for exists whether the gate passed,
 * failed a stage, stopped at preflight or refused its arguments. A report that cannot be written
 * is logged and does not replace the exit code the run had already earned.
 */
const exitGate = async (exitCode, message = "") => {
  if (message) console.error(`\n${message}`);
  try {
    await writeGateReport(JSON_OUT, REPO, gateReport({ host: HOST, plan, results, audibleSeconds, exitCode, message }));
  } catch (error) {
    console.error(`could not write the --json report ${JSON_OUT}: ${describeError(error)}`);
  }
  if (exitCode !== 0) process.exit(exitCode);
};

/**
 * Run each selected stage on the phone placed for it: the handset first, then the Pixel for what
 * the handset cannot run, each phone forwarded, preflighted and put back on its own.
 */
const runPlan = async () => {
  const selected = STAGE_NAMES.filter((name) => name !== "preflight" && (!ONLY.length || ONLY.includes(name)));
  const wantPreflight = !ONLY.length || ONLY.includes("preflight");
  if (ONLY.length && ONLY.every((name) => DROIDCTL_FREE_STAGES.includes(name))) {
    // These stages only ever needed the page and the network; they keep running without droidctl.
    for (const name of selected) await runStage(name);
    return;
  }
  const { targets, transportErrors } = await listDroidTargetReport();
  plan = resolveGatePlan(targets, { mode: TARGET_MODE, modeExplicit: MODE_EXPLICIT, serial: SERIAL, transportErrors });
  const { aborted } = await runPhases({
    plan,
    selected,
    wantPreflight,
    hooks: {
      record: (name, verdict) => {
        results.push({ name, phone: null, ...verdict });
        console.log(`\n=== ${name}: ${verdict.status}, ${verdict.detail} ===`);
      },
      bind: (bound) => {
        active = bound;
      },
      prepare: async (bound) => {
        console.log(`\n##### the ${bound.kind}, ${bound.serial} (${bound.packageName})`);
        await preparePhone(await phone(), bound, CDP_PORT);
      },
      preflight: async (bound) => {
        await runStage("preflight");
        return !results.some((r) => r.name === "preflight" && r.phone === bound.kind && r.status === "fail");
      },
      runStage: (name) => runStage(name),
      restore: async () => {
        await restoreRig();
        resetFoundState();
      },
    },
  });
  if (aborted) await exitGate(2, `preflight failed on the ${aborted}; nothing after it would mean anything`);
};

const main = async () => {
  console.log(
    `HIL merge gate — Ultimate ${HOST}, target ${TARGET_MODE}, phone volume ${GATE_VOLUME}/25${QUIET ? ", quiet check" : ""}`,
  );
  if (GATE_VOLUME > MAX_VOLUME || TONE_VOLUME > MAX_VOLUME) {
    await exitGate(
      2,
      `refusing to run at volume ${Math.max(GATE_VOLUME, TONE_VOLUME)}: the ceiling is ${MAX_VOLUME} (see the header)`,
    );
  }

  const unknown = unknownOnlyStages(ONLY);
  if (unknown.length) {
    await exitGate(2, `--only names no such stage: ${unknown.join(", ")}\nstages: ${STAGE_NAMES.join(", ")}`);
  }

  defineStage("input", false, async () => {
    // The harnesses resolve the phone themselves; handing them the gate's own choice keeps them on
    // it when more than one phone is attached.
    const phoneEnv = { env: { ANDROID_SERIAL: active.serial } };
    const hold = await run("node", inputHarnessArgs("joystick_hold_hil.mjs", HOST, passwordArgs, CDP_PORT), phoneEnv);
    if (!hold.ok) throw new Error(`held direction: ${hold.out.trim().split("\n").slice(-3).join(" | ")}`);
    const rotation = await run(
      "node",
      [
        ...inputHarnessArgs("joystick_rotation_hil.mjs", HOST, passwordArgs, CDP_PORT),
        "--layouts",
        inputLayoutFor(active.kind),
        "--rotations",
        "0,90",
      ],
      phoneEnv,
    );
    if (!rotation.ok) throw new Error(`rotation: ${rotation.out.trim().split("\n").slice(-3).join(" | ")}`);
    const moved = number(hold.out, /kept moving rather than stopping after one cell\s+\((\d+) cells\)/, "cells moved");
    return `held direction moved ${moved} cells; ${number(rotation.out, /(\d+)\/\d+ checks passed/, "rotation checks")} rotation checks passed`;
  });

  /*
   * Keystroke to painted list, on the phone (spec.md section 5.5).
   *
   * The budget only means anything measured here. A wall-clock threshold inside Vitest is a flake
   * generator on a shared runner, and the deterministic work gate beside it proves the algorithm has
   * not gone quadratic — not what this handset does with it. Twenty samples could not establish a
   * p95 either: it would be one of the two worst observations. So: 120 samples, thirty rounds of a
   * four-character query, p95 under 100 ms.
   */
  defineStage("search-latency", false, async () => {
    const opened = await js(`(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const w=window; w.__c64uSearchLatencyProbe=true; w.__c64uSearchLatencySamples=[];
const q=(id)=>document.querySelector('[data-testid="'+id+'"]');
q("tab-home")?.click(); await wait(1200);
q("home-search-field")?.click(); await wait(900);
return JSON.stringify({opened: q("search-input") !== null});})()`);
    if (!opened?.opened) throw new Error("the search overlay did not open");

    /*
     * Five rounds per eval, not thirty in one.
     *
     * bughunt-cdp gives Runtime.evaluate 15 s, and thirty rounds at 120 ms a keystroke is past
     * twenty — the first version of this stage failed on that timeout rather than on the budget.
     */
    for (let batch = 0; batch < 6; batch += 1) {
      const round = await js(`(async()=>{const wait=(ms)=>new Promise(r=>setTimeout(r,ms));
const input=document.querySelector('[data-testid="search-input"]');
if(!input) return JSON.stringify({error:"the search field went away mid-run"});
const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value").set;
const type=async(text)=>{setter.call(input,text);
  input.dispatchEvent(new Event("input",{bubbles:true})); await wait(120);};
const WORD="radio";
for(let round=0;round<5;round+=1){
  for(let n=1;n<=4;n+=1) await type(WORD.slice(0,n));
  // Clearing the box draws the promoted chips rather than a result list, which is a different
  // amount of work — so the probe is off for it and only the four typed characters are sampled.
  window.__c64uSearchLatencyProbe=false; await type(""); await wait(80);
  window.__c64uSearchLatencyProbe=true;
}
return JSON.stringify({count:(window.__c64uSearchLatencySamples||[]).length});})()`);
      if (round?.error) throw new Error(round.error);
    }

    const measured = await js(`(()=>{const w=window;
const samples=(w.__c64uSearchLatencySamples||[]).slice(); w.__c64uSearchLatencyProbe=false;
document.querySelector('[data-testid="search-close"]')?.click();
return JSON.stringify({samples});})()`);

    const samples = Array.isArray(measured?.samples) ? measured.samples : [];
    if (samples.length < 120) {
      throw new Error(`only ${samples.length} of the 120 samples were recorded; a p95 needs all of them`);
    }
    const sorted = [...samples].sort((left, right) => left - right);
    const at = (fraction) => percentile(samples, fraction);
    const p95 = at(0.95);
    // The whole distribution in the message, not only the number that failed: a p95 over budget
    // with a healthy p50 is a tail to chase, and one with a p50 already close is a different fault.
    const shape =
      `${sorted.length} samples, p50 ${at(0.5).toFixed(1)} ms, p90 ${at(0.9).toFixed(1)} ms, ` +
      `p95 ${p95.toFixed(1)} ms, max ${sorted[sorted.length - 1].toFixed(1)} ms`;
    if (p95 > 100) throw new Error(`keystroke to painted list is over budget (100 ms at p95): ${shape}`);
    return shape;
  });

  // The sender, on the host's own link. Silent: it only listens.
  defineStage("wire", false, async () => {
    // Nothing is on the group unless the Ultimate is sending, and preflight leaves the
    // mirror however it found it — so this stage asks for the audio feed rather than
    // inheriting one, and read "0 packets — is the stream running?" when it did not.
    // Video stays off: this is the audio link's own baseline, and av-clarity is the stage
    // that puts both feeds on the same Wi-Fi on purpose.
    const args = [path.join("tools", "hil", "av_stream_flow.py"), "--seconds", "8"];
    if (IFACE) args.push("--iface", IFACE);
    const audio = await withMulticastTransport(async () => {
      await setMirror({ video: false, audio: true });
      return run("python3", args);
    });
    if (!audio.ok) throw new Error(`audio group: ${audio.out.trim().split("\n").slice(-2).join(" | ")}`);
    const loss = number(audio.out, /sequence loss: \d+ packets \(([\d.]+)%\)/, "sequence loss");
    const p99 = number(audio.out, /p99\s+([\d.]+)/, "inter-arrival p99");
    if (loss > 0.1) throw new Error(`the Ultimate itself is dropping ${loss}% of the audio stream`);
    return `sender loss ${loss}%, inter-arrival p99 ${p99} ms`;
  });

  defineStage("av-clarity", true, async () => {
    await setVolume(GATE_VOLUME);
    // Both feeds: the failure this stage exists to catch is the audio losing to the video on the
    // same Wi-Fi link, which a listen-only run cannot see.
    await setMirror({ video: true, audio: true });
    audibleSeconds += 20;
    const dir = await evidence.stageDir("av-clarity");
    const keepArgs = dir ? ["--out", path.join(dir, "mic.wav")] : [];
    const probe = await evidence.withAppAudioStats(dir, () =>
      run("python3", [
        path.join("tools", "hil", "audio_e2e_probe.py"),
        "run",
        "--host",
        HOST,
        "--password",
        PASSWORD,
        "--seconds",
        "20",
        ...keepArgs,
        ...(IFACE ? ["--iface", IFACE] : []),
      ]),
    );
    if (dir) {
      await writeFile(path.join(dir, "probe.txt"), probe.out);
      console.log(`  kept ${dir} (explain with: python3 tools/hil/explain_clarity.py ${dir})`);
    }
    const { bursts, sequenceErrors, dropouts, defective } = gradeClarityOutput(probe.out);
    if (bursts < 40) throw new Error(`only ${bursts} tones reached the microphone — is the phone Listening?`);
    if (sequenceErrors > 0)
      throw new Error(`${sequenceErrors} tones arrived out of order: the ladder did not progress correctly`);
    // A verdict, not a threshold pulled from the air: this is the level the pipeline reaches with
    // the picture off, so anything worse is the app or the link, not the stimulus.
    if (defective / bursts > 0.1) throw new Error(`${defective} of ${bursts} notes defective`);
    if (dropouts > 1) throw new Error(`${dropouts}% of held tone dropped out`);
    return `${bursts} tones, ${defective} defective, ${dropouts}% dropout`;
  });

  defineStage("av-latency", true, async () => {
    await setVolume(GATE_VOLUME);
    audibleSeconds += 10;
    const dir = await evidence.stageDir("av-latency");
    const args = [path.join("tools", "hil", "mirror_audio_latency_hil.py"), "--seconds", "8"];
    if (IFACE) args.push("--iface", IFACE);
    if (dir) args.push("--keep-dir", dir);
    const probe = await withMulticastTransport(async () => {
      await setMirror({ video: true, audio: true });
      await run("python3", [
        path.join("tools", "hil", "audio_e2e_probe.py"),
        "play",
        "--host",
        HOST,
        "--password",
        PASSWORD,
      ]);
      await sleep(2000);
      return evidence.withAppAudioStats(dir, () => run("python3", args));
    });
    if (dir) await writeFile(path.join(dir, "probe.txt"), probe.out);
    const graded = gradeLatencyOutput(probe.out);
    const refusal = latencyRefusal(graded);
    if (refusal) throw new Error(refusal);
    return graded.detail;
  });

  // The same tune, rendered two ways, graded by one instrument in one room. The two paths share
  // nothing after the tune is chosen and have sounded materially different before, so they are run
  // back to back rather than at different times.
  // "Both", not "Remote". Remote means the C64's OWN speakers: choosing it calls stopAudio(),
  // so nothing reaches the phone and the microphone beside it hears an empty room, which is how
  // this stage read "nothing was playing" while the transport clock advanced. Both is the option
  // where the Ultimate renders the tune and the mirror carries it here, which is the path this
  // stage exists to grade. Neither stage sets the mirror by hand any more: routing the audio is
  // exactly what the control under test does, and doing it here would hide it getting that wrong.
  defineStage("sid-remote", true, async () => {
    await setVolume(TONE_VOLUME);
    audibleSeconds += TONE_SECONDS;
    return await gradePlayback("playback-listen-both", "Remote");
  });

  defineStage("sid-local", true, async () => {
    await setVolume(TONE_VOLUME);
    audibleSeconds += TONE_SECONDS;
    return await gradePlayback("playback-engine-local", "Local");
  });

  defineStage("crossfade", true, async () => {
    // Graded from the app's own samples, so the speaker only needs to be on, not loud.
    await setVolume(1);
    await setMirror({ video: false, audio: false });
    audibleSeconds += CROSSFADE_SECONDS;
    const previousCrossfade = await readCrossfadeMs();
    await setCrossfadeMs(CROSSFADE_TEST_MS);
    try {
      return await gradeCrossfade();
    } finally {
      await setCrossfadeMs(previousCrossfade);
    }
  });

  await runPlan();

  const notCovered = results.filter((r) => r.status === "pending");
  console.log(`\n${"stage".padEnd(14)} ${"phone".padEnd(8)} result`);
  for (const r of results) {
    console.log(`${r.name.padEnd(14)} ${(r.phone ?? "-").padEnd(8)} ${r.status}${r.detail ? `  ${r.detail}` : ""}`);
  }
  console.log(`\naudible time: ~${audibleSeconds}s`);
  if (notCovered.length) {
    console.log(`NOT YET COVERED: ${notCovered.map((r) => r.name).join(", ")} — this run does not clear them`);
  }

  await evidence.writeRunSummary({ host: HOST, results, audibleSeconds });

  const verdict = gateVerdict(results);
  await exitGate(verdict.exitCode, verdict.message);
};

/** Run only as a command. Importing this module (the parser test does) must not start a gate. */
const isEntryPoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryPoint) {
  main().catch((error) => {
    void exitGate(2, `fatal: ${error instanceof Error ? (error.stack ?? describeError(error)) : String(error)}`);
  });
}
