# The hardware merge gate

`node tools/hil/merge_gate.mjs` is the set of checks a phone and a real Ultimate have to agree
on before a pull request is merged. It exists because every property in it has shipped broken at
least once while CI was green, and because checking them by hand — in a different order, with a
different stimulus, against a memory of the last run — is not a gate.

```bash
# Full run, in someone's room: volume 5 for most stages, 8 for the two tone stages, plays only while measuring.
node tools/hil/merge_gate.mjs --host c64u --iface <this host's LAN ip> --json artifacts/hil-gate.json

# A password-protected Ultimate. One flag covers the gate and every harness it starts.
node tools/hil/merge_gate.mjs --host c64u --password pwd --iface <this host's LAN ip>

# Everything that makes no sound, for iterating on a non-audio change.
node tools/hil/merge_gate.mjs --quiet-check

# One stage.
node tools/hil/merge_gate.mjs --only input

# Force the phone instead of choosing it (see "Which phone it drives").
node tools/hil/merge_gate.mjs --target pixel
node tools/hil/merge_gate.mjs --target handset
```

Exit codes: `0` only when at least one stage ran and passed and none failed, `1` when a stage
failed, `2` when the gate refused to run or ran nothing. An unrecognised `--only` name is a `2`
that lists the stage names, because a name that matches no stage would otherwise select nothing
and leave the gate reporting success for a run that measured nothing.

Prerequisites: the branch's APK installed and foregrounded on each phone the run uses (see below),
the Ultimate reachable, and a microphone in front of the Pixel for the audible stages. The gate
forwards each phone's WebView itself, so no manual `adb forward` is needed, except on a run that
names only `search-latency` and `wire`, which uses whatever forward exists (the `hil-attach` skill).

## Which phone it drives

HIL runs go to the keypad handset whenever it is attached. The Pixel 4 stays the phone for
normal-phone behaviour (the default edition, touch, the soft keyboard, non-compact display
profiles), carries the microphone, and is the fallback. The handset runs the `c64u-remote`
edition (`uk.gleissner.c64uremote`), and the Pixel runs the default edition
(`uk.gleissner.c64commander`).

