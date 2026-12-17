# Roll-out plan: every C64 owner ends up connected

**Goal:** the wizard opens for everyone who never connected, can be reopened at any time, and the app finds the C64 by itself on ordinary home networks.
**Basis:** `connection-resilience-review.md` in this folder ("review" below; § is its section).
**Shape:** three pull requests, then a measurement that decides whether a fourth is needed. No release is included.

## Please confirm or change

- **Wizard after an update:** opens once, at the connect step, for installs that never connected. Anyone who skipped it in 1.2.5 is not interrupted again, but gets "Connect your C64" as the main button.
- **Single C64 found, no password, none used before:** the wizard connects by itself and shows "Not this one".
- **Starting this plan allows:** branches, commits, pushes, opening pull requests, and the device checks listed below.
- **It does not allow:** merging, tagging, releasing, switching any power outlet, or changing settings on the C64U. You merge.
- **Wi-Fi routing (PR 4)** starts only after you have seen the measurements.

## Team

At most three agents run at once. A finished agent gets its next task by message, so it keeps its context.

- **Lead: Opus 5.5, main session.** Writes briefs, decides, reads every diff, checks evidence, writes pull request text. Writes no production code.
- **Engineer A: Sonnet.** Wizard, entry points, dialogs, wording, keypad operation.
- **Engineer B: Sonnet.** Saved devices, discovery, reconnection, Kotlin search.
- **Runner: Haiku.** Test and lint runs, scenario reruns, control inventory, screenshots. Gets exact commands and expected results.
- **Reviewer: a fresh Sonnet per pull request.** Sees the diff and the review, not the lead's opinion.
- **Network specialist: Opus 5.5, PR 4 only.** Android network binding and the native request path.
- Codex Luna only for tiny, fully specified edits. No Fable agents.

## Step 0: prepare (lead, runner)

- Create worktrees `../wt-connect-a` and `../wt-connect-b` from `origin/main`. Run `npm ci` in each; do not link `node_modules`.
- Copy the review and this plan into `docs/research/device-discovery/` on the first branch.
- Turn the 15 scenarios of the review into `playwright/connectionScenarios.spec.ts`, for both editions. Record today's results first.
- Let `deviceDiscovery.web.ts` simulate the network type, so "not on Wi-Fi" can be tested.

## PR 1: users who are stuck now

1. **B: a failed attempt no longer counts as connected (§4.1).** `persistDiscoveredDevice` stores identity and address only. `lastSuccessfulConnectionAt` is set only after a completed connection. Check all three callers and every reader of the value.
2. **B: check a typed address before saving it (§4.7).** If nothing answers, `hostEdit.ts` leaves the saved device and its unique ID unchanged.
3. **A: open after an update (§2.1).** Remove the tour condition from `isWelcomeDue`. If the tour was already answered, start at the connect step and finish on Home.
4. **A: safe manual mode (§2.2), after 1 and 2.** Closing it keeps the connection, start-up mode and tour. When connected, it offers "Connect another C64".
5. **A: entry points.** Settings > Connection, Home card, Demo Mode offer, app search, Docs, and the status badge and Diagnostics while nothing is connected.
6. **A: connection before Demo Mode (§4.3).** "Connect your C64" is the main button and visible without scrolling at 320 x 427. Title: "Can't reach your C64" if it connected before, otherwise "Connect your C64".
7. **B: search during Demo Mode (§4.4).** First search after 30 s, then at the offline intervals, or at the longest interval if the user chose Demo Mode. A find shows one quiet notice and never switches by itself.
8. **A: "Is your C64 connected to your home network?" (§4.2).** Cable, Wi-Fi or not sure, each with steps. Menu names are checked on the C64U before merge.

**Done when:** scenarios A, A2 and A3 open the wizard; E2 shows the new main button; H shows the notice within 75 s; a wrong password leaves the user "never connected"; every entry point works with keys only.

## PR 2: faster recovery

- **B:** react to every change of network type; on reaching Wi-Fi or Ethernet, check and search at once (§4.5).
- **B:** use the wizard's check for every never-connected user who sees connection help (§4.9).
- **B:** ask before switching to a C64 with a different unique ID (§4.11).
- **A:** connect automatically to a single found C64 (§4.10).
- **A:** correct the wording for each edition, with a test over all connection texts (§4.12). Keep the screen on during the connect step.

**Done when:** mobile data to Wi-Fi starts a check and a search without leaving the app, and H2 connects without a choice.

## PR 3: better search

- **B, in `DeviceDiscoveryPlugin.kt` (§4.8):** search Wi-Fi and Ethernet first and skip mobile networks; retry addresses that timed out; add neighboring blocks on networks larger than /24, with a fixed limit; report each C64 as soon as it answers.
- **A:** show early results in the wizard and the device picker.

**Done when:** unit tests cover /16, /22 and /24, and a normal /24 search takes no longer than today.

## Measurement, then PR 4

- Normal phone, Wi-Fi without internet, mobile data on: does C64 traffic fail? Repeat with a VPN.
- Keypad handset: which network type is reported, and what does "Open Wi-Fi settings" show?
- The lead reports results and a recommendation. **Stop here for your decision.**
- If confirmed: Wi-Fi for C64 traffic only, plus hints for VPN, isolated Wi-Fi and Wi-Fi without internet (§4.6, §5.2).
- Later, not in this plan: picture pages, UDP identification, Android 17 permission.

## Checks for every pull request

- Each fix has a test that fails when the fix is reverted. The reviewer repeats this for the riskiest one.
- Run the `ship-gates` skill, then merged coverage: 93% lines, 85% branches, 94% of changed lines.
- Update `docs/cta-inventory.md`, affected manual text, golden traces if request order changes, and only the screenshots that changed.
- `connectionManager.ts` has 6 lines left before its size limit and `store.ts` has 8, so new logic goes into new modules.
- Real update from 1.2.4 (tour skipped, never connected) on an emulator, so no phone loses its app data.
- Keypad handset with the C64U: install over the existing app, open the wizard by hand, close it, reconnect, all with keys.
- Hardware merge gate, compared with `main` for stages that already fail there. Phone volume stays at 10 of 25 or lower.
- Take the device lock first. If another session is using a device, wait and say so.

## Main risks

- **The wizard interrupts someone whose C64 works.** Tests cover every way a saved device can exist without a successful connection.
- **More searching overloads a C64.** Existing request limits stay. The runner compares request counts before and after.
- **Reopening the wizard disturbs playback or Live View.** PR 1 tests opening and closing it during both.