| `--target`       | Phones used                                                                                                                                                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto` (default) | The handset for the stages it can run, and the Pixel for the rest, in two phases and one result table. With no handset, the Pixel runs everything. With no Pixel, every stage the handset cannot run **fails** the run |
| `handset`        | The handset alone. Stages it cannot run are reported as skipped with the reason, because the run asked for it. Refuses when no handset is drivable                                                                     |
| `pixel`          | The Pixel alone, chosen by the rules every harness uses (an explicit serial, the only physical phone, or the one `9B0` Pixel). A handset attached alongside never changes this                                         |

A handset is drivable only when droidctl lists it as an `ssh:` target in state `device` on route
`container-adb`. The attach route lists the phone as ready but cannot forward its WebView.
droidctl's own adb tunnel to the handset (a `127.0.0.1:<port>` serial) is never taken for the
Pixel. A serial (`--serial` or `ANDROID_SERIAL`) picks one phone and wins over `auto`. An explicit
`--target` that the serial contradicts is refused.

The gate loads droidctl from `droidctl/dist`. When that build is older than the ssh configuration in
`~/.config/droidctl/ssh.json`, the ssh transport reports a configuration error and lists no handset.
The default plan is then refused with that error; run `npm run droid:build` and start again.

| Stage                                                 | Where it runs, and why                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `preflight`                                           | On each phone used, before that phone's stages                                                                           |
| `input`, `search-latency`, `wire`                     | The handset when it is drivable. `input` there exercises the handset edition's own joystick layout (`diamond8`)          |
| `av-clarity`, `av-latency`, `sid-remote`, `sid-local` | The Pixel: they are graded from a recording, and the microphone sits in front of the Pixel's speaker                     |
| `crossfade`                                           | The Pixel: it steps the phone's media volume to keep the room quiet, and the handset's volume belongs to its host system |

On each phone the gate forwards the DevTools port to that phone's own app, and preflight refuses a
page whose app id is not that phone's edition. On the handset, preflight neither reads nor sets the
media volume. A run that names only `search-latency` and `wire` in `--only` resolves no phone and
needs no droidctl build, as before; it grades whatever page the current forward reaches.

The rules live in `tools/hil/gate_target.mjs`, and `tests/unit/tools/mergeGateTarget.test.ts`
tests them, including the phase order.

`--iface` names the local address the wire stages join the multicast groups on. Without it,
`av_stream_flow.py` joins on the default interface and `mirror_audio_latency_hil.py` uses the
source address of this host's IPv4 default route (`tools/hil/lan_iface.py`). Pass it when that
route leaves through a different interface than the one on the Ultimate's LAN, for example a VPN.

## When it is mandatory

Whenever the user asks to **complete a PR**, **converge a PR**, get something **merge-ready**,
**ship**, or **release**. See `AGENTS.md`, "Hardware merge gate". A PR that changes input relay,
Live View, audio, playback or the streaming pipeline is not merge-ready on green CI alone.

If no rig is attached, say so explicitly in the PR and in the completion summary, and name the
stages that were therefore not run. Do not describe the work as verified.

## The stages

| Stage            | What it asserts                                                                                                                                                              | Why CI cannot                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preflight`      | Phone attached, Ultimate answering, the WebView reachable over CDP and showing that phone's edition, and on the Pixel the speaker unmuted and at or below the volume ceiling | There is no rig in CI, and every later stage misreads a bad rig as a defect                                                                       |
| `input`          | A held direction keeps moving the C64, and the key-to-direction mapping survives rotation                                                                                    | The assertion is made at the CIA, at the far end of a network relay                                                                               |
| `search-latency` | App-wide search on the handset: p95 keystroke-to-result under 100 ms over 120 samples                                                                                        | A wall-clock budget inside Vitest flakes on a shared runner, and the work gate beside it proves the algorithm, not what this handset does with it |
| `wire`           | What the Ultimate **sends**, measured on the host's own link: sequence loss and inter-arrival jitter                                                                         | Rules the network in or out before anything is blamed on the app — the most common wrong turn in this area                                        |
| `av-clarity`     | The tone ladder as it leaves the phone's speaker, graded per note for length, pitch, dropouts and correct progression                                                        | Needs a microphone in a room and a real speaker                                                                                                   |
| `av-latency`     | How long a sound takes to get from the Ultimate's wire to the air in front of the phone                                                                                      | Needs the multicast and the microphone captured against one clock                                                                                 |
| `sid-remote`     | A known tune played by the Ultimate through the app's **Listen on → Remote** control, graded at the speaker for presence, continuity and pitch                               | The Ultimate renders it and the mirror carries it; only a microphone sees the end of that path                                                    |
| `sid-local`      | The same tune with **Listen on → Local**, graded by the same instrument in the same room                                                                                     | The two paths share nothing after the tune is chosen and have sounded materially different before                                                 |
| `crossfade`      | The join between the two tunes: seamless, gapped, hard cut or ragged                                                                                                         | A moving piece of music cannot settle it, and neither can listening once                                                                          |

### What the playback stages need on the rig

They grade a **known** tone, not whatever happens to be queued — grading an unknown tune is how a
green run comes to mean nothing. Two generated tunes must be on the Ultimate and in the app's
playlist before the gate runs:

```bash
# The --name must be exactly Tone-Low and Tone-High: the stages find the tunes by the title
# stored in the SID header (TONE_TUNES in tools/hil/merge_gate.mjs), not by file name.
node scripts/generate-test-sid.mjs --hz 550  --name "Tone-Low"  --waveform sawtooth --volume 15 --out /tmp/tone-low.sid
node scripts/generate-test-sid.mjs --hz 900  --name "Tone-High" --waveform sawtooth --volume 15 --out /tmp/tone-high.sid
# put both on the Ultimate (they live at /MUSICIANS/T/Tone_Test/ on this rig) and add them to the
# app's playlist, in that order. Tone-High must immediately follow Tone-Low. Use a playlist with only these two items
# when preparing a fresh rig. The gate starts the first SID briefly if it needs to show Listen on.
```

### Five pieces of rig state that look like defects

- **The Ultimate's own master volume.** The app mutes the machine when playback pauses, and the
  gate pauses between stages, so `Audio Mixer / Vol Master` is often left at `OFF`. `av-clarity`
  and `av-latency` start their tune over REST rather than through the app, so nothing unmutes it
  for them and they grade silence — reported as "0 tone bursts found — is the phone audible?",
  which points at the phone, the microphone and the mirror, none of which is the problem.
  `preflight` now reads the item, sets it to the item's own default if it is `OFF`, says so in its
  line, and puts back whatever it found.
- **A closed section renders nothing.** Home's sections remember being closed, and a closed one has
  no children in the DOM at all — so a control inside it is absent rather than merely off screen,
  and a click on it silently does nothing. The joystick harness opens Quick Actions and Live View
  itself before looking for the Game Mode tile and the Watch switch.
- **The Ultimate's Joystick Swapper.** `U64 Specific Settings / Joystick Swapper` also applies to the
  ports that `machine:input` drives. With `Swapped`, a direction the app relays to port 2 arrives on
  port 1. Every relay request succeeds, but the probe reads port 2 and reports `0 frames` held and
  `0 cells` moved, on every phone. The `input` stage sets the item to `Normal` for its own duration,
  says so in its result line, and puts the found value back.
- **A display-size override left over from a small-screen audit.** `wm size 480x640` and
  `wm density 240` stay in force until they are reset. `input` taps the on-screen stick at coordinates
  derived from the page's own `devicePixelRatio`, and under a size override those taps land where the
  stick is not, which also reads as `0 frames` and `0 cells`. `av-clarity` fails alongside it with
  "only 0 tone bursts found". `preflight` refuses to run under a size override and names the commands
  that reset it. A density override alone does not move the taps: `input` passes on the Pixel 4 at a
  density of 396 instead of 440.
- **A machine left inside a previous stage's program.** `input` uploads a probe program and
  `av-clarity` starts a tune, and neither takes on a machine that is still running something. The
  probe's telemetry block never appears, which the stage reports as "joystick-probe did not start",
  and the tone stimulus is heard as one burst instead of eight. `preflight` now resets the machine
  before anything else, the same reset `silenceC64` already performs between the audible stages.

### A loudspeaker on the C64U makes every audible stage look like a defect

The microphone hears the room, so anything audible other than the phone under test is graded as if
the phone had produced it. A loudspeaker wired to the C64U's own audio output plays the stimulus
live, and the phone plays the same stimulus about 190 ms later, so every note is heard twice. On
1 November 2026 this made `av-clarity` grade 70 to 82 of 82 notes defective on the Pixel 4, on the
current build and on the 1.1.5-rc2 release alike. With the loudspeaker switched off the same stage
graded 82 tones, 0 defective, 0% dropout, three runs in a row.

Several measurements were consistent with a fault in the phone and were not:

- The PCM the app hands to its `AudioTrack` (`StreamUdp.startAudioCapture` and `readAudioCapture`,
  graded with `audio_e2e_probe.py analyse`) was clean: 0 of 121 notes defective.
- A clean reference played through the phone with Web Audio graded 0 of 81 defective.
- `dumpsys media.audio_flinger` showed no underruns during the failing runs.
- The result changed with the phone's screen state and with the video mirror, because those change
  how loud and when the phone's own copy arrives relative to the live sound.

The Pixel's `preflight` now checks the room. It switches the Pixel's mirror off, plays the probe on
the C64 for 8 seconds, and fails when the microphone hears more than three of its tones, naming a
loudspeaker on the Ultimate and a phone still playing as the likely causes. A burst counts only when it
is at or above -60 dBFS and fits the ladder's order and timing. Until December 2026 every burst the
detector read was counted. The detector compares the ladder's bands with each other and has no absolute
level, so it also read the microphone's own hum near 870 Hz at -70 dBFS. With the C64 and both phones
silent it counted 0 to 9 bursts per 8 seconds, all of them 870 Hz, and preflight failed on a quiet room.
A phone at volume 5 puts the ladder between -32 and -48 dBFS. The same check by hand: with both phones
idle and `Vol Master` at its default, `audio_e2e_probe.py run --room` must report at most three ladder
tones, and the microphone floor in 300-6000 Hz should sit near -60 dBFS.

A phone that is listening to the Live View mirror is silent once the gate has reset the C64, because
the reset ends the stream. A loudspeaker wired to the Ultimate is not affected by that reset, which
is why the check plays the probe after it.

The pitches are far apart and deliberately not an octave — an octave shares harmonics, and one
tone is then mistaken for the other — and both are where a phone speaker actually works. The
stages check the playlist first and name what is missing rather than grading something else.

The high tone was 1850 Hz until it was lowered to 900. This gate runs next to somebody for a minute
at a time and a sustained sawtooth at 1850 Hz is unpleasant to sit beside, which is reason enough on
its own. Nothing is lost by it: 550 and 900 are a ratio of 1.64, so neither is an octave, a fifth or
a fourth of the other, and 550's second harmonic at 1100 Hz stays clear of the ±6% window the pitch
check draws around 900 Hz (846–954 Hz). **If you have older Tone-High files on an Ultimate,
regenerate them** — the stages find the tunes by the title in the SID header, so an 1850 Hz file
still called Tone-High will be graded at 900 Hz and read as silence.

Generate them **loud**: `--waveform sawtooth --volume 15`. The generator defaults to a triangle at
volume 4 of 15, which is the quietest and most harmonically bare thing a SID can produce, and at
550 Hz that puts almost all of its energy at the bottom edge of the 300-6000 Hz band the graders
work in. The stages run at `--tone-volume` (default 8). At 3 and 4 the tone peaked at about -63 dBFS with the
microphone at the grille, below the -60 dBFS floor, and both stages failed as unmeasurable; at 8 they pass.
The ceiling of 10 still applies. A stage that is still too quiet fails naming the measured peak, the floor
and the volume it ran at.

**`steady_tone_grade.py` refuses to grade what it cannot hear**, in two distinct ways, because the
two have different causes and different fixes:

- `NO TONE` — the pitch is present in under 20% of windows, which is what an empty room looks
  like. Check that something is actually playing before reading anything else in the report.
- `TOO QUIET TO GRADE` — the tone is there but under `-60 dBFS`, where the presence test cannot be
  separated from the room. Move the microphone closer to the grille (`AGENTS.md`'s 27 dB SNR figure
  is measured 4 mm from it).

Both matter more than they look. An earlier version of this grader used a 6 dB signal-to-noise
margin, and with nothing playing at all the loudest bin inside its search window around 550 Hz was
room noise: it cleared that margin often enough to report the tone "present in 45% of windows, 11
cents sharp". A silent room was graded as a quiet, slightly detuned tune, and that reading sent an
investigation after the wrong thing. The margin is now 12 dB and the same recordings grade as
`NO TONE` at 0.5% presence.

The margin is measured against the room's noise floor across the whole take: the 20th percentile of
each window's noise within half the pitch either side of the tone (300–825 Hz for the 550 Hz tune).
The tone's own level is the median of the windows that stand above that floor, so a knock that is louder
than the tone does not make the tone read as absent.
A dropout is the tone falling, not the room rising. Judged against each window's own noise over the
whole band, chirps and bursts of room sound failed 14–22% of steady 550 Hz takes whose own level never
fell, and the gate reported dropouts that had not happened.

## Audio discipline

This runs next to somebody. The rules are enforced by the runner, not left to judgement:

- The phone is set to **volume 5 of 25** for the run (`--volume`), and to **8** for the two ten-second
  tone stages `sid-remote` and `sid-local` (`--tone-volume`), and restored afterwards. The runner **refuses**
  to run above **10**, which is a hard ceiling from `AGENTS.md` and not a tuning parameter.
- Every grader is band-limited to **300–6000 Hz**. The room's noise is almost all below 300 Hz,
  which a phone speaker barely reproduces, so a quiet phone still measures — 27 dB median SNR at
  volume 10 with the microphone at the grille. A broadband reading of the same recording looks
  hopeless and has caused an agent to wrongly conclude the microphone was unusable.
- Each stage plays only for as long as its grader needs, and the C64 is **silenced between stages**
  with `machine:reset` rather than left running. The total audible time is printed at the end so it
  can be argued down.
- The volume is stepped with the hardware key events. `cmd media_session volume --set` reports
  success and leaves a muted stream where it was, which is how a run once played at 11 of 25.
- **The rig is put back the way it was found** — the phone's own volume and its own Listen and
  Watch, captured in `preflight` so `--only` and a mid-run failure restore them too. A mirror left
  running keeps the Ultimate pushing two multicast streams into the room's Wi-Fi, which is exactly
  the traffic the next measurement is trying to characterise.
- A `machine:reset` that fails is reported rather than swallowed: it means the C64 is still making
  a sound, and that the next audible stage is grading on top of it.

## What the gate refuses to grade

`av-clarity` reads its verdict out of `audio_e2e_probe.py`, and the dangerous failure there is a
MISSING number being read as a good one — a probe that dies before its analysis still leaves the
earlier metrics in the output. So the parser is an exported pure function, `gradeClarityOutput`,
and it throws unless the probe printed its `VERDICT` line. It reads both `defective notes N of M`
and the probe's own `defective notes none of M`; an absent line is neither and is refused.

It is deliberately **not** keyed on the probe's exit code: the probe exits non-zero for its own
strict clean/breaking-up verdict, which is a stricter bar than this gate's thresholds, so treating
that as a crash would fail every run that was merely imperfect.

`tests/unit/tools/mergeGateClarity.test.ts` covers those refusals. It is the part of the gate that
can be checked without a rig, which is why it is worth checking.

## Keeping the evidence

`--keep-dir <dir>` keeps what each run measured, in `<dir>/<timestamp>-<host>/<stage>/`. Without it
the recordings go to `--tmp` under fixed names and the next run overwrites them.

- `av-clarity/`: `mic.wav`, `wire.wav` (the multicast audio captured over the same 20 s),
  `probe.txt` (the probe's full output) and `app-audio-stats.json`. Explain a sequence error with
  `python3 tools/hil/explain_clarity.py <run>/av-clarity`.
- `av-latency/`: `mic.wav`, `wire.wav`, `correlation.csv` (broadband and per-tone curves by lag),
  `latency.json`, `probe.txt` and `app-audio-stats.json`.
- `sid-remote/`, `sid-local/`: `mic.wav`. `crossfade/`: `app-pcm.wav`. The run directory holds `gate.json`.

`av-latency` reports the per-tone lag. The probe correlates the wire and the microphone two ways:
by broadband envelope, and per ladder tone. The barcode stimulus has the same broadband envelope in
every 239.4 ms slot, so the broadband correlation has a peak per slot, and only the speaker's
per-tone loudness decides which one is highest. Run `2026-10-02T13-54-22` took a peak two slots out
and reported 750 ms for a path that measured 272 ms per tone and 271-284 ms in the five other runs
that day. Each tone sounds once per 1.9 s cycle, so the per-tone correlation has one peak in the
window, and that peak is the stage's reading. When the broadband peak is more than half a slot away
from it, the probe prints a `WARNING` line and the stage detail ends with
`measurement warning: broadband peak ... is +N slots ...`. The stage still passes on the per-tone
reading. If the per-tone score is below 0.3 (no barcode playing), the probe falls back to the
broadband peak and warns that it can be off by whole slots. The stage fails when the per-tone score is
below 0.3, which means the microphone did not hear the wire: with no phone playing it stayed below 0.07
in 18 recordings, and it was 0.88 or more in every run where the phone was heard. The stage used to fail
on the broadband correlation instead. That follows overall loudness, so knocks on the desk beside the
microphone lowered it to 0.17-0.25 while the per-tone score and the latency did not change.
`gradeLatencyOutput` refuses output whose `LATENCY` line does not say which correlation it came
from; `tests/unit/tools/mergeGateLatency.test.ts` and `tools/hil/tests/test_latency_reading.py` cover
both. `app-audio-stats.json` records the depth the app reported during the same capture. See
`tools/hil/README.md`, "Explaining a gate result", for the other tools.

`av-clarity` grades the recording band-limited to 300-6000 Hz, and reads a note on whichever of its
first four partials carries it. At gate volume the Pixel 4's speaker can put a note's third harmonic
above the note itself: in runs `2026-10-02T13-55-53` and `2026-10-02T13-57-24` the 1210 Hz and
1350 Hz notes measured 3632 Hz and 4054 Hz. The grader used to measure only at the fundamental, with
2 ms windows that also picked up the room's rumble below 300 Hz. Those runs failed on "1 tones
arrived out of order" and "15 of 82 notes defective" while every tone was in the recording, in order
and on its slot, and the wire captured over the same 20 s was clean. A note's harmonics count toward
it only while its own fundamental is present: at least half the strongest ladder fundamental in that
window, and at least a tenth of the note's own strongest partial. A sound at 3630 Hz with nothing at
1210 Hz is therefore not read as 1210 Hz, and a substituted, missing or reordered note is still a
sequence error. A note's edges are where its level stays below half its median plateau for 3 ms.
A knock near the microphone can raise every ladder band for one or two 25 ms windows while a note
continues under it. Run `2026-10-02T14-51-40` read one 1210 Hz note as two and failed on "1 tones
arrived out of order". Up to two such windows between two runs of the same note are now read as that
note, as long as the whole span is no longer than one note. A note played again after the ladder's
79.8 ms silence is still a replay, and a gap inside a note is still graded by the dropout pass.
`explain_clarity.py` reads a harmonic the same way and shows it as `heard x3` in its timeline.
`tools/hil/tests/test_clarity_harmonics.py` re-grades 4 s excerpts of both kept recordings.

## Reading a failure

The stages are ordered so that the first failure is the most likely cause. In particular: if
`av-clarity` fails but `wire` passed, the Ultimate is sending a clean stream and the fault is in the
link or the app — not in the stimulus, and not in the device. Both facts are in one run, which is
the point of running them together.

The crossfade stage temporarily sets a short default duration and lets Tone-Low advance naturally to Tone-High. It restores the prior duration afterwards. The Next button makes an immediate cut, so it exercises a different transition.

## Known results, and one conclusion that did not survive

Measured on this rig (Pixel 4 on Wi-Fi, C64 Ultimate fw 1.2.0, host on Ethernet), 2026-08-04.

A full run on the shipped build, with the gate setting Listen and Watch itself. The
`search-latency` stage was added on 2026-08-29 and so has no row here:

| Stage        | Result                                                                           |
| ------------ | -------------------------------------------------------------------------------- |
| `preflight`  | pass                                                                             |
| `input`      | pass — held direction moved 10 cells; 20/20 rotation checks                      |
| `wire`       | pass — sender loss 0.00%, inter-arrival p99 4.18 ms                              |
| `av-clarity` | pass — 82 tones, 3 defective, 0% dropout                                         |
| `av-latency` | pass — 527 ms wire → speaker, correlation 0.885                                  |
| `sid-remote` | **fails in the harness** — the transport says playing, the clock stays at `0:00` |
| `sid-local`  | **fails in the harness** — same                                                  |
| `crossfade`  | **fails in the harness** — nothing to grade, so the join is inconclusive         |

The three playback stages are wired: they drive the app's own **Listen on** control, record the
microphone, and grade with real graders. They do not pass yet, and the reason is located.

**Local playback itself works.** Playing the untouched `Tone Low 550Hz` from the HVSC search sheet
starts it properly — `playback-elapsed` advances and `dumpsys media.audio_flinger` shows an active
track. The harness's other route does not: clicking a `playlist-item` and then `playlist-play`
leaves the transport showing Pause with the clock frozen at `0:00`. Clicking a row most likely only
selects it while `playlist-play` resumes the _current_ track, so nothing is ever started. That is a
harness bug to fix, not a product one, and it is the next thing to do here.

The stages now refuse to record at all when the clock has not moved. They wait for the clock to go back
from its previous reading and then advance (`tools/hil/tune_start.mjs`). Until December 2026 the wait
also required every reading to be below the previous one, which no counting clock can satisfy after it
was left at `0:01`, so the first attempt failed with "the clock never started counting" and a retry passed. Without that guard they spent
ten seconds recording a silent room and then reported an audio verdict about it — which is how an
earlier round of this investigation concluded the pipeline was broken when nothing had been playing.

The playback stages stop the loaded tune before they choose the output (`tools/hil/pick_output.mjs`). The
app launches a loaded tune again, even a paused one, when the output changes. Every full run ends with
`crossfade`, which leaves the output on Local with the second tune loaded, so the next run's `sid-remote`
had two launches under way. When the moved tune's clock reached `0:01` before the stage's own tune had
started, the recording began too early and the silence before the tone was reported as a dropout of about
200 ms. A gap that starts at 0.00 s in `mic.wav` is that fault; a dropout in playback lies later.

**A second self-inflicted wound worth not repeating.** The `XF Low` / `XF High` tunes in the
playlist were replaced underneath the app's own HVSC library (`run-as ... cat > files/hvsc/...`) to
make them louder, against index entries the app had written days earlier. They stopped playing
entirely — request logged, no launch, no error — while untouched tunes in the same folder play
fine. Do not edit files under `files/hvsc/library/` while the app holds an index of them; add a new
tune through the app instead.

One thing that was not a defect at all: a report of no sound from the phone. `STREAM_MUSIC` was
muted on the device and the C64 was running the joystick probe, which is silent except for a blip
on fire.

## av-clarity repeatability (2026-10-18)

At volume 3, 60 repeated runs of `av-clarity` on one build gave 15 to 17 passes in 20. Every failure had a complete capture
on the wire; the microphone showed notes at the floor of its range (-50 dB) lost to room noise, a loud tonal transient in the room read as a
note, or, once, the audio stopping at the phone. At volume 5, 20 of 20 consecutive runs passed (0 to 1 defective notes of 82).
The gate default is therefore 5 of 25, still under the ceiling of 10. The grader also ignores a window whose loudest band is
more than 15 dB above the ladder's own plateau (`mask_room_transients`), and the app restarts a lost audio stream.
