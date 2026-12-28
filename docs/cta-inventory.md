# CTA Inventory & Keypad Navigation Reference

This document is the **authoritative, maintained inventory of every CTA**
(call-to-action / interactive control) in C64 Commander, organised by page and
hierarchy, together with the keypad / D-pad / T9 mapping used to reach and
operate each one without a touchscreen.

It is the reference checklist for keypad-first devices (D-pad + numeric T9
keypad remotes such as the Commodore _keypad handset_, and Bluetooth keyboards).
It complements:

- `docs/keyboard-input.md` — the keypad/keyboard/T9 feature design and semantics.
- `docs/features-by-page.md` — the broader user-facing feature surface.

Open card bodies with remembered heights can wait outside the viewport. Scrolling toward a card,
an explicit search/tour section request, or keypad traversal of its active surface builds the body.
Tab shortcuts and global overlays do not build the page they leave; navigating an overlay builds
only bodies inside that overlay. The controls and their focus grouping below remain the same.

> **MAINTENANCE (mandatory).** Whenever a CTA is added, removed, re-typed,
> re-grouped, or moved to a different page/route, **update this document in the
> same change**. See the rule in `AGENTS.md` ("CTA inventory upkeep"). Counts in
> §3 are a quick tripwire: if a page's interactive-element count changes and this
> file did not, the change is incomplete.
>
> `npm run lint:reference-docs` checks the mechanical half: every `data-testid` on
> an interactive element in `src/pages` or `src/components` has to be mentioned
> here. It reads the abbreviations this document already uses — `a|b|c`, `{a,b}`,
> `<slot>` and `*` — so an entry may keep naming a family in one token. It cannot
> judge keypad reachability, which still needs the §7 device pass.

Last verified on real hardware: **Pixel 4 (Android 16)** against a real **c64u**
(firmware 1.1.0), app `0.8.8-b92e0`, branch `feat/keyboard-input`,
`keypad_input_enabled = on`.

---

## 1. The keypad device model

The device is assumed to have a D-pad + numeric-T9 remote. Its physical keys emit
standard Android key codes; the app's `keypad` input profile
(`src/lib/input/profiles/keypad.ts`, merged over `defaultKeyboard`) normalises
them to **semantic actions** (`src/lib/input/keyEvent.ts`). The exact
`KeyboardEvent` an Android WebView surfaces for a key is not its Android key
code. Measured on a Pixel 4: the D-pad arrives as ArrowUp/Down/Left/Right, OK as
Enter (13), the digits as `"0"`–`"9"` with an empty `code`, and ✱ / # as `"*"` /
`"#"` with key code 0. The soft keys arrive as `"Unidentified"` and Menu not at
all, so the native shell forwards those three with the codes `SoftLeft`,
`SoftRight` and `ContextMenu`. Back never reaches the page: the app's own Back
listener delivers it as an Escape keydown with no key code at the focused
element. Android key codes are never bound as DOM key codes, where 17, 18, 20
and 82 mean Ctrl, Alt, Caps Lock and R.

A keypad handset may report its keys differently. Measured on one: the top-left
soft key arrives as Android `BACK` (Linux scan code 158) and the top-right one as
`MENU` (scan code 139), OK as `ENTER`, and the F1 / F3 row as Linux `KEY_F21` /
`KEY_F23`, which Android has no key code for, so the WebView delivers
`{ key: "Unidentified", code: "F21" }`. `BACK` stays Android Back. A `MENU` with
scan code 139 from a physical device with a D-pad is forwarded as `SoftRight`, so
it also deletes in a text field. The keypad profile binds `F21` and `F23` by code.

| Physical key          | Android keycode                     | Semantic action    | Behaviour in app                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------- | ----------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-pad **Up**          | `DPAD_UP` 19                        | `dpadUp`           | Move to previous sibling CTA/group in scope (wraps). On the page's first stop, scrolls the page up while it has content above, never so far that the selected stop leaves the screen, before moving to the app bar. On a focused slider thumb: **moves focus** (does not change value).                                                                                                                                                                                                                            |
| D-pad **Down**        | `DPAD_DOWN` 20                      | `dpadDown`         | Move to next sibling CTA/group in scope (wraps). On the page's last active stop, Down scrolls the page toward content below it, by at most one viewport and never so far that the selected stop leaves the screen, before moving to the tab bar. In a dialog or sheet whose body scrolls, Down on the body's last control scrolls the body the same way before moving on to the footer buttons or wrapping (Up likewise toward its top).                                                                           |
| D-pad **Left**        | `DPAD_LEFT` 21                      | `dpadLeft`         | On a value control (slider/tabs/segmented): **decrement / previous**. Otherwise previous sibling.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D-pad **Right**       | `DPAD_RIGHT` 22                     | `dpadRight`        | On a value control: **increment / next**. Otherwise next sibling.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D-pad **OK / Center** | `DPAD_CENTER` 23 or `ENTER` 66      | `center` / `enter` | **"OK goes in":** descend into the focused group, or activate the focused leaf. On a Select: opens the dropdown.                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Back / Clear**      | `BACK` 4                            | `back`             | **"Back goes out":** dismiss overlay → leave field → ascend group → finally the previous route, or, on the first route of the session, send the app to the background as Android's own Back does. Works with `keypad_input_enabled` off too.                                                                                                                                                                                                                                                                       |
| **Call / Send**       | `CALL` 5                            | `activate`         | Primary activate of the focused leaf.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Menu**              | `MENU` 82                           | `openMenu`         | Right soft-key "Menu": the focused control's own context menu, else the **Quick Menu** (jump-to-page / Game Mode / Diagnostics / Switch device). A card or other group has no menu of its own, even when a row inside it does.                                                                                                                                                                                                                                                                                     |
| **Left soft key**     | `SOFTLEFT` 1                        | `softLeft`         | Follows the Back chain (Back/Close/Done/Cancel, or Leave app on the session's first page on Android, where Back puts the app in the background; no word on the first page elsewhere, where Back does nothing). While a closable notification is open and no overlay is, it closes the newest notification. Inside an open dialog, sheet or the tour it closes it, as Back does, unless the surface declares otherwise with `data-back-action` (`back`, `cancel`, `done` or `none`). Forwarded by the native shell. |
| **Right soft key**    | `SOFTRIGHT` 2                       | `softRight`        | Same as Menu. In a text field that holds text, **deletes the last character** (T9 editions; the guidance bar labels it Delete). Forwarded by the native shell.                                                                                                                                                                                                                                                                                                                                                     |
| **1–9**               | `KEYCODE_1..9` 8–16                 | `digit1`–`digit9`  | In a text field: T9 entry. In a "View all" list with a letter rail: **jump to a letter** (see that overlay below). Outside a field: **jump to tab 1–6** (Home/Play/Disks/Config/Settings/Docs); **7 opens Search**, on its own listener so it survives `keypad_input_enabled = off`; **8 pauses or resumes** the machine and **9 resets** it (after a confirmation). 8, 9, 0, ✱, # and Call ignore key repeat.                                                                                                     |
| **0**                 | `KEYCODE_0` 7                       | `digit0`           | In a text field: T9 entry. Outside a field: **enter Game Mode** (starts the remembered Watch/Listen and opens the sheet ready to play). Inside the Remote Input sheet it is a joystick direction, which the open-overlay exclusion keeps this shortcut away from.                                                                                                                                                                                                                                                  |
| **✱ (star)**          | `STAR` 17                           | `star`             | In a hostname field: cycle separators `. : - _ /`. In another text field: switch the case of the last letter. Otherwise **open Diagnostics**.                                                                                                                                                                                                                                                                                                                                                                      |
| **# (pound)**         | `POUND` 18                          | `hash`             | In a text field: switch between letters and digits. Otherwise **open the Device Switcher** (= badge long-press); with one saved device a message says there is no other device to switch to.                                                                                                                                                                                                                                                                                                                       |
| (desktop equiv.)      | `ESCAPE` 111 / `Esc`                | `escape`           | Dismiss overlay / ascend — **never navigates the route** (only Back/soft-left do).                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **F1**                | verified WebView key, or code `F21` | `function1`        | Neutral function action. In C64U Remote normal navigation it runs the persisted F1 assignment (default **Play/Pause**); C64 Commander retains its transport shortcut. On an intentional C64 input surface it sends literal C64 F1. Dialogs, capture, text entry, and View consume it. The app sees the key only when the handset's own keypad settings assign it no action. A key with any assigned system action, on any gesture, is kept by the system.                                                          |
| **F3**                | verified WebView key, or code `F23` | `function3`        | Neutral function action. In C64U Remote normal navigation it runs the persisted F3 assignment (default **Next tune**); C64 Commander retains its transport shortcut. On an intentional C64 input surface it sends literal C64 F3. Dialogs, capture, text entry, and View consume it. The app sees the key only when the handset's own keypad settings assign it no action. A key with any assigned system action, on any gesture, is kept by the system.                                                           |
| **Commodore**         | unknown                             | —                  | **Not bound.** Where measured, the system handles it as Home and it never reaches the app. A guessed code would shadow a key that already works. Intended action if it ever arrives: open Search (7 opens Search meanwhile). See Diagnostics → Key explorer.                                                                                                                                                                                                                                                       |

Desktop/Bluetooth-keyboard equivalents (`defaultKeyboard` profile): Arrows =
D-pad, Space = OK/center, Enter = enter, Tab/Shift+Tab = next/previous field,
Backspace = delete, Esc = back, F2 = right soft key, number row + `*`/`#` = T9.
F1 is the neutral `function1` action (see the F1 row).

### Persistent affordances while in key-navigation modality

- **Selected-control highlight:** `data-key-selected="true"` on exactly the
  current ring item (a steady ring), only while `keypad_input_enabled` is on and
  modality is `key-navigation`. Touch/click returns to pointer modality and
  clears it the same frame.
- **Guidance bar:** a fixed bar above the TabBar (at the screen edge while a
  dialog or sheet hides the TabBar) showing the breadcrumb plus the contextual
  soft-key labels — left = Back/Close/Done/Cancel/Leave app, or empty where Back does nothing, center = Open/Select/Adjust/Activate, or
  Expand/Collapse on a control with `aria-expanded` (by control kind; on a card
  whose only control is its header, by that control), right = Menu only where the focused control has a menu of its
  own. The breadcrumb names the selected control by its accessible name, or by a
  shorter `data-guidance-label` where that name is a sentence (the health badge
  reads "C64U: healthy"). On the compact profile the center key's "Activate", and "Select" in a soft-key menu such as Remote Input's, are
  left out, so the breadcrumb has room. While a single-line field on a page has focus, left and center read Done;
  while a T9 text field holds text, right reads Delete. Dialogs and sheets are placed above it; it hides while Search is open. On Home and Play with a device
  connected it also carries the **0 Game Mode** hint, so the shortcut is on screen
  exactly when the user is driving by keys.
- **Page loading stop:** while a page's code loads, `page-loading` (a
  `role="status"` "Loading screen..." message) is the only ring stop above the
  tab bar. It takes the default selection, the guidance bar shows it with no OK
  action, and OK does nothing; the page's own first control takes over once it
  registers.
- **Group scope outline:** `data-key-scope` dashed outline around the enclosing
  group while the ring is descended inside it.
- **Scroll into view:** a selected stop is scrolled clear of the app bar above and
  the guidance bar below, measured inside the container that scrolls it. A stop
  taller than that area is aligned by its top edge.
- **`aria-disabled` controls:** stay ring stops, as WAI-ARIA requires. Up/Down
  skip them and OK does nothing on them, but a selection already on one stays
  there (the Play/Stop button while a Stop is pending). A selected control that is
  natively disabled while the work it started runs (Home's Pause, Resume and Menu
  tiles) is held the same way. When the selected control is removed, the
  selection moves to the nearest remaining stop in its group, the following one
  first, and is scrolled into view.
- **OK acts on the highlight:** while keys drive the ring, OK activates the
  highlighted stop even when DOM focus was left on a different stop.
- **Field rows in a dialog or sheet:** Back while a field row's input is being edited
  returns to the row and keeps the dialog open; the next Back closes the dialog.
- **Closing a dialog or sheet:** the selection and DOM focus return to the
  control that was selected when it opened, also when Remote Input is closed
  from its keypad menu or after its "Other controls".
- **Destructive confirmations open on Cancel:** Reset and the other machine
  actions, Power off, Clear flash, Remove disk(s), Delete config, Delete device,
  Clear diagnostics, Clear custom edits, Clear playlist and Reset HVSC all open
  with Cancel selected, so OK pressed twice dismisses the dialog.

---

## 2. Navigation model (summary)

- **Up/Down** (and Tab/Shift+Tab) move between sibling CTAs and groups in the
  active scope and wrap. In a group whose only enabled stop is the selected one
  (a Config category collapsed from inside), they move among the group's
  siblings instead.
- **OK/Center/Call** descend into a group (a container with ≥1 enabled child) or
  activate a leaf. A group with a single enabled leaf activates it directly.
- **OK** in a single-line field on a page leaves the field after the field has
  handled its own Enter, as Back does.
- **Back/Esc/left-soft** dismiss the top overlay, then leave a focused field,
  then ascend one group level; only the hardware Back key / left soft key
  navigate the route when the chain is exhausted. **Esc never navigates.**
- **Left/Right** belong to the focused value control (slider, tabs, segmented);
  otherwise they fall back to previous/next sibling.
- **Sliders:** Left/Right adjust the value (the always-on value label and
  `aria-valuenow` update) and coalesce a key-repeat burst into one device write.
- **Dropdowns (Radix Select):** OK opens; while open, the dropdown owns
  Up/Down/typeahead/Enter; Back/Esc closes it without moving the ring beneath.
- **Text fields (T9):** digits/`*`/`#` route through the T9 composer when the
  field is the ring's current item under key-navigation modality; every other
  key passes through.
- **Always-reachable shortcuts:** digits `1`–`6` jump to a tab, `0` enters Game
  Mode (not on a device that cannot stream, such as a U2, the same gate as the Home
  Game tile), `*` opens Diagnostics and `#` opens the Device Switcher. All four share the
  same exclusions — never in a text field, never inside an open overlay. A tab jump
  keeps the page where it was left and selects the first of its own stops seen whole there, clear
  of the app bar and the guidance bar. At the top of the page, or when no stop is in view, it selects
  the page's first own stop and scrolls it into view. Until the next key, or for 3 s, it does so again
  after each change while the page settles, so late content cannot leave the selection off screen.
  The app bar's Quick menu button and badge (`data-focus-chrome`) are passed over and stay one Up away.

Discovery is automatic: the provider scans the active
scope (topmost dialog/menu/sheet, else the routed page + bottom TabBar) and
discovers every interactive element; `useFocusItem`/`useFocusGroup` only refine
id/order/label/grouping/activation.

Discovery alone does not prove reachability. Verify each scenario by independently
inventorying its enabled rendered controls, walking every group using only
Up/Down, OK and Back, and comparing the visited controls with that inventory.
Check visibility on each selection, both traversal directions, and order after
expanding or collapsing cards. Keep each card's stops together even during its
height animation. Dialogs, menus, conditional controls and device capability
variants need their own scenarios; reaching all six tabs does not cover them.

---

## 3. Per-page CTA counts (verified on device)

Counts are the number of discoverable interactive elements in the page scope
(excludes the device system bars; includes the 6 persistent TabBar tabs and the
persistent status badge that appear on every page).

| Page     | Route       |                                       CTAs | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------- | ----------- | -----------------------------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home     | `/`         |                                   120 (+4) | Dashboard: always-visible search, machine actions, quick config, LED, drives, printer, SID mixer, streams, config snapshots. Home search stays visible in a fixed card; Connect C64, Listen and play, and the device tour offer can collapse. **Screen colors** (`home-video-screen-colors`) was added as the first row of the Quick Config → Video card, taking the page from 113 to 114; it is unconditional and works while disconnected, and the controls of the sheet it opens are an overlay scope counted separately (§4.1). `+1` **Game Mode** tile behind `remote_input_enabled` and the device's streaming capability, first in the Quick actions grid (§3.2.1 order: safe first, destructive last). `+1` Remote Input tile behind `remote_input_enabled` (stable, enabled and user-visible by default in C64 Commander; disabled and hidden in C64U Remote per `variants/feature-flags/c64u-remote.yaml`). `+2` Content Explorer **Live View** card (`live-view-card`) beneath the quick actions — one Audio toggle (`av-audio-toggle`, `audio_mirror_enabled`) and one Video toggle (`av-video-toggle`, `video_mirror_enabled`) sharing the single app-wide A/V mirror session; both user-visible and non-developer, off by default until the phone stream receiver ships. Mounted only when the device advertises streaming (code-verified — see note below). `+4` the promoted tiles (Radio, Last, Recent, Live) moved into the Quick actions grid in 0.10.0-rc2 when the "Listen and play" section was removed. `-1` net from folding **Reboot** and **Power Off** into a single **Power** tile: two tiles out, one in. Power Cycle and Reboot (Clr Mem) were already flag-gated and out of this count. The four rows of the Power sheet are an overlay scope counted separately (§4.1). This total is derived from those deltas rather than re-counted on device.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Settings | `/settings` |                                   87 (+16) | Connection, devices, display (+2 native Android full-screen toggles), feature flags, network/cache, notifications, dev-mode, build info. Includes the 3 SID chip controls in the SID Radio group (one switch plus a two-button chip choice, §4.5), which are shown whenever on-device playback is on. The Crossfade group gained a fifth length (4 s), taking the page from 80 to 81. `+5` the Text size choice (four buttons) and the Allow-circuit-override checkbox, which gained a `data-testid` when its row became the target, taking it to 86. `+6` Content Explorer **Play and disk** controls: Search inside disk images (`in_image_search_enabled`), Answer cartridge boot menu (`launch_safety_enabled`, default on) plus its Menu key select and Boot settle input, and Video/Audio stream port inputs (shown when `audio_mirror_enabled` or `video_mirror_enabled`) (code-verified — see note below). `+4` the Game Mode block in **Remote Input**: `settings-joystick-key-layout`, `settings-game-mode-joystick`, `settings-game-mode-on-launch`, and (for a Custom layout) the nine press-to-bind slots `settings-joystick-bind-<slot>` with their `settings-joystick-clear-<slot>` companions. The **Keep device settings after a restart** checkbox (`settings-persist-config-to-flash`) in Device safety is unconditional and takes the page from 86 to 87. The Screen colors select (`settings-vic-palette`) was removed from the Live View streaming block and its controls now live on Home (§4.1); it sat among the mirror-gated stream controls that the `(+N)` tallies above never counted, so its removal changes no number here. `+2` the `demo_mode_enabled` flag (already in the `stable` group) flipped from off to on by default, so the **Automatic Demo Mode** checkbox and a new **Preview Demo Mode** button in the Devices group are now counted for the first time, taking the page from 87 to 89. `+1` the **Mute C64 seeking** select (`settings-c64-seek-mute`) below Disk first-PRG load in Play and disk, taking it to 90. `+2` the **SID emulation** choice (`settings-sid-engine-residfp`, `settings-sid-engine-sidlite`), which was developer-only and is now shown whenever on-device playback is on, taking it to 92. On Android the same group has a third button, **Fast & accurate** (`settings-sid-engine-sidplayez`), shown only where libSidplayEZ runs; it is not counted in the 92, which is measured on the web build. The Radio playlist limit input adds one control, taking it to 93. `-11 +1` the Audio processing controls (switch, three sliders, Reset, six preset buttons) moved to the Sound card on Play; the section keeps one **Open the Sound card** button. `+4` the **App mode** section: its header toggle and the three choice buttons (`device-less-choice-full-app`, `device-less-choice-demo-mode`, `device-less-choice-sid-player`), counted from the code and not yet enumerated on hardware. `+1` the **Connect your C64** button (`settings-connect-c64`), first control of the Connection section, counted from the code. |
| Play     | `/play`     | 49 (+2 Sound card, +2, +20 SID Radio, +18) | Transport, volume, playback flags, playlist, type filters, HVSC. The five type checkboxes became three (Songs, Progs, Disks) and the filter gained the toggle that folds it on the compact profile, 31 → 30 (code-verified). Include subfolders moved off this page into the Add items sheet (32 → 31). `+2` the **Game Mode** and Remote Input buttons, shown only while playing, behind `remote_input_enabled`, last in the sheet-actions row. `+20` the seekable progress bar, the **Listen on** group and the **SID Radio** controls, behind `c64u_sid_radio_enabled` / `c64u_local_engine_enabled`. `+17` **Find a tune** (open, search box, **Play all** over the results, per-row play and seed-a-station), the composer and the tune position on the metadata lines, the tune-notes reveal, **Play all N tunes**, and the six sleep-timer choices. The playback settings' own tune list was removed when the credits-line one arrived, so the net count is unchanged by it. `+2` the **Sound card** with its section closed: the toggle and the On/Off switch (§4.2). Its body controls (open card: ambiance arrows, chips and Previous, the tone curve, Reset, its four touch-only band and gain buttons, tone presets, Normalize volume, the two notched sliders and My sounds) are counted separately. `+1` **Share** (`tune-share`) on the About this tune row, rendered only for a tune whose HVSC path is known. `+1` the **sleep timer badge** beside the Play title (`app-bar-sleep-timer`), rendered only while a sleep timer is armed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Config   | `/config`   |                                         30 | Search + 22 config-category accordions (each expands to config-item rows).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Disks    | `/disks`    |                                    27 (+2) | Drive A/B/Soft-IEC controls, disk library. `+1` the **Disk collection** card toggle; `+1` Content Explorer **New disk** button (`new_disk_enabled`); the per-disk **Open (Disk Explorer)…** overflow action (`disk_explorer_enabled`) and the New-disk / Disk-contents dialogs it opens are documented in §4.3/§5 (code-verified — see note below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Docs     | `/docs`     |                                         47 | 18 guide-chapter toggles (the SID Player chapter was added), the Contents toggle and its 18 jump links, the tour button, and 3 external links. Paragraphs and steps inside an open chapter are reading stops for the keypad ring, not controls.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

> **Content Explorer CTAs — code-verified, not yet hardware-verified.** The six
> flag-gated Content Explorer capabilities (Disk Explorer, In-image search, Launch
> Safety, Audio Mirror, Video Mirror, New disk) contribute the conditional CTAs
> tallied in the `(+N)` columns above and detailed in §4.1/§4.3/§4.5 and §5. They
> were verified against source on branch `feat/content-explorer`; unlike the base
> counts in this section they have **not** yet been enumerated on real hardware.
> Keypad / D-pad reachability for them is derived from each control's type (dialog
> buttons, selects, checkboxes, and number inputs behave like their
> hardware-verified neighbours in §4). The "Last verified on real hardware" header
> above refers to the prior verification pass and is unchanged.

**Persistent on every page (counted within each page above):**

| CTA                   | Type         | testid                 | Reachable | Interactive        | Notes                                                                      |
| --------------------- | ------------ | ---------------------- | --------- | ------------------ | -------------------------------------------------------------------------- |
| Quick menu            | button       | `app-bar-quick-menu`   | ✅        | ✅                 | Opens the **Quick Menu** (§5) — the same dialog the keypad Menu key opens. |
| Status / health badge | button       | `unified-health-badge` | ✅        | ✅ (tap = details) | Tap = details; long-press / keypad `#` / Menu → **Device Switcher**.       |
| Tab: Home             | tab (button) | `tab-home`             | ✅        | ✅                 | Persistent bottom TabBar. On the selected tab: reopens the page at top.    |
| Tab: Play             | tab (button) | `tab-play`             | ✅        | ✅                 |                                                                            |
| Tab: Disks            | tab (button) | `tab-disks`            | ✅        | ✅                 |                                                                            |
| Tab: Config           | tab (button) | `tab-config`           | ✅        | ✅                 |                                                                            |
| Tab: Settings         | tab (button) | `tab-settings`         | ✅        | ✅                 |                                                                            |
| Tab: Docs             | tab (button) | `tab-docs`             | ✅        | ✅                 | OK on a focused tab switches route (verified).                             |

> **Live View in the app bar** (`unified-health-badge-live`): while an A/V mirror
> stream is live, the status badge carries a mark (a screen for the picture, a speaker
> for sound alone) and its accessible name ends ", Live View on". It is not a control.
> The one-tap stop that a separate app-bar indicator used to offer is **Stop Live View**
> in the Quick menu (`keypad-quick-menu-stop-live-view`), listed only while a stream is
> live and reachable from every page by touch (`app-bar-quick-menu`) and by keypad
> (Menu). On a narrow header, a badge that names the device puts the name on its own
> line above the marks (`unified-health-badge-stacked`), so a streaming mark no longer
> takes width from the name.

---

## 4. Page hierarchies

Legend — Type: `button`, `link`, `tab`, `slider`, `select` (Radix `combobox`),
`checkbox` (selection and filters, `role=checkbox`), `switch` (a setting that applies at once,
`role=switch`, see §4.7), `text`,
`number`, `password`, `search`. R = reachable via keypad, I = interactive via
keypad. `[disabled]` marks controls disabled by current state (legitimate, e.g.
not-connected / empty / single-device).

### 4.1 Home (`/`)

- **Search field** — button — `home-search-field` — R✅ I✅ — looks like a field, is a
  button: tapping it opens the full-screen search overlay (§5.0) rather than searching in
  place, so results get the whole screen instead of the strip above the keyboard
- **Tour: device steps offer** — `home-tour-device-steps-offer` — R✅ I✅
  `[visible once, after a first connection, when the tour's device steps ran without one]` —
  Show me (`home-tour-device-steps-start`) / dismiss (`home-tour-device-steps-dismiss`)
- **Listen and play** (`home-listen-and-play`) — four tiles, each disabled with its reason
  rather than hidden:
  - Radio — button — `home-tile-action.sid-radio` — R✅ I✅ `[disabled: SID Radio is off in Settings]`
  - Resume — button — `home-tile-action.resume-session` — R✅ I✅ `[disabled: nothing has been played yet]`
  - Recent — button — `home-tile-action.recently-played` — R✅ I✅ `[disabled: nothing has been opened yet]`
  - Live View — button — `home-tile-home.section.live-view` — R✅ I✅ `[disabled: no device, or Live View off]`
- **Connect a C64** (`home-connect-c64`) — button — `home-connect-c64-wizard` ("Connect your C64",
  the main button, opens the connection wizard by hand) — R✅ I✅ ; Connection settings — button —
  `home-connect-c64-setup` — R✅ I✅ `[only when the selected C64 has connected before; opens Settings
→ Connection]`
  `[visible only in the offline arrangement, in place of Quick actions]`; Use SID Player — button —
  `home-connect-c64-use-sid-player` — opens the Enter confirmation (SID Player, `SPM-HOME-04`); not yet verified on hardware
- **Connect your C64 in Demo Mode** (`home-connect-c64-demo`) — button —
  `home-connect-c64-demo-wizard` ("Connect your C64") — R✅ I✅ `[visible only in Demo Mode;
the card above is hidden there]`; opens the connection wizard by hand, and closing it leaves
  Demo Mode as it was
- **Lighting** — the card naming the look currently on the machine (chips `home-lighting-profile-chip`, `home-lighting-automation-chip`, `home-lighting-lock-chip` are display-only). Code-verified, not yet enumerated on hardware.
  - Why this look? — button — `home-lighting-why` — opens the **Context Lens** sheet
  - Hold look / Resume auto — button — `home-lighting-lock-toggle` — one button, two labels: it holds the current look against automation, or releases it again
  - Studio — button — `home-lighting-studio` — opens **Lighting Studio** (§5.1)
- **Header**
  - Quick menu — button — `app-bar-quick-menu` — R✅ I✅
  - Status badge — button — `unified-health-badge` — R✅ I✅
  - System info — button (`App … Device … Firmware …`) — `home-system-info` — R✅ I✅ (expands)
- **Quick actions** (`data-section-label="Quick actions"` group — listed in RING ORDER, which
  follows the DOM: frequent and safe first, destructive last in increasing severity)
  - Live — button — `home-tile-home.section.live-view` — R✅ I✅ _(flag `live_view_enabled`; needs a connected, streaming-capable device)_ — opens the **Live View** card
  - Game Mode — button — `home-machine-inline-openGameMode` — R✅ I✅ _(flag `remote_input_enabled`; shown only when the device supports streaming, the same gate as Live View, so not on a U2; disabled while disconnected)_ — starts the remembered picture/sound and opens the **Remote Input sheet** in Game Mode (§5)
  - Photo — button — `home-machine-inline-screenshot` — R✅ I✅ — accessible name "Photo of the C64 screen"; between Live
    and Radio; saves a screenshot and shows the thumbnail (`screenshot-thumbnail`) with **Open the screenshot** and
    **Share** (`screenshot-thumbnail-share`) — both R✅ I✅; **Try again** appears when saving failed. The thumbnail, a
    keypad, and iOS open the **screenshot dialog** (`screenshot-dialog`) with **Share** (`screenshot-share`, where the
    platform can share a file) and **Save** (`screenshot-save`, not on iOS) — both R✅ I✅; `screenshot-notice` is
    display-only
  - Input — button — `home-machine-inline-openRemoteInput` — R✅ I✅ _(flag `remote_input_enabled`; stable, enabled and visible by default in C64 Commander, disabled+hidden in C64U Remote)_ — opens the **Remote Input sheet** (§5)
  - Radio — button — `home-tile-action.sid-radio` — R✅ I✅ _(app setting `sid_radio_enabled`)_ — needs no C64
  - Last — button — `home-tile-action.resume-session` — R✅ I✅ _(needs a restorable playback session)_ — needs no C64
  - Recent — button — `home-tile-action.recently-played` — R✅ I✅ _(disabled while the list is empty)_ — needs no C64
  - Menu — button — R✅ I✅
  - Pause / Resume — button (toggles) — R✅ I✅
  - Save REU memory — button — `home-machine-inline-saveReuMemory` — R✅ I✅ _(flag `home_telnet_reu_snapshot_enabled`)_
  - Backup — button — `home-save-ram` — R✅ I✅ _(flag `ram_snapshots_enabled`)_
  - **Backup dialog** (`save-ram-dialog`, opened by `home-save-ram`)
    - CPU + RAM snapshot — button — `save-ram-type-cpu` — R✅ I✅ _(conditional on CPU-snapshot capability; `save-ram-type-list` scope)_
    - Program / BASIC / Screen / REU region presets — buttons — `save-ram-type-{program,basic,screen,reu}` — R✅ I✅
    - Custom ranges toggle — button — `save-ram-type-custom` — R✅ I✅ _(reveals `save-ram-custom-form` scope)_
    - Custom range start/end — text/number — `save-ram-custom-{start,end}-{i}` — R✅ I✅
    - Delete range — button — `save-ram-custom-delete-range-{i}` — R✅ I✅
    - Add range — button — `save-ram-custom-add-range` — R✅ I✅
    - Save custom — button — `save-ram-custom-confirm` — R✅ I✅
    - RAM folder — button (`...`) — `ram-dump-folder-trigger` — R✅ I✅ — where the snapshot is written; at the foot of this dialog, not a Quick Action of its own
  - Restore — button — `home-load-ram` — R✅ I✅ _(flag)_ — opens the **Snapshot Manager** sheet (`snapshot-manager-dialog`)
    - Filter snapshots — text — `snapshot-filter-input` — R✅ I✅
    - Type filters — buttons — `snapshot-filter-type-<type>` — R✅ I✅
    - Snapshot row — button — `snapshot-row` — R✅ I✅ (restores; carries its own delete and rename)
    - Delete a snapshot — button — `snapshot-delete` — the destructive action on the row, which
      stops the tap propagating to the row's own restore
    - **Restore confirmation** (`restore-snapshot-dialog`) — Cancel, plus either the single
      Restore — button — `restore-snapshot-confirm` — or, for an REU snapshot, the two ways it
      can be applied: Preload on Startup — button — `restore-reu-preload` — and Load into REU —
      button — `restore-reu-load`
    - RAM folder — button (`...`) — `ram-dump-folder-trigger` — R✅ I✅ — the same control as in Backup, at the end of the list
  - Reset — button (danger) — `home-machine-reset` — R✅ I✅ (confirm dialog, opens on Cancel) — keeps a tile of its own; it is among the most-reached controls in the app
  - Power — button (danger) — `home-power-actions` — R✅ I✅ — opens the **Power sheet** (`home-power-sheet`); disabled only when every row inside it is
  - **Power sheet** (`home-power-sheet`, opened by `home-power-actions`) — rows in increasing severity, each keeping the confirmation it had as a tile
    - Reboot — button — `home-power-action-reboot` — R✅ I✅ (confirm dialog)
    - Reboot (Clr Mem) — button — `home-power-action-rebootClearMemory` — R✅ I✅ (confirm dialog) _(flag `home_telnet_clear_ram_reboot_enabled`)_
    - Power Cycle — button — `home-power-action-power-cycle` — R✅ I✅ (confirm dialog) _(flag `home_telnet_power_cycle_enabled`; conditional on device capability)_
    - Power Off — button — `home-power-action-power-off` — R✅ I✅ (its own `Confirm power off` dialog, opens on Cancel)
- **Quick Config → CPU & RAM** (`home-cpu-summary`)
  - Turbo Control — select — `home-cpu-turbo-control` — R✅ I✅ (verified: opens Off/Manual/C64U Turbo Registers/TurboEnable Bit)
  - CPU Speed — slider — `home-cpu-speed-slider` — R✅ I✅ **(verified end-to-end: keypad Right 1→4 reflected in c64u firmware; Left restored)**
  - Badline Timing — switch — `home-cpu-badline-timing` — R✅ I✅
  - SuperCPU Detect — switch — `home-cpu-supercpu-detect` — R✅ I✅
  - RAM Expansion — select — `quickconfig-ram-expansion` — R✅ I✅
  - RAM Size (REU) — select — `quickconfig-ram-size` — R✅ I✅ _(conditional on RAM Expansion)_
- **Quick Config → Ports** (`home-ports-summary`)
  - Joystick Input — select — `home-joystick-swapper` — R✅ I✅
  - Serial Bus Mode — select — `home-serial-bus-mode` — R✅ I✅
  - Cartridge Preference — select — `home-cartridge-preference` — R✅ I✅
  - User Port Power — switch — `home-user-port-power` — R✅ I✅
  - _Every Quick Config row (`SummaryConfigControlRow`) whose item the connected device does not have — an Ultimate-II+ has no `U64 Specific Settings` — reads "Not available" and is disabled, and the focus ring skips it. A checkbox row shows the words instead of a box, so it is neither on nor off._
- **Quick Config → Video** (`home-video-summary`)
  - Screen colors — button — `home-video-screen-colors` — R✅ I✅ — first in the card, because it is the one row here people actually change; opens the **Screen colors sheet** (below) _(needs no device connection: the app's own palette is a local rendering choice, so the row stays usable while the rest of the card is disabled. The 16-swatch strip beneath it, `home-video-screen-colors-preview`, is display-only)_
  - **Screen colors sheet** (`screen-colors-*`, opened by `home-video-screen-colors`)
    - Show on: Local / Remote / Both — button ×3 — `screen-colors-local` / `screen-colors-remote` / `screen-colors-both` — R✅ I✅ _(group `screen-colors-target`; the same shape as the Play page's **Listen on**. Local paints this device's Live View only, Remote changes what the C64 itself draws, Both does each; `screen-colors-target-hint` states which, display-only. Laid out as an equal-width three-column grid rather than a wrapping row, so it holds one line on the compact profile — the column there is 262 CSS px and three wrapping buttons need 305; the origin icons are omitted because a third of that row cannot fit icon plus label)_
    - Follow the C64 — button — `screen-colors-follow-device` — R✅ I✅ _(Live View paints whatever palette the machine is set to, so the phone and the television match)_
    - Per-palette choice — button ×N — `screen-colors-palette-<id>` — R✅ I✅ `[the row being applied is disabled while its upload is in flight]` — the nine bundled VICE palettes (`cool`, `default`, `inverted`, `monochrome`, `muted`, `neonblast`, `night`, `vibrant`, `warm`), plus one row per `.vpl` already installed on the connected machine (`screen-colors-device-palettes`), read from the device's own preset list
    - Close — button — `screen-colors-close` — R✅ I✅
    - _The two halves are different things. The app's palette is **render-only**: the video stream carries 4-bit colour indices, so it cannot change what the device sent. Applying to the C64 uploads a `.vpl` into `/flash/data` and writes the `U64 Specific Settings` / `Palette Definition` config item, which changes the machine's own output on HDMI and analog, so the television changes too. Whether that survives a power cycle depends on **Keep device settings after a restart** in Settings (§4.5); `screen-colors-install-note` says so on the Remote and Both targets._
  - Video Mode — select — `home-video-mode` — R✅ I✅
  - HDMI Resolution — select — `home-video-hdmi-resolution` — R✅ I✅
  - HDMI Scan Lines — switch — `home-video-scanlines` — R✅ I✅
  - Analog — select — `home-video-analog` — R✅ I✅
  - Digital — select — `home-video-digital` — R✅ I✅
- **Quick Config → User Interface**
  - Overlay — select — `home-user-interface-overlay` — R✅ I✅
  - WASD/Cursors — select — `home-user-interface-wasd-cursors` — R✅ I✅
  - Color Scheme — select — `home-user-interface-color-scheme` — R✅ I✅
- **LED — Case Light / Keyboard Light** _(flag `lighting_studio_enabled`)_
  - Opening Lighting keeps Case Light and Keyboard Light together before Drives in the keypad order, including while the card expands. OK enters either light's controls; Back returns to its group, and Down/Up moves to the other light. `keypadOnlyNavigation.spec.ts` covers both directions and independently walks every enabled control at 320 × 426 CSS px. The shared reading-order regression also covers animation-time overlap with later cards.
  - Mode / Music Detect / Pattern / Color / Tint / SID select — select/checkbox — `home-led-*`, `home-keyboard-lighting-*` — R✅ I✅ when the live config item exists; unsupported live-spec items render disabled as "Not available".
  - Color slider, Intensity slider — slider ×2 each — R✅ I✅ when the live config item exists; unsupported live-spec items render disabled as "Not available".
- **Drives** (`data-section-label="Drives"`) — per drive A / B / Soft-IEC:
  - Reset — button — `home-drives-reset` — R✅ I✅
  - Summary line — button — `home-drive-link-*` — R✅ I✅ — one line per drive (`A · #8 · 1541 · No disk`, 44 CSS px high) that opens the Disks page; the accessible name spells the line out ("Drive A, #8, 1541, No disk"), short enough for the guidance bar
  - Power toggle — switch — `home-drive-toggle-*` — R✅ I✅
  - Details — button — `home-drive-details-toggle-*` — R✅ I✅ — `aria-expanded`; closed on every visit, opens the four rows below in place without leaving Home
  - Mount / path — button — `home-drive-mounted-*` — R✅ I✅ (inside details)
  - Bus ID — select — `home-drive-bus-*` — R✅ I✅ (inside details)
  - Drive Type — select — `home-drive-type-*` — R✅ I✅ (inside details)
  - Status (OK) — button — `home-drive-status-*` — R✅ I✅ (status dialog; inside details)
- **Printer** (`data-section-label="Printers"`)
  - Reset — button — `home-printer-reset` — R✅ I✅
  - Power toggle — switch — `home-printer-toggle` — R✅ I✅
  - Bus — select — `home-printer-bus` — R✅ I✅
- **SID / Audio mixer** (`data-section-label="SID"`) — per socket/UltiSID:
  - Reset — button — `home-sid-reset` — R✅ I✅
  - Master volume — slider — `home-sid-volume-master` — R✅ I✅ when the live `Vol Master` item exists.
    Left/Right (and PageUp/PageDown, ×10) move one mixer option per press; dragging keeps its fine step.
  - Read failed — button — `home-sid-read-retry` (row `home-sid-read-error`) — R✅ I✅ — shown instead of the controls
    while an Audio category read has failed; a skeleton (`home-sid-loading`) stands in while it is pending.
  - Enable toggle — switch — `home-sid-toggle-*` — R✅ I✅
  - Type / Address / Shaping ×N — select — `home-sid-type-*`, `home-sid-address-*`, `home-sid-shaping-*` — R✅ I✅ — a value with no listed options is plain text, not a select.
  - Volume, Pan — slider ×2 — `home-sid-volume-*`, `home-sid-pan-*` — R✅ I✅ — one mixer option per Left/Right press, like Master volume.
- **Streams** (`home-stream-status`) — Connection for streams and Live View — select —
  `home-stream-link` — R✅ I✅ ; _(hidden while Ethernet is chosen)_ Pictures over Wi-Fi — select —
  `home-stream-wifi-frame-interval` ; Send the C64's colors over Wi-Fi — switch — `home-stream-wifi-palette` ; Sound over
  Wi-Fi — select — `home-stream-wifi-channel-mode` ; Sound quality over Wi-Fi — select — `home-stream-wifi-sample-rate`
  — all R✅ I✅ — the same
  setting as in Settings, Play and disk. Then per VIC / Audio / Debug:
  - Edit target — button — `home-stream-edit-toggle-*` — R✅ I✅
  - Start — button — `home-stream-start-*` — R✅ I✅
  - Stop — button — `home-stream-stop-*` — R✅ I✅
  - (edit mode) endpoint — text — `home-stream-endpoint-*` — R✅ I✅
  - _Live View precedence:_ while Live View is receiving a feed (VIC↔video, Audio↔audio) that row goes **read-only** — edit/start/stop are hidden/disabled, replaced by a `home-stream-liveview-badge-*` chip + `home-stream-liveview-note-*` explanation (display-only); controls return when Live View stops.
- **Live View** (`live-view-card`) _(Content Explorer A/V Mirror; mounted only when the device advertises streaming and `audio_mirror_enabled` or `video_mirror_enabled` is on)_
  - Stop — button — `live-view-stop` — R✅ I✅ `[visible while a feed is live or has failed]` — the card header's own action, so it is reachable while the card is collapsed. Labelled "Stop", not "Reset", because it sits under Home's machine Reset and leaves the C64 alone; the accessible name is "Stop Live View" — it stops both feeds, releasing the multicast receiver and the audio track
  - Audio — Listen / Listening toggle — button — `av-audio-toggle` — R✅ I✅ _(flag `audio_mirror_enabled`; controls the shared app-wide session; the live dot is display-only)_
  - Video — Watch / Watching toggle — button — `av-video-toggle` — R✅ I✅ _(flag `video_mirror_enabled`; the check-preview canvas and fps badge are display-only)_
  - Take over — button — `av-mirror-take-over` — R✅ I✅ `[only while the stream goes to another receiver on every link that the setting allows]` — the
    device sends each stream to one receiver per link, so the app asks before it takes the stream. `av-mirror-link` beside
    the toggles names the link in use (Ethernet or Wi-Fi) and is display-only
  - Screenshot — button — `live-view-screenshot` — R✅ I✅ _(flag `video_mirror_enabled`; works without a stream too)_ — opens the screenshot dialog
  - Adopt this sender — button — `av-mirror-adopt-sender` `[only while packets arrive from a
sender the session is filtering out]` — the mirror pins one sender, so a second Ultimate in
    the same multicast group is dropped rather than blended; this retargets the session at it.
    Its label names the sender, so the user is not asked to adopt an anonymous address
  - Picture — button — `live-view-full-screen-open` — R✅ I✅ _(shown only while a video stream is active; opens the full-screen view `live-view-full-screen` with **Close full screen** (`live-view-full-screen-close`), Screenshot, zoom and follow)_
  - Stats — expand/collapse toggle — `stream-stats-toggle` — R✅ I✅ _(reveals the telemetry grid + the controls below; diagnostic)_
    - Frame-rate mode — segmented buttons ×4 — `stream-stats-mode-auto` / `-100` / `-50` / `-25` — R✅ I✅ _(user max presented rate; the governor may still demote below it)_
    - History window — segmented buttons — `stream-stats-window-{label}` (e.g. `1m`/`5m`/`15m`/Session) — R✅ I✅ _(selects the downsampled history span; display grid otherwise)_
    - Export diagnostics — button — `stream-stats-export` — R✅ I✅
  - **A/V measurement** (`av-sync-panel`) _(power-user diagnostic; two independently collapsible sections, both collapsed by default)_
    - A/V Sync section — expand/collapse — `av-sync-toggle` — R✅ I✅ ; inside: Run test — button — `av-sync-run` — R✅ I✅ ; Reset all A/V measurements — icon button — `av-sync-reset` — R✅ I✅ ; Stop — button — `av-sync-stop` — R✅ I✅ `[visible when a test program is running on the device]`
    - Tap latency section — expand/collapse — `av-sync-lat-toggle` — R✅ I✅ ; inside: Load — button — `av-sync-key-load` — R✅ I✅ ; Send SPACE — button — `av-sync-press` — R✅ I✅ ; Stop — button — `av-sync-stop` (shared with the A/V Sync section) `[visible when a test program is running]`
    - Tone & colour ladder section — expand/collapse — `av-tone-ladder-toggle` — R✅ I✅ ; inside: Run test — button — `av-tone-ladder-run` — R✅ I✅ `[disabled while listening]` ; Reset — button — `av-tone-ladder-reset` — R✅ I✅ `[disabled: no result yet, or a run in progress]` — plays a known C3→C4→C3 scale on the C64, stepping the screen background through all 16 VIC colours in unison with the notes, and grades the sound and picture that reach this device (pitch Δ in cents, note-length Δ, silence floor in dBFS against the EBU R128 gate, A/V offset graded per ITU-R BT.1359-1, per-note table with colour swatches)
- **Config actions** (`data-section-label="Config"`)
  - Save (flash) — button — focus id `home-config-save-flash` — R✅ I✅
  - Load (flash) — button — focus id `home-config-load-flash` — R✅ I✅ — opens the machine action confirmation (`machine-action-confirmation`, Cancel focused first, then Load); the flash configuration replaces the current one only after Load
  - Reset to default — button (danger) — focus id `home-config-reset` — R✅ I✅ — opens the same confirmation (Cancel, then Reset); every setting returns to its firmware default only after Reset
  - Save to app — button — `home-config-save-app` — R✅ I✅
  - Load from app — button — `home-config-load-app` — R✅ I✅ `[disabled: no app configs]`
  - Revert Changes — button — `home-config-revert-changes` — R✅ I✅
  - Manage app configs — button — `home-config-manage-app` — R✅ I✅ `[disabled: no app configs]`
  - _(flag/telnet)_ Save/Load file, Clear flash — button — R✅ I✅

### 4.2 Play (`/play`)

- **SID Player only, first on the page** — search (`home-search-field`) and, while the playlist is empty, the
  **Start listening** area (`start-listening`): buttons `start-listening-collection` (Get the free C64 music
  collection; only while HVSC is missing and the network is up), `start-listening-station` (Play a station;
  once HVSC is installed), `start-listening-add-files` (Add your own SID files), `start-listening-archive`
  (Browse the online archive; only with a network), then the listening tiles
  (`play-listening-shortcuts`: `home-tile-action.sid-radio`, `home-tile-action.resume-session`,
  `home-tile-action.recently-played`). Offline, `start-listening-offline-note` explains that the collection needs
  an internet connection. Not yet verified on hardware.
- Transport: Previous / Play / Pause / Next — button — `playlist-prev|play|pause|next` — R✅ I✅ `[disabled: no playlist loaded, playlist loading (Previous, Pause, Next), or no previous/next item in the current repeat/shuffle traversal; while a launch is in flight Play shows Stop and stays enabled; after Stop is pressed the button is labelled "Stopping…" with a spinner and `aria-disabled` (still focusable), and a "Stopping…" line (`playback-stop-status`) shows under the transport, until the device answers the reset or reboot; if a stopped launch is still unwinding after that, it shows Play with `aria-disabled` until the launch returns]`
- Now playing: where the queue comes from — `now-playing-source` — the first row of the card, present
  in both states and the same height in both (`data-station-active`); a running station renders
  `sid-radio-chip` inside it, otherwise `now-playing-source-idle` names the playlist. While a
  collection start waits for the HVSC tune notes to download, a non-interactive status line
  `sid-radio-preparing` ("Fetching tune notes…") takes the place of the station name or the playlist
  name; Stop stays available when a station is running
- Now playing: title — `playback-current-title` (title only, across the full width of the card; a long
  title truncates, so the line is the same height for every tune)
- Now playing, two slots: author · released — `playback-current-credits`; SID model · clock · tune position · length — `playback-current-facts`.
  Each slot is two line heights at every text size and at least 44 px, whatever the tune says, so the
  transport below never moves; longer text is clipped and is shown in full under **About this tune**
- Mute — button — `volume-mute` — R✅ I✅ `[disabled]` (icon-only; the accessible name carries the
  state, and on the on-device route it attenuates the samples rather than the device's volume). On the
  C64 route it sets `Vol Master` to OFF and the readout shows OFF; when the sound moves to this device
  the C64 is restored and this device's output is muted instead
- Volume — slider — `volume-slider` — R✅ I✅ `[disabled]` — shares one row with Mute and the dB readout (`volume-row`);
  the former `volume-caption` label is gone, the readout is fixed-width so the row cannot reflow
- Shuffle — icon toggle button — `playback-shuffle` — R✅ I✅ — during radio, opens a confirmation to stop the station and keep its queued tunes as a shuffled playlist; confirming replaces the saved pre-radio playlist. Cancel leaves radio running.
- Repeat — icon mode button — ring ID `play-transport-repeat`, group `play-transport`, order 170 — `playback-repeat` — cycles **off → playlist → tune → off**, including during a station. Its accessible name includes the mode. Manual skips remain available.
  Shuffle and Repeat follow the volume readout on one horizontal row, sharing grid columns with × and heart.
  All four use matching outline buttons, 20px icons and targets of at least 44px. Turn Shuffle off/on for a fresh upcoming order without restarting the tune.
- Duration — slider — `duration-slider` — R✅ I✅
- Duration override — text — `duration-input` (`mm:ss`) — R✅ I✅ ; Change — button — R✅ I✅
- Add (aria-label "Add items to playlist") — button — `add-items-to-playlist` — R✅ I✅ (opens picker)
- Include subfolders — checkbox — `playback-recurse` — R✅ I✅ — in the **Add items** sheet
  (`add-items-folder-options`), not on the Play page: it decides what selecting a folder means, so it
  is shown while folders are being chosen and at no other time. Rendered only once a source is open
  and only where folder selection is allowed.
- Filter (compact profile) — button — `list-filter-toggle` — code-verified — the playlist filter folds into this
  one row. Folded it reads "Filter files", or "Filter: " and what the filter keeps (the quoted text, then the
  type groups still shown, e.g. `Filter: “demo” · Progs, Disks`), so an active filter is never out of sight.
  OK or a tap unfolds it; unfolded it is a chevron to the right of the field, first in DOM order, so Down goes
  from it to the field and then the type filters. The filter folds by itself when focus moves past it into the
  list (Select all or a row) and when the list is scrolled by touch or wheel; never while the field has focus.
  Folding holds the rows still on screen. On other profiles the field and type filters are always shown.
- Filter files — text — `list-filter-input` — R✅ I✅ `[compact: only while the filter is unfolded]`
- Type filters: Songs (SID, MOD) / Progs (PRG, CRT) / Disks (every disk image) — checkbox —
  `playlist-type-songs|progs|disks` (`playlist-type-*`) — R✅ I✅ — one line at 320 px at the default text size;
  a press shows or hides every file type of its group `[compact: only while the filter is unfolded]`
- Select all — button — `playlist-list-toggle-select-all` — R✅ I✅
- Item actions (⋮) — button — `playlist-item-actions-<title>` — R✅ I✅ — on the compact profile it opens
  the **Item actions sheet** (`action-list-item-sheet`), a bottom sheet titled with the item's name; on other
  profiles it opens the same entries as a menu beside the row. The sheet holds, in order: Play — button —
  `action-list-item-sheet-primary` (plays the item and closes the sheet); then the queue actions and Share (below); then the
  other actions (Review playback config,
  Attach or Change local / C64U .cfg, and Remove config association `[only with a config attached]`); then the
  **Details** and **Config** blocks (`action-list-item-sheet-details`: Type, Duration, Path, Status, Size, Date, then
  Attached, Status, Origin, Candidates, Overrides, and Location when a config is attached). Each detail row
  (`action-list-item-sheet-detail-row`) is one keypad stop, so a block taller than the sheet is read row by row.
  The sheet opens on the play button, or on its first action when play is unavailable. Back closes the sheet and returns focus and the selection to ⋮. In the menu
  the actions come first and the detail rows follow as menu items the arrow keys stop on; OK on one does nothing and
  leaves the menu open.
  - Play next — action — code-verified — moves the row directly after the playing tune, or to the top when nothing plays.
    `[disabled: Shuffle on, playlist loading, the row is the playing tune, the row is already directly after it,
or nothing plays and the row is already first]`
  - Move to top — action — code-verified — moves the row to the first place; the playing row stays current wherever it ends up.
    `[disabled: Shuffle on, playlist loading, a text or type filter is active, or the row is first]`
  - Move up — action — code-verified — moves the row one place up.
    `[disabled: Shuffle on, playlist loading, a text or type filter is active, or the row is first]`
  - Move down — action — code-verified — moves the row one place down.
    `[disabled: Shuffle on, playlist loading, a text or type filter is active, or the row is last]`
  - Move to bottom — action — code-verified — moves the row to the last place.
    `[disabled: Shuffle on, playlist loading, a text or type filter is active, or the row is last]`
  - Remove from playlist — action (destructive) — code-verified — removes the row and raises a notification
    "Removed 1 item" with an **Undo** button that puts the row back at its position. The notification closes itself after the Notifications duration, or earlier when the playlist is replaced. Undo restores rows only and
    never resumes playback that the removal stopped. Removing the playing row stops it. The same notification
    and Undo follow **Remove selected items** and **Clear playlist**. Keypad: notifications are outside the focus
    ring, so Undo is reached through the Quick menu entry "Notification: Undo" (`keypad-quick-menu-toast-action`).
    `[disabled: playlist loading; available while Shuffle is on and while a filter is active]`
  - Share — action — code-verified — directly after Move to bottom, for a tune whose HVSC path is known (found, recent or
    played from the archive); not rendered for a file from the phone, the Ultimate or CommoServe, so no private path
    can leave the app. OK opens the system share sheet on a phone (a browser uses `navigator.share`, else copies
    the text and DeepSID link and toasts **Link copied**). The text is the tune's name and, for a multi-tune file,
    `Tune N of M`; the row has no composer or year to add. Not disabled while the playlist loads,
    while Shuffle is on or while a filter is active: it reads the row and changes nothing. The separator after the
    action block is kept, and is also present when Share is the only action.
  - Above the queue actions, one text line (`action-list-item-sheet-note` in the sheet, `action-list-item-menu-note` in the
    menu; not a keypad stop) gives the reason: "Turn off Shuffle to change the order" while Shuffle is on, otherwise
    "Clear the filter to change the order" while a filter is active. After a move the ring stays on the moved
    row's ⋮ and the row is scrolled into view.
- Clear playlist — button (danger) — no testid — `[shown only while the playlist has items]` — opens the
  **Clear playlist confirmation** (`clear-playlist-dialog`) instead of clearing at once. The dialog names
  how many items go and is an overlay scope, so it adds nothing to the page count in §3. Code-verified,
  not yet enumerated on hardware:
  - Cancel — button — `clear-playlist-cancel` — takes focus when the dialog opens, so OK pressed twice
    keeps the playlist
  - Clear — button (danger) — `clear-playlist-confirm` — removes every playlist item
- HVSC: Download / Ingest / Reindex / Reset — button — R✅ I✅ _(flag `hvsc_enabled`)_
  - Reset HVSC confirmation — alert dialog — `hvsc-reset-dialog` — Cancel (`hvsc-reset-cancel`, takes focus
    when the dialog opens) and Reset (`hvsc-reset-confirm`); Reset removes the installed library
- HVSC: Download / Check for updates — button — `hvsc-download` — R✅ I✅
- HVSC: Install / Reinstall — button — `hvsc-ingest` — R✅ I✅ `[visible once something is downloaded or installed, or after a failure]`
- HVSC: Reindex — button — `hvsc-reindex` — R✅ I✅ `[same visibility]`
- HVSC: Reset — button — `hvsc-reset` — R✅ I✅ `[same visibility]` — opens the confirmation above
- HVSC: Stop — button — `hvsc-stop` — R✅ I✅ `[visible only while an install, ingest or reindex is running]` — cancels the operation in progress
- **HVSC preparation sheet** — the progress surface those long operations open. Its footer holds one set of actions per outcome, so at most two are on screen at a time: Browse HVSC (`hvsc-preparation-browse`, on success), Cancel and Retry (`hvsc-preparation-cancel`, `hvsc-preparation-retry`, on failure), and Cancel alone while it is still running. In SID Player a closed-collection download first asks: Download
  (`hvsc-consent-download`) and Not now (`hvsc-consent-not-now`) with the size, the free space needed and "Wi-Fi recommended"
  (`hvsc-consent-size`); nothing downloads before Download is pressed. The phase, throughput and error lines (`hvsc-preparation-{phase,throughput,error}`) are display-only
- Game Mode — button — `play-open-game-mode` — R✅ I✅ _(flag `remote_input_enabled`; visible only while `isPlaying` and not on a device that cannot stream, such as a U2)_ — starts the remembered picture/sound and opens the **Remote Input sheet** in Game Mode (§5). **Leads** Remote Input for a `prg`/`crt`/`disk` item (overwhelmingly likely to be a game) and **follows** it for a `sid`/`mod` item.
- Remote Input — button (label **Input**, accessible name "Remote Input") — `play-open-controller` — R✅ I✅ _(flag `remote_input_enabled`; visible only while `isPlaying`)_ — opens the **Remote Input sheet** (§5). Both controller actions sit in the sheet-actions row **after** SID Radio and Liked tunes: all of them open a sheet, and the two station actions are about what plays next while these leave the music behind.
- About this tune — expand/collapse — `tune-details-toggle` — R✅ I✅ — below the progress bar and the playback order buttons, present whenever a tune is current, so changing tunes never adds or removes its row. Reveals `tune-details-body` (shuts when the item or subsong changes, not when the tune's text is refined, e.g. a late song length): the full credits (`tune-details-credits`) and facts (`tune-details-facts`) lines, then the STIL entry; `tune-details-empty` when nothing is known yet. Opening it moves nothing above it
  - Share — button — `tune-share` — R✅ I✅ _(rendered only when the current tune's HVSC path is known: a tune found, recent or played from the archive; nothing is rendered for a file from the phone or the Ultimate, so no private path can leave the app)_ — on the toggle's own line, right-aligned, label **Share**, accessible name `Share {title}`, a 44 px target; visible while About this tune is shut and adds no height. From the toggle, Right selects it and Left returns. OK opens the system share sheet on a phone (`Share.share`, dialog title "Share tune"); in a browser it uses `navigator.share`, or copies the tune's text and DeepSID link to the clipboard and toasts **Link copied**. A dismissed sheet is logged at INFO; any other failure is logged at ERROR and toasts **Could not share this tune**. Nothing contacts DeepSID: the link is only text
- Progress bar (seek) — button — `playback-progress-seek` — R✅ I✅ — minimum 44px target height; tap or drag to jump within the tune; **also operable without a pointer**: it owns `ArrowLeft`/`ArrowRight` while focused (Up and Down still move the ring), which step ∓5 s per press and 15 s per key repeat; the guidance bar names OK as Seek. The new position is applied once, after the keys stop. Rendered for audio this device renders (see _Listen on_ below), and on the C64 route once the app has found the Ultimate's SID player on screen for a tune with its own play routine on a machine that takes key input (a jump there restarts the tune when it goes back, then fast forwards). Otherwise the bar is a plain indicator (`playback-progress`) and not focusable.
- Previous / Next **held** — scrub — same `playlist-prev|next` buttons — R✅ I✅ — a hold scrubs the current tune instead of changing track; a tap still skips. Playing on this device it steps five seconds at a time. Playing on the C64 (under the same conditions as the progress bar), holding Next fast forwards with the C64's CPU speed raised one step a second, and holding Previous moves the target back 10, 20, 40, then 80 seconds a second and jumps there on release. Pointer only: a keypad OK press on either button is a tap.

**Listen on** — group `playback-engine-toggle` _(flag `c64u_local_engine_enabled`; SID items only)_ — an equal-width grid, three columns normally and two while **Both** is hidden, so the row holds one line on the compact profile; no origin icons, because a third of that row cannot fit icon plus label.

Listed below in the order they are rendered and walked by the focus ring.

- Local — button — `playback-engine-local` — R✅ I✅
- Remote — button — `playback-engine-c64` — R✅ I✅ — labelled `Remote`, **not** the connected device's name; the header already says which machine is attached, and the wording matches Remote Input
- Both — button — `playback-listen-both` — R✅ I✅ — **hidden**, not disabled, when the C64's audio cannot reach this device (flags `live_view_enabled` + `audio_mirror_enabled`, and not latched-failed)

**SID Radio** _(flag `c64u_sid_radio_enabled`)_

- Start a station from the current tune — button (label **Similar**, accessible name "More like this") — `sid-radio-start` — R✅ I✅ _(shown for a playing SID; disabled when the tune is not in the HVSC library)_
- Open the station launcher — button (label **Radio**, accessible name "SID Radio") — `sid-radio-launcher` — R✅ I✅ ; sheet `sid-radio-launcher-sheet`
  - Needs HVSC — focusable note (`tabindex=0`) — `sid-radio-needs-hvsc` — first ring stop in the
    sheet `[shown only while no HVSC music is installed]` — code-verified, not yet enumerated on hardware
  - Install HVSC — button — `sid-radio-install-hvsc` — closes the launcher and opens the HVSC
    preparation sheet `[shown only while no HVSC music is installed and HVSC is enabled]` — code-verified,
    not yet enumerated on hardware
  - Song moods — button — `sid-radio-song-mood-<bit|all>`, under a bordered "Similar to <tune>" heading with a hint (`sid-radio-song-hint`; a keypad stop when it says the tune is not in HVSC) `[disabled: no HVSC installed, the tune is not an HVSC tune, or the mood has no members]`
  - Style stations — button — `sid-radio-style-<bit>` (0–8) — R✅ I✅ `[disabled: no HVSC installed, or the export left this style with no tracks — see size `sid-radio-style-<bit>-size`]`
  - Based on my likes — checkbox — `sid-radio-likes-toggle` — R✅ I✅ `[disabled: no HVSC installed]`
  - Collections — button — `sid-radio-collection-<id>` (`winners`, `screen`, `games`, `pioneers`, `synthpop`,
    `classical`, `remixes`, and `christmas` from December 1 to January 6), in the
    `sid-radio-collections` group after the style stations `[disabled: no HVSC installed, or none of the
collection's tunes is installed — see size `sid-radio-collection-<id>-size`]`. Inside the launcher sheet,
    so the page count in §3 is unchanged. Code-verified, not yet enumerated on hardware
  - My taste — button — `sid-radio-taste` — R✅ I✅ `[disabled: no HVSC installed, or not enough rankings yet — see hint `sid-radio-taste-hint`]`
  - Surprise me — button — `sid-radio-surprise` — R✅ I✅ `[disabled: no HVSC installed]`
- Stop the station — button — `sid-radio-stop` — R✅ I✅ — labelled "Stop", on the source row at the
  top of the Now Playing card, beside the station it ends. Starting a station sets the playlist aside;
  stopping it lets the playing tune finish, then puts the playlist back. If the queue was edited during
  the station, Stop first opens the alert dialog titled **Keep the radio tunes or your
  playlist?** (`station-queue-edited-dialog`), an overlay scope that adds nothing to the page count in §3.
  Code-verified, not yet enumerated on hardware:
  - Keep station tunes — button — `station-queue-keep` — ends the station and keeps its queue as the playlist
  - Return to my playlist — button — `station-queue-return` — ends the station and puts the saved playlist back
  - Close — button — the dialog's header close control — leaves the station running
- Song that needs the C64 ROMs, chosen by tapping it with no C64 to play it on — alert dialog titled **Needs the C64
  ROMs** (`rom-dependency-dialog`), an overlay scope that adds nothing to the page count in §3. Code-verified, not
  yet enumerated on hardware. With **Settings → Play and disk → Skip songs that need the C64 ROMs** off it does not
  appear and the song plays:
  - Cancel — button — `rom-dependency-cancel` — does not play the song
  - Play anyway — button — `rom-dependency-play-anyway` — plays it on this device this once
- BASIC tune chosen by tapping it with no BASIC ROM stored and no C64 to play it on — the same overlay
  (`rom-dependency-dialog`) titled **Needs the C64’s BASIC ROM**, whatever the skip setting. The local engine cannot
  open such a tune, so Play anyway is not offered:
  - OK — button — `rom-dependency-dismiss` — dismisses the notice; nothing is played and what was playing carries on
- Station chip — button — `sid-radio-chip-toggle` — R✅ I✅ _(opens `sid-radio-why`, which explains the pick; it is laid over the card directly under the chip and named by the toggle's `aria-controls`, so opening it moves nothing; Escape, moving focus out of the chip, a press outside it, or a tap on the explanation itself closes it; `aria-controls` is set only while it is open)_
- Liked tunes — button (label **Liked**, accessible name "Liked tunes") — `sid-radio-liked-tunes-open` — R✅ I✅ — the sheet lists one row per liked
  tune: Play — button — `liked-tune-play` `[disabled when the tune is not in the installed HVSC]` —
  and Un-like — button — `liked-tune-unlike`
- Rank the current tune: × / ♥ — button — `now-playing-notforme` / `now-playing-like` — R✅ I✅
  _(group `now-playing-ranking`; flag `c64u_sid_ranking_enabled`)_ — beside the facts slot, above the
  transport, in that order, so the outermost control is the harmless one; both are 44 px outline buttons, the
  same size and chrome as the transport
- Find a tune — button (label **Find**, accessible name "Find a tune") — `hvsc-search-open` — R✅ I✅ ; sheet `hvsc-search-sheet`
  - Search box — text — `hvsc-search-input` — R✅ I✅
  - Play all results — button — `hvsc-search-play-all` — R✅ I✅ — replaces the count line
    (`hvsc-search-count`, plain text) when two or more tunes were found; a full-width 44 px
    button that scrolls with the results. Label **Play all N**, or **Play these 100 of N** when
    the list is capped. Down from the search box reaches it; OK inserts every listed tune after
    the current one, in ranked order, starts the first and closes the sheet. While a station is
    running the tunes play next and the station carries on afterward
  - Play a result — button — `hvsc-search-play` (per row `hvsc-search-row`) — R✅ I✅ — while a
    station is running this is an interruption: the station keeps its place and carries on
  - Start a station from a result — button — `hvsc-search-start-station` — R✅ I✅ _(per row; hidden
    where the similarity corpus does not know the tune, so it cannot be offered and then fail)_
  - Recently played — rows `recently-played-row` — R✅ I✅ _(shown on an empty query)_ ; a recent
    entry from outside the HVSC is `recently-played-other-row`, which replays it directly rather
    than seeding a search
- More like this — button — `sid-radio-start` — see above; available while a station is already
  running, which is when it is most wanted

**The tune's own line** _(what the file and the archive say about what is playing)_

- Composer — button — `playback-current-composer` — R✅ I✅ — the author segment of the credits
  line; opens **Find a tune** pre-filled with that name
- Which tune — button — `playback-current-tunes` — R✅ I✅ — the tune-position segment, printed `1/19`; opens the
  **Tunes in this file** sheet (`tune-list-sheet`), one row per tune (`tune-list-row`) carrying its
  number, its STIL name where there is one and its length where the archive knows it. Shown only
  for a file holding more than one tune. This is the **only** control for choosing a tune: a plain
  list in the playback settings offered the same choice from below the fold without the names or
  the lengths, and two buttons both reading the same tune position made neither addressable by name. The
  pieces inside a SID file are called **tunes** throughout, on screen and in the manual; "subsong"
  is the file format's word and is not used in the interface.
- Tune notes — button — `tune-notes` — R✅ I✅ — the whole note is the target, not only the
  `tune-notes-toggle` label; present only when the note is longer than the two lines shown
- Play all N tunes — button — `play-all-tunes` — R✅ I✅ _(shown for a file with more than one tune;
  withdrawn once they are all queued)_

**Sleep timer** _(with the playback settings: a decision about the session, not about a file)_

- Off / This tune / 15m / 30m / 45m / 60m — buttons — `sleep-timer-off`, `sleep-timer-after-tune`,
  `sleep-timer-m15`, `sleep-timer-m30`, `sleep-timer-m45`, `sleep-timer-m60` — R✅ I✅ — an armed timer is
  stated in `sleep-timer-state` (hidden while Off, which is already the selected button); **This tune** `[disabled: nothing is playing]`
- Sleep timer badge — button — `app-bar-sleep-timer` — R✅ (touch) I✅ — beside the Play title while a timer is armed:
  a ring and the minutes left, rounded up (`app-bar-sleep-timer-label`), or **Tune** for "This tune". Activating it
  opens the card holding the sleep timer, scrolls the timer into view and focuses the chosen option. It sits in the
  app bar, which the keypad ring does not visit; keypad users reach the same choices in the card directly.

**Spectrum card** _(Android only: it exists only where the native plugin can analyse the phone's sound)_

- Spectrum — section toggle — `play-section-toggle-spectrum` (`play-section-spectrum`) — R✅ I✅ — a
  collapsible card below the playback controls; opening it scrolls its body into view; its state is remembered, and it is open on a first
  visit when the tune is playing on the phone. While it is closed, off screen or the document is hidden,
  the native analyser is switched off. Its display has stable L/R output-channel meters:
  solid average level, translucent instantaneous peak, and a held peak marker on one dBFS scale,
  growing from left to right toward 0 dBFS, with a red block when that channel clips. Matching stereo
  levels do not collapse the rows. Older bridges show one aggregate Mix meter. The body holds only
  display elements (`spectrum-canvas`, `spectrum-channel-readout`, `spectrum-rms`, `spectrum-peak`,
  `spectrum-clip`, `spectrum-message`; the readout elements are screen-reader only), so the body adds no control.
- Bars / Wave — two buttons in a group labeled "Spectrum view" (`spectrum-view-group`) — `spectrum-view-bars`,
  `spectrum-view-wave` — R✅ I✅ — in the card's header, between the title and the chevron, and only while the
  card is open, so the closed card stays one row with no extra control. Each is 44 px tall and carries
  `aria-pressed`; the pressed one is filled with the accent color. Left and Right move between the two, OK selects,
  and the canvas switches at once: Bars draws the frequency spectrum under the meters, Wave draws the waveform of
  the last 21 ms in the same space, with the meters unchanged. The choice is remembered on this phone.

**Sound card** _(Android only, like the Spectrum card; mounted by `PlaybackSoundCard` beside it)_

- Sound — section toggle — `play-section-toggle-sound` (`play-section-sound`) — R✅ I✅ — collapsible, state
  remembered. Closed, it is one row: an accent dot, the title, the active sound (`sound-active-name`, "Custom"
  after a manual change, "Off" while processing is off), the On/Off switch and the chevron. The card shows
  `sound-unavailable` and every control below is disabled while only your C64 makes the sound: a tune plays on
  the C64 without Live View bringing its sound here, or nothing plays and Listen on is the C64.
- On/Off — switch — `sound-switch` — R✅ I✅ — in the header row; compares with the original sound; all
  settings are kept
- Ambiance (card open) — Previous / Next sound — buttons — `sound-prev`, `sound-next` — R✅ I✅ ; Back to
  previous sound — button, labeled "Previous" — `sound-back` — R✅ I✅ `[disabled: no earlier sound]`
- Ambiance — chips ×8 plus saved sounds — `sound-chip-<id>` (`original`, `late-night`, `headphones`,
  `phone-speaker`, `warm`, `bright-arcade`, `hall`, `studio`, `user-<n>`) — R✅ I✅ — exist only while the card is open
- Tone curve — slider — `sound-tone-plot` — R✅ I✅ — one ring stop: Left/Right choose one of the ten bands, OK
  starts and ends gain editing (`data-key-nav-vertical`), Up/Down then change the gain by 1 dB (3 dB on key
  repeat), Page Up/Down by 3 dB. A short key hint (`sound-tone-hint`) shows under the plot only while the plot has
  focus and the last input was a navigation key. A touch picks the nearest band and changes nothing; only a drag
  (more than 4 px) changes that band's gain, to the height under the pointer, so a stray tap cannot move it. A double
  tap resets that band to 0 dB. Readout `sound-tone-readout` shows the band and the gain that was set, from -12 to
  +12 dB, which is also what the nudge buttons limit; the handle and the curve sit where the filters actually reach,
  which can be a little inside a set value of +12 or -12 dB. Reset — icon button — `sound-tone-reset`
  — R✅ I✅ `[disabled: flat]` — puts the whole curve back to flat. Under the plot, four 44 px touch buttons
  pick the band and nudge its gain by 1 dB: Previous band `sound-tone-band-prev`, Next band
  `sound-tone-band-next` (disabled at the first and last band), Lower gain `sound-tone-gain-down` and Raise gain
  `sound-tone-gain-up` (disabled at -12 and +12 dB). They carry `data-key-nav-skip` and `tabindex="-1"`, so the
  keypad ring does not stop on them; the plot is the keypad path.
- Tone presets — chips ×7 — `sound-tone-preset-flat|bass-boost|treble-boost|vocal-presence|loudness|warm|bright` — R✅ I✅
- Normalize volume — switch — `sound-levelling` — R✅ I✅
- Stereo width — notched slider, thumb `sound-stereo-thumb` — R✅ I✅ — Left/Right jump between the notches
  Off, Subtle and Wide (0 / 35 / 70), a held key moves by 5; the notch labels `sound-stereo-notch-off|subtle|wide`
  are buttons for touch and are skipped by the focus ring.
- Reverb — notched slider, thumb `sound-reverb-thumb` — R✅ I✅ — the same, with the notches Off, Room and Hall
  (0 / 25 / 55) and the labels `sound-reverb-notch-off|room|hall`.
- My sounds — Save current sound `sound-save-preset` `[disabled: five saved]`, name field `sound-preset-name`,
  Save `sound-preset-name-save`, Cancel `sound-preset-name-cancel`, and per saved sound Rename
  `sound-user-<id>-rename` and Delete `sound-user-<id>-delete` — R✅ I✅

### 4.3 Disks (`/disks`)

Per drive (A / B / Soft-IEC):

- Status toggle — switch — `drive-status-toggle-*` — R✅ I✅ _(on Drive A and B this is the only power control; Soft IEC keeps a separate Turn on/off button because the pill writes its configuration while the button powers the running drive)_
- Mount disk / select directory — button — `drive-mount-toggle-*` — R✅ I✅ _(while a disk is mounted it is Eject; Eject reads the drive again first and ejects nothing, with a toast, when another app has since put a different disk in the drive)_
- Previous disk / Next disk — buttons — R✅ I✅ _(shown only while the mounted disk belongs to a group of two or more; each reads the drive again first and inserts nothing, with a toast, when another app has since put a different disk in the drive)_
- Bus ID — select — `drive-bus-select-*` — R✅ I✅
- Drive Type — select — `drive-type-select-*` — R✅ I✅ _(A/B)_
- Soft-IEC default path — button — `drive-default-path-select-soft-iec` — R✅ I✅
- Reset — button — `drive-reset-*` — R✅ I✅
- Power (Turn on/Off) — button — `drive-power-toggle-soft-iec` — R✅ I✅ _(Soft IEC only)_

Disk library: New disk — button — `new-disk-open` — R✅ I✅ _(flag `new_disk_enabled`; opens the **New disk dialog**, §5)_ ; Add disks — button — R✅ I✅ ; Filter disks — text — `list-filter-input` — R✅ I✅ ; Select all — button — `disk-list-toggle-select-all` — R✅ I✅ `[disabled: empty]`.

Per-disk overflow menu (Set group / Rename / Remove — Remove reads each drive showing the disk again and ejects only a drive that still holds it; on the compact profile the **Item actions sheet** with Mount first, as for a playlist row, §4.2; elsewhere a menu whose detail rows are reachable by the arrow keys and inert on OK) additionally gains, behind `disk_explorer_enabled`: Open (Disk Explorer)… — action — R✅ I✅ `[only for .d64/.d71/.d81/.dnp rows]` — opens the **Disk contents dialog** (§5).

Mount disk sheet: Available disks list — filter text — `list-filter-input` — R✅ I✅ ; Mount disk row action — button — R✅ I✅ ; Add disks — button — `mount-sheet-add-disks` — R✅ I✅ `[visible when library empty]`; Add disks source picker Local / connected Ultimate (named after its product: C64U, U64, U64E, U64E2 or U2) / CommoServe — buttons — `import-option-*` — R✅ I✅.

### 4.4 Config (`/config`)

- Search categories — search/text — R✅ I✅
- 22 category accordions — button — `config-category-<slug>` — R✅ I✅
  (Audio Mixer, Speaker Mixer, SID Sockets, UltiSID, SID Addressing, U64
  Specific, C64 & Cartridge, ARMSID 1/2, SoftIEC, Printer, Network, Ethernet,
  WiFi, Tape, LED Strip, Keyboard Lighting, Drive A/B, Data Streams, Modem, User
  Interface). Each expands to `ConfigItemRow`s whose control is a select / slider
  / checkbox / text per item; Audio Mixer adds Reset + per-SID Solo; Clock adds
  Sync Clock; a row whose value differs from the firmware default adds a **Modified** line
  (`config-item-modified`, "Modified. Default: <value>") with a **Reset to default** button
  (`config-item-reset-default`, name "Reset <item> to default", 44x44 minimum, keypad-reachable in DOM order directly after
  the row's control) that writes the default through the same single-item PUT as an edit — not persisted to flash.
  `[not rendered: the row is read-only, the default is not known from the per-item data the app already holds, the value equals the default, or the item is in Clock Settings or identifies the device or network (Host Name, Unique ID, Network Password, Static IP, Static Netmask, Static Gateway, Static DNS)]`;
  every category adds a Refresh icon button (`config-refresh-<slug>`, name "Refresh") in its header while the category is open.
- Retry — button — `config-retry` `[only when the category list itself failed to load]` — inside
  `config-load-error`, which states the device's own message; re-runs the categories request

### 4.5 Settings (`/settings`)

The page is a set of **collapsible sections** (`settings-section-<id>` with
`settings-section-toggle-<id>`, `data-open`, and a `data-section-label` that makes each one a
focus group). Closed, a section is one line naming what it decides; open, it holds exactly the
controls listed below — nothing was removed, and nothing moved between sections. **Connection**
opens on a first visit; every other section starts closed, and which are open is remembered in
`c64u_settings_open_sections`. For the keypad this adds one ring level: Up/Down walks the
section headers, **OK descends** into a section, **Back** leaves it — the same rule the rest of
the app follows.

Sections, in page order: `appearance`, `app-mode` (Full App, Demo Mode or SID Player: buttons
`device-less-choice-full-app`, `device-less-choice-demo-mode`, `device-less-choice-sid-player`; first on the
page in SID Player, where `connection` and `device-safety` are absent), `connection`, `diagnostics`, `play-and-disk`,
`feature-group-stable`, `feature-group-experimental`, `sid-radio`, `hvsc`, `online-archive`,
`device-safety`, `notifications`, `about`. Every block on the page is one of these — there is no
always-expanded card left. The two feature-flag chapters carry an "N/M on" badge, so how many
flags are set is readable without opening them.

Making SID Radio a chapter also unblocked the keypad: its minimum-song-length number input was a
top-level ring stop, and Up/Down on a number input changes its value, so the ring could not get
past it to anything below.

- **App style**: one button per style plus **Match my device** — button —
  `settings-app-style-match-my-device` — which follows the platform's own accent instead
  of pinning a style ; Card descriptions — switch — `settings-show-section-descriptions`
  — off by default, because the description costs about half the height of every closed
  card on a small screen
- **Display**: Theme (Auto/Light/Dark) — segmented buttons — R✅ I✅ ; Text size
  (Default/Large/Larger/Largest) — segmented — `settings-text-size` group with
  `settings-text-size-default|large|larger|largest` — R✅ I✅ ; Display
  profile (Small/Standard/Large/Auto) — segmented — R✅ I✅ ; Orientation
  (Portrait/Landscape/Auto) — segmented — R✅ I✅
- **Full screen** _(native Android only)_ — switch ×2 — Hide status bar
  (`settings-hide-status-bar`) / Hide navigation bar
  (`settings-hide-navigation-bar`) — R✅ I✅ ; default per build variant
  (`variant.runtime.default_hide_*`; `c64u-remote` ships both on)
- **Device safety**: Machine input cooldown (ms) — number —
  `device-safety-machine-input-cooldown` — the coalescing window the app holds between
  `machine:input` writes (0–2000) ; Allow manual retry while paused — switch —
  `settings-allow-circuit-override` — R✅ I✅ ; the whole row is the target, so the
  label activates it as well as the box ; Keep device settings after a restart —
  checkbox — `settings-persist-config-to-flash` — R✅ I✅ _(default off: a device
  setting changed from the app reaches the C64 straight away but is not written to
  its flash, so a power cycle brings back what the C64 had saved. When on, the app
  saves to flash once config writes have settled, so one slider drag costs one
  flash write. Enabling it reveals the warning block
  `settings-persist-config-to-flash-warning`, which is display-only and explains
  the hold-RESTORE-at-power-up recovery)_
- **Connection** (first control): Connect your C64 — button — `settings-connect-c64` — R✅ I✅ —
  the first control inside the section, opens the connection wizard by hand; reads
  "Connect another C64" while a C64 is connected
- **Devices**: Add device — button — `settings-add-device` — R✅ I✅ — opens the
  **Add device** dialog (`settings-add-device-dialog`), which saves nothing and leaves
  the connection alone until the new device answers: the shared saved-device editor
  fields `add-device-*` (name, host in T9 hostname mode, HTTP/FTP/Telnet ports, and
  `add-device-use-suggested-address` when an unreachable hostname is found on the LAN;
  the keypad stops on each field's row (`add-device-*-field`) without focusing its input,
  OK starts editing and OK or Back returns to the row, as on the Settings card),
  Cancel — button — `settings-add-device-cancel`, and Add — button —
  `settings-add-device-confirm`, which probes the host, saves the device and connects
  to it _(dialog code-verified, not yet hardware-verified)_ ; Delete device — button —
  `settings-delete-device` — R✅ I✅ `[disabled: while the dependency summary loads or Save & Connect waits for the device]` — the confirmation
  names the device selected when it opened, by name and address, and deletes that
  device even if the selection changes while it is open (its red confirm button is `settings-delete-device-confirm`, disabled while Save & Connect waits for the device); Save & Connect is disabled while that summary loads ; device row — button — `settings-device-row-*` — R✅ I✅ `[disabled: while Save & Connect waits for the device]` ; host — text —
  `settings-device-host` — R✅ I✅ (T9 hostname) ; HTTP/FTP/Telnet ports — text —
  `settings-device-http|ftp|telnet` — R✅ I✅ ; password — password — R✅ I✅ ;
  device-editor reachability hint — status panel —
  `settings-device-reachability-suggestion` — R✅ I✅
  `[visible after save with an unreachable hostname that resolves on the LAN]` ;
  device-editor use suggested address — button —
  `settings-device-use-suggested-address` — R✅ I✅
  `[visible with the reachability hint; registered in the host field focus group]` ;
  Save & Connect / Refresh connection / Discover devices
  (`settings-discover-devices`) — button — R✅ I✅ (asks every address of the phone's own network, once per
  tap; labeled "Waiting to search" until the running search ends, then "Searching"; available during a light search) ; discovered device Use —
  button — `settings-use-discovered-device-*` — R✅ I✅ `[visible after scan]` ;
  discovered-device password — password/button — `settings-device-password-*` —
  R✅ I✅ `[visible when a discovered device requires a network password]` ;
  Automatic Demo Mode — switch — `demo-mode-enabled` — R✅ I✅ (default on:
  offers the built-in simulated device when real-device discovery fails) ;
  Preview Demo Mode — button — `settings-preview-demo-mode` — R✅ I✅ `[visible
while not already in Demo Mode; switches to the simulated device immediately,
even with a real C64U connected; if the simulated device cannot start, the app
stays offline and says Demo Mode could not start]`
- **Open diagnostics** — button — `diagnostics-open-dialog` — R✅ I✅
- **Feature flags** — switch — `feature-flag-*` (incl.
  `feature-flag-keypad_input_enabled`) — R✅ I✅ (`c64u-remote`: RAM snapshots
  and keypad ship on; background execution, HVSC, and Home Telnet
  config/drive/printer/power actions are visible toggles; developer-only flags
  remain hidden)
- **Network/cache**: HVSC base URL / update interval, archive host/client/agent
  overrides — text/number — `hvsc-base-url`, `hvsc-update-check-interval`,
  `archive-*-override` — R✅ I✅ ; Open archive browser — button —
  `open-online-archive` — R✅ I✅ ; many device-safety number inputs — number — R✅ I✅
- **Disk autostart** — select — R✅ I✅
- **Mute C64 seeking** — select — `settings-c64-seek-mute` — R✅ I✅ (Always / Rewind
  only / Never, default Rewind only; directly below Disk autostart in Play and disk)
- **Play and disk** _(Content Explorer)_: Search inside disk images — switch —
  `settings-search-inside-disks` — R✅ I✅ _(flag `in_image_search_enabled`)_ ;
  Answer cartridge boot menu after reset — switch — `settings-boot-menu-answer`
  — R✅ I✅ _(flag `launch_safety_enabled`, default on, so visible by default)_ —
  when checked reveals Menu key — select — `settings-boot-menu-key` — R✅ I✅ and
  Boot settle (ms) — number — `settings-boot-settle` — R✅ I✅ ; Connection for Live View — select —
  `settings-stream-link` — R✅ I✅ ; _(hidden while Ethernet is chosen)_ Pictures over Wi-Fi — select —
  `settings-stream-wifi-frame-interval` ; Send the C64's colors over Wi-Fi — switch — `settings-stream-wifi-palette` ; Sound over
  Wi-Fi — select — `settings-stream-wifi-channel-mode` ; Sound quality over Wi-Fi — select — `settings-stream-wifi-sample-rate`
  — all R✅ I✅ ; Video stream port
  / Audio stream port — number ×2 — `settings-stream-video-port` /
  `settings-stream-audio-port` — R✅ I✅ ; Audio network buffer (ms) — number —
  `settings-stream-network-buffer` — R✅ I✅ ; Fast video (native assembly) —
  switch — `settings-stream-native-assembly` — R✅ I✅ _(default on; native VIC
  frame assembly, A/B / escape-hatch toggle — native builds only)_ ; Input
  priority (instant joystick) — switch — `settings-stream-input-priority` —
  R✅ I✅ _(default on; sheds video briefly while the user is actively driving so
  joystick/keyboard/mouse input reaches the C64 instantly)_ ; Show video standard
  and frame rate — switch — `settings-stream-video-badges` — R✅ I✅ _(default on;
  draws the "PAL 50 fps" readout over the picture in both the Home Live View
  preview and the immersive Remote Input view; off leaves the picture clear)_ ;
  Low-latency audio
  (native) — switch — `settings-stream-native-audio` — R✅ I✅ _(default on; plays
  Live View audio through a native low-latency track — Android only)_
- **Remote Input** _(the Game Mode block, then autofire)_: Joystick keys — select —
  `settings-joystick-key-layout` — R✅ I✅ _(Diamond (8-centered) / Classic T9 /
  Custom; per-variant default from `variant.runtime.defaultJoystickKeyLayout`)_ ;
  per-slot press-to-bind — button ×9 — `settings-joystick-bind-<slot>` (slots
  `up|upRight|right|downRight|down|downLeft|left|upLeft|fire`) with
  `settings-joystick-clear-<slot>` — R✅ I✅ `[shown only for the Custom layout;
capture is by PRESSING the key, which is the only route that works with no
touchscreen. A reserved action (✱/Menu, #, Back) is refused with
settings-joystick-bind-rejection naming what the key already does]` ;
  On-screen joystick in Game Mode — select — `settings-game-mode-joystick` — R✅ I✅
  _(Auto / Visible / Hidden; per-variant default from
  `variant.runtime.defaultGameModeJoystick` — `hidden` on c64u-remote, which has no
  touchscreen. **Auto** waits for a physical key that steers the GAME, not the app-wide
  input modality. The stored values were renamed from `always`/`never`; both spellings
  are read, only the new ones are written)_ ;
  Enter Game Mode when a game starts — switch — `settings-game-mode-on-launch` —
  R✅ I✅ _(per-variant default from `variant.runtime.defaultGameModeOnLaunch`)_ ;
  Show Autofire button — switch — `settings-show-autofire` — R✅ I✅ ; Autofire
  rate — slider — `settings-autofire-rate-slider` — R✅ I✅ `[disabled while the
Autofire button is hidden]`; **C64U Remote only:** F1 assignment — select —
  `settings-remote-function-1` — R✅ I✅; F3 assignment — select —
  `settings-remote-function-3` — R✅ I✅; Restore defaults — button in
  `settings-remote-function-actions` — R✅ I✅. The allowlist is Unassigned, Search,
  Quick menu, Game Mode, Play/Pause, and Next tune; duplicate non-Unassigned
  assignments are refused. Defaults are F1 Play/Pause and F3 Next tune.
- **SID Radio** (`settings-sid-radio`): Radio playlist limit — number input — `radio-queue-limit` — default 200, range 20–1000; committed on blur.
  Shortest tune to play — number input —
  `settings-sid-radio-min-seconds-input` (`settings-sid-radio-min-seconds`) — R✅ I✅
  _(always shown: SID Radio reached GA, so what a station will offer is a listener's
  setting, not a developer one)_ ; Clear my rankings — button —
  `settings-clear-rankings` — R✅ I✅ — opens the **Clear my rankings confirmation**
  (`clear-rankings-dialog`; Cancel `clear-rankings-cancel` takes focus, Clear
  `clear-rankings-confirm` removes every ♥/✕) ; Enable SID Radio — switch —
  `settings-sid-radio-enabled` — R✅ I✅ `[developer-mode only]` ; Show ♥/✕ ranking —
  switch — `settings-sid-ranking-enabled` — R✅ I✅ `[developer-mode only; shown only
when SID Radio is on]` ;
  On-device playback engine — switch — `settings-local-engine-enabled` — R✅ I✅
  `[developer-mode only]` ;
  SID emulation — button group — `settings-sid-engine-sidplayez|residfp|sidlite`
  (`settings-sid-engine`) — R✅ I✅ _(shown whenever on-device playback is on, also
  without developer mode. Fast & accurate (`sidplayez`, libSidplayEZ) is offered only
  where it runs — Android — and is the default there in both editions; elsewhere Accurate
  (reSIDfp) is the default and the group has two buttons)_ ; SID chip
  (`settings-sid-chip`): Match my Commodore 64 — switch —
  `settings-sid-chip-from-device` — R✅ I✅ _(default on; reads the chip from the
  connected Ultimate and remembers it)_ ; fallback chip — button group —
  `settings-sid-chip-6581|8580` — R✅ I✅ _(used when the switch above is off or no
  machine has been read)_ ; Crossfade — button
  group — `settings-crossfade-0|600|1500|3000|4000` (`settings-crossfade`) — R✅ I✅
  `[disabled: Listen on is not Local — two tunes cannot sound at once on the C64's
single chip]` ; C64 ROMs (`settings-local-engine-roms`, shown whenever on-device
  playback is on, also without developer mode): Fetch from device —
  button — `settings-roms-fetch` — R✅ I✅ _(reads KERNAL and BASIC; also copies the
  optional character ROM by briefly running a routine on the C64 only when the switch
  below is on)_ ; Remove — button —
  `settings-roms-remove` — R✅ I✅ `[disabled: no ROMs stored]` ; Read them
  automatically — switch — `settings-roms-auto` — on by default, because without the
  ROMs accurate local playback is silent ; Also read the character ROM — switch —
  `settings-roms-read-chargen` — R✅ I✅ _(off by default; the helper text says the read
  pauses the C64 briefly and may disturb a program that uses NMIs. The automatic read
  never reads the character ROM)_
- **Sound** (`settings-audio-processing`, Android only): Open the Sound card — button —
  `settings-audio-open-card` — R✅ I✅ — opens the Play page with the Sound card open; the section holds no
  copy of the sound controls, and the current sound is named in `settings-audio-processing-state`
- **Play and disk lists**: Items shown before View all — number — `#listPreviewLimit`
  (no testid; it commits on blur and on Enter) ; Friendly SID names — switch —
  `settings-friendly-sid-names` ; Skip songs that need the C64 ROMs — switch —
  `settings-skip-rom-dependent-songs`
- **Notifications**: visibility — select — R✅ I✅ ; duration — slider —
  `settings-notification-duration-slider` — R✅ I✅ (4–10 s in 0.5 s steps, default 6 s; a stored lower value reads as 4 s;
  it commits on release rather than on every step)
- **Build/info**: the version block — `settings-about-build-info` — is itself the
  control, with an accessible name of "Build information": repeated taps on it are the
  developer-mode gesture. It sits on the block rather than on the card so it cannot
  compete with the section's own toggle ; Take the tour — button —
  `settings-about-take-the-tour` — R✅ I✅ ;
  REST API docs — link — `settings-about-rest-api-docs` — R✅ I✅
  (absent on `c64u-remote`, whose phone cannot open links) ; Open source licenses — button — R✅ I✅ (sub-route
  `/settings/open-source-licenses`, a sheet `open-source-licenses-overlay` that leaves the
  guidance bar visible: Close — button — `open-source-licenses-close`; each package's
  License and Source links — link — 44 px targets, plain text on `c64u-remote`, where each license card and text block is a reading stop instead; Back closes it) ; the small GPL notice
  `settings-about-license-notice` names the app by variant and holds two inline links: GNU GPL v3
  or later — `settings-about-license-text` (plain text on `c64u-remote`), and Get the source code —
  `settings-about-source-code`, followed by the repository address as plain text
  (`github.com/chrisgleissner/c64commander`, not a focus stop; on `c64u-remote` the source code text is not a link either) — R✅ I✅

### 4.6 Docs (`/docs`)

- Contents — card `docs-card-contents`, toggle `docs-toggle-contents` — R✅ I✅ — first on the
  page, open on a first visit. One jump link per chapter, one to a row, 44 px tall, with the
  chapter's icon — button —
  `docs-contents-link-<chapter id>` — R✅ I✅. OK opens the chapter, scrolls its header to the
  top of the page and moves the ring onto it.
- Take the tour — card `docs-tour-card`, button `docs-tour-start` — R✅ I✅ — after the contents;
  one row on the compact profile (button reads "Start")
- Inside the Fix connection problems chapter, after its steps: Connect your C64 — button —
  `docs-connect-c64` — R✅ I✅ — opens the connection wizard by hand ("Connect another C64" while a C64
  is connected)
- Chapter toggles, in page order: Get started, Play a tune from HVSC, Find a tune fast, Build
  and order a playlist, Use SID Radio, Listen here or on your C64, Mount and run a disk, Type on
  the C64 with Remote Input, Play a game with Game Mode (… and the keypad on `c64u-remote`),
  Watch your C64 with Live View, Change a setting in Config, Save and restore configs and
  snapshots, Connect, switch and add devices, Fix connection problems, Keypad cheat sheet, What
  the status badge colors mean, Diagnostics and sharing logs — button —
  `docs-toggle-<chapter id>` — R✅ I✅. A chapter whose feature is switched off
  (`hvsc_enabled`, `remote_input_enabled`, `live_view_enabled`, `keypad_input_enabled`) is left
  out. OK on a closed chapter opens it; OK again goes in, and Down then stops on each paragraph,
  step and key (`data-key-nav-reading`, no OK action) so a chapter longer than the screen is read
  to its end; Back leaves it. `playwright/docsGuide.spec.ts` walks every chapter this way.
- External links: Ultimate Documentation, REST API Reference, Ultimate 64
  Official Site — link — `docs-external-resource-*` — R✅ I✅
  (`c64u-remote`: card hidden — that edition shows no external links, its phone cannot open them)

---

### 4.7 Boolean controls

Two patterns, one reason each. A **switch** (`role=switch`, `components/ui/switch.tsx`) is a setting that
applies the moment it is flipped; it sits at the right end of its row and takes the row label as its
accessible name. A **checkbox** (`role=checkbox`, `components/ui/checkbox.tsx`) is a selection in a list, a
filter, or an option that a later confirm button applies. Both are at least 44 x 44 CSS px (`hit-area-44`),
reached by the focus ring, and toggled by OK. Testids are unchanged by the conversion.

| Page / surface                                           | Control (testid)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Was                               | Now                                                              |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------- |
| Home, Video, CPU and User Port rows                      | `home-video-scanlines`, `home-cpu-badline-timing`, `home-cpu-supercpu-detect`, `home-user-port-power`, other two-value rows                                                                                                                                                                                                                                                                                                                                                                                                  | checkbox                          | switch                                                           |
| Home, Drives                                             | `home-drive-toggle-*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ON/OFF button                     | switch                                                           |
| Home, SID sockets                                        | `home-sid-toggle-*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | ON/OFF button                     | switch                                                           |
| Home, Printer                                            | `home-printer-toggle`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | ON/OFF button                     | switch                                                           |
| Disks                                                    | `drive-status-toggle-a                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | b                                 | soft-iec`                                                        | ON/OFF button | switch |
| Config                                                   | Enabled/Disabled and On/Off items                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | checkbox (name "<item> checkbox") | switch (name "<item>")                                           |
| Settings                                                 | `settings-show-section-descriptions`, `settings-hide-status-bar`, `settings-hide-navigation-bar`, `demo-mode-enabled`, `debug-logging`, `settings-friendly-sid-names`, `settings-skip-rom-dependent-songs`, `settings-search-inside-disks`, `settings-boot-menu-answer`, `settings-stream-*` (5), `home-stream-wifi-palette`, `settings-show-autofire`, `feature-flag-*`, `settings-persist-config-to-flash`, `settings-allow-circuit-override`, `settings-game-mode-on-launch`, `settings-follow-marker`, SID Radio toggles | checkbox or switch                | switch                                                           |
| Settings (already switches)                              | `settings-roms-auto`, `settings-roms-read-chargen`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | switch                            | switch                                                           |
| Lighting Studio, Remote Input, Config solo               | `lighting-*-toggle`, joystick port, solo                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | switch                            | switch                                                           |
| Play, playlist                                           | `playlist-type-*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | checkbox                          | checkbox (filter)                                                |
| Play, Add items                                          | `playback-recurse`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | checkbox                          | checkbox (applied by Add)                                        |
| Play, row and list selection; Add items and archive rows | `playlist-item` select, source and archive rows                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | checkbox                          | checkbox (selection)                                             |
| Diagnostics, latency filters                             | "All call types" and per-type filters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | native input                      | checkbox (filter)                                                |
| Play, transport                                          | `playback-shuffle`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | toggle button                     | toggle button (play order; offers queue conversion during radio) |
| Play, transport                                          | `playback-repeat`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | button                            | mode button: off / playlist / tune (off / tune during radio)     |
| Home, Drives and Disks                                   | `home-drive-b-turn-on`, `home-softiec-turn-on`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Turn on button                    | button (a Telnet action, not a state toggle)                     |
| Diagnostics filters, Remote Input, Live View             | `aria-pressed` chips and toolbar buttons                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | chip or button                    | unchanged (mode or tool selection, not a setting)                |

---

## 5. Overlays / dialogs (transient scopes)

### 5.0 Search overlay (`search-overlay`)

Opened by three doors — the Home field, the Quick Menu's top entry
(`keypad-quick-menu-search`), and the `7` key — all of which reach one component.

- Search box — text — `search-input` — R✅ I✅ — a `combobox` over
  `#search-results-listbox`. **The overlay owns its own keys and skips the focus ring**
  (`data-key-nav-skip` on the root and on the list): Up/Down move
  `aria-activedescendant` while DOM focus STAYS in the field, Enter activates the active
  row, Escape and Back close. The ring's own Up/Down inside a dialog move real DOM focus,
  which would take the user out of the field on the first press. The guidance bar shows
  while the field has focus (`data-key-nav-search-overlay`): Back "Close", OK "Open". On a
  handset with a soft keyboard up, the system consumes the first Back to hide it.
- Close — button — `search-close` — R✅ I✅
- Result row — `search-result-<entry id>` — R✅ I✅ — `role="option"`, at least 44 px, with
  the group folded into its accessible name. A row whose requirements are unmet is
  `aria-disabled` and carries the reason; activating it goes to the setting that would
  enable it.
- More in a group — button — `search-more-<group>` — R✅ I✅ `[at most five rows per group]`
- Promoted chips (empty query) — `search-chip-<entry id>` — R✅ I✅
- Recent searches (empty query) — `search-recent` — R✅ I✅
- Empty state — `search-empty`, with `search-empty-play` — R✅ I✅

### 5.0.1 Tour overlay (`tour-overlay`)

- Hide / show the text — button (toggles, `aria-pressed`) — `tour-toggle-text` — R✅ I✅ — 44 px.
  Folds the caption to its title and buttons (`data-mode="look"` on `tour-caption`) so more of the
  app shows, and unfolds it again (`data-mode="read"`). Nothing folds or unfolds it on a timer.
- Skip / Back / Next — buttons — `tour-skip` / `tour-back` / `tour-next` — R✅ I✅ — all 44 px.
  Focus moves to Next when the tour opens and returns to where it was when the tour closes.
  Keypad: Left/Right are Back/Next, Up/Down fold and unfold the text, OK presses the focused tour
  button (Next unless focus was moved), Back skips. A held key acts once.
- `tour-progress` shows `n/m` and reads "Step n of m" (`data-step`, `data-step-count`);
  `tour-spotlight` is the union of the step's anchors, and `data-tour-degraded="true"` marks a step
  that could not reach one.
- The app underneath is `inert` and `aria-hidden` while the tour is open: the spotlight shows a
  control, it does not make it operable.

### 5.0.2 Key explorer (`key-explorer-popup`)

Under Diagnostics (`open-key-explorer-screen`). Copy as text — `key-explorer-copy` — R✅ I✅ ;
Clear — `key-explorer-clear` — R✅ I✅; Reload keymap files — `key-explorer-reload-keymaps` — R✅ I✅
(re-reads the keymap override files and lists which were applied or skipped). Records key identity
only, never a typed character.

When an app dialog / sheet / Radix menu opens, it becomes the active scope and
its controls are discovered the same way (Up/Down within, OK activates, Back/Esc
closes). Examples: machine-action confirmations (Reset/Reboot/Power Off),
config Save/Load/Manage, RAM snapshot manager, song selector, drive-status
details, item/disk pickers, Diagnostics dialog, Open source licenses page.
Confirmation and small form dialogs that have their own Cancel button (secondary action on the left,
primary action on the right) show no header close control; Back and Esc still close them.

**Diagnostics dialog — connection card** (opened from the connectivity badge on any page):
Run health check — button — `run-health-check` — R✅ I✅ ; Use the simulated device — button —
`use-simulated-device-action` — R✅ I✅ `[visible only while the app reports itself offline or has
not connected yet, and the demo_mode_enabled flag is on]`. It is the way into Demo Mode for a user
who dismissed the offer or turned Automatic Demo Mode off; the other two are that offer's
**Continue in Demo Mode** and **Preview Demo Mode** in Settings → Devices.

**Demo Mode dialog** (`demo-interstitial-*`, a modal decision interstitial shown at
most once per session, on both automatic routes into Demo Mode — a failed probe, and a
platform that reports no network at all — while the `demo_mode_enabled` flag and the
Demo Mode setting are both on). Its title is "Connect your C64" for somebody who never
reached a C64 and "Can't reach your C64" for somebody who did. In DOM and focus order:
explanation — text — `demo-interstitial-message` — display only ; Connect your C64 —
button — `demo-interstitial-connect` — R✅ I✅ — the control the dialog opens on, it opens
the wizard by hand (see the Welcome overlay) and hides the dialog while the wizard is open ; Continue in
Demo Mode — button — `demo-interstitial-continue` — R✅ I✅ ; with no network, Try again —
button — `demo-interstitial-retry` — R✅ I✅ ; then, with a network, the C64 name or address
— text input — `demo-interstitial-host-input` — R✅ I✅ `[not shown with no network]`
(empty for a first-time user whose stored address is the built-in default) ; host error —
text — `demo-interstitial-host-error` — display only `[only after a rejected hostname]` ;
Save & retry — button — `demo-interstitial-save-retry` — R✅ I✅ `[not shown with no
network]` ; Retry connection — button — `demo-interstitial-retry` — R✅ I✅ `[not shown with
no network]`. The attempted address `demo-interstitial-hostname` is named only for
somebody whose C64 connected before.

Closing the wizard without connecting shows this dialog again, as it was. A C64 that
connects in the wizard ends the offer.

With no network the dialog drops the hostname field, its error line, Save & retry and
Retry connection: neither editing a hostname nor re-saving one can make a device
reachable until a network comes back, so the decisions left are to connect, continue or
try again. The route to real hardware also stays in **Settings → Device → Connection**.

**Mode dialogs** (`mode-dialog-*`, `mode-sheet`; one host, opened from Settings, the Quick menu, Home's
connect card and the SID Player badge): Enter confirmation (`mode-dialog-enter`) —
confirm `mode-dialog-enter-confirm`, cancel `mode-dialog-cancel`; Leave confirmation (`mode-dialog-leave`) —
`mode-dialog-leave-full-app`, `mode-dialog-leave-demo-mode`, `mode-dialog-cancel`; mode sheet
(`mode-sheet`, opened by tapping the SID Player badge) — the three `device-less-choice-*` buttons and
Diagnostics (`mode-sheet-diagnostics`). Back and the left soft key cancel. Not yet verified on hardware.

**Automatic device discovery dialog** (`startup-discovered-device-*`, shown after
startup/resume discovery completes while no configured device is reachable, and
already while the search runs once the first C64 has answered; a C64 that answers
later is added below the rows shown, so no row moves (the list keeps one height
from the first answer until the dialog closes), and the dialog is not opened
a second time when the search ends or after it was dismissed):
Use — button — `startup-use-discovered-device-*` — R✅ I✅ ; Save — button —
`startup-save-discovered-device-*` — R✅ I✅ ; password entry — password/buttons
— `startup-device-password-*` — R✅ I✅ `[only for password-protected devices]` ;
the manual entry form — `startup-manual-device-panel` `[when discovery finds no
devices, when Enter an address was chosen, and while an address is typed or a password is asked;
a result or an error of the search never removes it]`, which submits on Enter and holds: manual host/IP — text input —
`startup-manual-device-host-input` — R✅ I✅ ; manual Connect — button —
`startup-manual-device-connect` — R✅ I✅ ;
Enter an address — button — `startup-enter-address` — R✅ I✅ `[next to a list of C64s, until the form is open]` ;
Search this network — button — `startup-search-network` — R✅ I✅ `[in every state of the dialog: with no
C64, after a search that stopped or did not finish, and below a list of C64s]`, 44 px high, with the sentence "Asks every address on this network. Use it only on a
network you own or may search." in `startup-search-network-explanation`, which the button names as its
description. One tap asks every address once; while it runs the button stays where it is and keeps the focus,
reads "Waiting to search this network" until the running search has ended and then "Searching this network", is `aria-busy` and ignores taps, a screen-reader status `startup-search-network-running`
says so, and Not now / Close end it. Where the app cannot ask the network (iOS, web) the button is not shown and
Enter an address remains. With no C64 the title is "No C64 found", "Search
stopped" after an error, or "Search not finished" when the search of the whole network ran out of time ;
Settings — button — `startup-device-discovery-open-settings` — R✅ I✅ ;
Not now / Close — buttons — `startup-device-discovery-dismiss`,
`startup-device-discovery-close` — R✅ I✅.

**Device password prompt** (`device-auth-challenge-dialog`, raised whenever a device
request comes back needing the network password, from any page): Network password —
password — `device-auth-challenge-input` — autofocused, submits the form on Enter ;
Cancel — button — `device-auth-challenge-cancel` ; Submit — button —
`device-auth-challenge-submit` — reads "Connecting" while the retry is in flight. Both
buttons are disabled during that retry, so the prompt cannot be double-submitted.

**"View all" list overlay** (`SelectableActionList`, the shared list used by the Home,
Play and Disks lists once they exceed the preview limit set by Settings → List preview
limit): Filter — text — `view-all-filter-input` — filters the expanded list only, and
carries its own clear button. In the Playlist's sheet on the compact profile the filter and its type filters fold
behind one row, Filter — button — `view-all-filter-toggle`, which behaves as the page's `list-filter-toggle`
(§4.2); it folds only once the list has scrolled far enough to be held still while it does. Letter rail — touch strip — `alphabet-rail` — shown at the
right edge when the list holds at least four screens of rows and two or more initial
letters; the list leaves a lane for it, so it covers no row. Pressing or dragging along it
scrolls to the first item of the letter under the finger and selects that item's title, with
the letter in a bubble (`alphabet-badge`) beside the finger. It is not a ring stop: on the
keypad, **2–9** inside the sheet multi-tap through their letters (2 = A, then B, then C;
letters the list lacks are skipped) and **1** goes to titles that do not start with a letter;
a hardware keyboard's letter keys go straight to that letter. Each jump selects the item's
title, so **OK** plays it. Keys typed into the filter field stay T9 entry. For the playlist the
rail indexes the whole playlist and loads the pages up to a letter before jumping; with a
filter text it indexes the loaded results.

**New disk dialog** (`new-disk-*`, Content Explorer, behind `new_disk_enabled`;
opened from the Disks library's "New disk" button): Type — select — `new-disk-type`
— R✅ I✅ ; File name — text — `new-disk-name` — R✅ I✅ ; Disk label — text —
`new-disk-label` — R✅ I✅ ; Tracks — number — row `new-disk-tracks-field`, input
`new-disk-tracks` — R✅ I✅ `[visible for D64/DNP types only]` _(the keypad stops on the
row; OK starts editing the input, OK or Back returns to the row and keeps the dialog open; a second Back closes it)_ ; Storage folder — text — `new-disk-folder` —
R✅ I✅ ; Cancel — button — R✅ I✅ ; Create & mount — button — `new-disk-create`
— R✅ I✅ `[disabled until a non-empty file name is entered / while creating]`.
Selecting the D64 or DNP type reveals the Tracks field; a successful create adds
the image to the library and mounts it to drive A.

**Disk contents dialog** (`disk-contents-*` / `disk-entry-*`, Content Explorer,
behind `disk_explorer_enabled`; opened from a disk row's "Open (Disk Explorer)…"
action): per directory entry `disk-entry-<i>` — Run — button —
`disk-entry-run-<i>` — R✅ I✅ ; Load — button — `disk-entry-load-<i>` — R✅ I✅ ;
Mount & Load — button — `disk-entry-mount-<i>` — R✅ I✅
`[all three shown only for launchable closed PRG entries, and disabled for the row
currently launching; non-PRG / unclosed (splat) rows show a reason instead of
buttons]`.

**Remote Input sheet** (`remote-input-sheet`, HARD12-017, behind
`remote_input_enabled`; opened from Home's **Remote Input** or **Game Mode** tile,
Play's **Remote Input** or **Game Mode** button, the `0` key, the Quick Menu's Game
Mode entry, or automatically when a game is launched with that setting on): a Radix
`[role=dialog]` sheet. The keypad has two states in it:

- **Driving the C64** (the state the sheet opens in): the sheet carries
  `data-key-nav-skip`, so the app's global keypad navigation leaves its keys
  alone and Up/Down never move focus onto a sheet control. In **Joystick** mode
  the D-pad and the bound digits steer and OK is fire. In **Keys** mode, where the
  edition types with T9, the keypad types on the C64: digits and T9 multi-tap
  letters (same engine and timing as the app's text fields; `#` switches
  letters/digits; letters are unshifted, and the 1 key offers only symbols the
  C64 has a key for), OK is RETURN, the D-pad is the cursor keys, and the right
  soft key deletes as in a T9 field: a letter still being chosen, else DEL on the
  C64. Every key is sent as a press and release. In Joystick mode Back closes the
  sheet and the guidance bar shows **Back Close** and **Menu**; while typing, Back
  opens the keypad menu and the bar shows **Back Menu**, **OK Return** and
  **Delete**, both under the title "Remote Input". While driving, the sheet also
  carries `data-key-nav-owns-keys`, so the overlay navigation neither moves focus
  nor presses OK inside it.
- **Keys mode without T9**: the keypad has nothing to type on the C64, so the
  sheet does not carry `data-key-nav-skip` and the ordinary overlay navigation
  walks the on-screen keys and controls (Up/Down, OK presses).
- **Operating the sheet** (entered from the menu below): nothing reaches the C64;
  the ordinary overlay navigation walks the sheet's controls (Up/Down, OK presses).
  Back returns to driving instead of closing the sheet.

The **right soft key** opens the sheet's keypad menu and closes it again, except
while the keypad types on the C64, where Back opens it and the right soft key
deletes (`data-key-nav-soft-key-menu` names the key: `softRight` or `back`). A
keypad that reports its left soft key as `SoftLeft` gets the same Back as one that
reports it as Back.
Touch and the on-screen keyboard/quick-keys buttons remain ordinary tap targets
throughout.

- Keypad menu — dialog — `remote-input-controls-menu` — R✅ I✅ _(opened by the menu key, the right
  soft key, or by Back while typing; opens with its first item selected; Up/Down
  move, OK activates, Back or the right soft key closes it; the guidance bar shows
  **Back Close** and **OK Select** while it is open)_ — buttons
  `remote-input-menu-drive` (Back to the C64, only while operating the sheet),
  `remote-input-menu-joystick` / `remote-input-menu-keys` (the mode not current; not
  in Game Mode), `remote-input-menu-options` (Joystick mode on the compact profile,
  where the options fold behind the Options button; opens them and moves the keypad
  to that button), `remote-input-menu-game` (Game Mode / Exit Game Mode, when
  available), `remote-input-menu-adjust-view` (Adjust view: pan and zoom the picture; only while it is on), `remote-input-menu-basic-list` / `-basic-run` / `-basic-load-directory` / `-basic-load-first-program` (Send LIST, RUN, LOAD"$",8, LOAD"*",8,1; Keys mode only, not in Game Mode), `remote-input-menu-controls` (Other controls: moves the keypad to the
  sheet's first control after Close), `remote-input-menu-release-all` (not in Game
  Mode, where the sheet shows no Release all), `remote-input-menu-close`

- Joystick port — group of two toggle buttons (Port 1 | 2) — `remote-input-port-toggle`
  (the group), `remote-input-port-1`, `remote-input-port-2` — R✅ I✅ — the pressed
  button (`aria-pressed`) is the port in use. On the compact profile the group sits
  above FIRE in the action zone instead of on its own row
- Output mode toggle: Joystick / Type — buttons — `remote-input-mode-joystick`,
  `remote-input-mode-type` — R✅ I✅ ; Joystick disabled on devices/firmware
  without `machine:input` (kernal-fallback tier), with the reason shown as text
  under the toggle row in Type mode (`remote-input-joystick-unavailable-reason`,
  not interactive, also the Joystick button's accessible description); hidden in
  Game mode. Pinned in a non-scrolling chrome region at the top of the sheet
  (outside the scrollable body) so it is always visible, with Release All
  right-aligned on the same row (see below). On the compact profile the mode choice
  is one bordered segmented control and the whole toolbar is a single row:
  mode choice, then Options, Game Mode and Release all as icon-only buttons (the
  accessible names stay "Options", "Game Mode", "Release all"). Focus order is
  unchanged
- Connection indicator — status text — `remote-input-connection-indicator` —
  not interactive
- Held joystick inputs — `data-held-joystick` on the sheet root — not interactive
  _(what the transport is currently asked to hold, comma-separated and sorted. A direction
  stuck on the real C64 is this feature's worst failure, so the answer is on the surface
  rather than only in a log)_
- Joystick options (Joystick mode, compact display profile only, outside Game mode) —
  button (toggles, `aria-expanded`) — `remote-input-joystick-options` — R✅ I✅ — shows and
  hides the control size stepper and the Stick / D-Pad / Swipe choice, which are folded
  behind it by default on the compact profile so the joystick is on the first screen.
  Other profiles show both directly and have no Options button.
- Control size stepper (Joystick mode only) — decrease/increase buttons + label
  — `remote-input-size-decrease`, `remote-input-size-increase`,
  `remote-input-size-label` — R✅ I✅ (M/L/XL/XXL, persisted; scales the
  joystick action controls, not the Type-tab keyboard, which sizes itself from
  measured space; 44 px buttons; "Larger" is disabled once the available height
  already caps the joystick) _(compact: behind Joystick options)_
- Game mode toggle (Joystick mode, joystick-capable tier only) — button —
  `remote-input-immersive-toggle` — R✅ I✅ — ENTERING starts the remembered
  Watch/Listen feeds and collapses ALL remaining chrome in one action (there is no
  separate Hide-controls step); leaving restores it. Auto-exits if the tier
  downgrades mid-session. One testid, two placements: the way IN sits on the
  size-stepper row (beside Joystick options on the compact profile) and reads "Game Mode"
  ("Game" on the compact display profile);
  the way OUT rides the Game mode heading row (`remote-input-game-mode-title`),
  right-aligned, reads "Exit", and carries the accessible name "Exit Game Mode"
- Angle (orientation) override (inside Game mode; group accessible name "Orientation") — buttons —
  `remote-input-rotation-override` (group), `remote-input-rotation-{auto,0,90,270}`
  — R✅ I✅ _(pins the picture rotation and the key permutation for this session;
  `data-rotation` / `data-source` on the group carry the resolved state)_
- Hide joystick / Show joystick (inside Game mode, only while the picture is live) —
  button — `remote-input-joystick-visibility-toggle` — R✅ I✅ _(the explicit ask that
  outranks both the setting and the **Auto** guess, for the rest of this Game Mode
  session; `data-joystick` on `remote-input-sheet` carries the resolved
  visible/hidden state. Distinct from the floating `remote-input-restore-chrome`
  handle, which brings back this toolbar rather than the joystick)_
- Picture-off panel (inside Game mode) — container —
  `remote-input-no-picture-panel` — R✅ I✅ _(shown in the joystick's place when the
  joystick is explicitly Hidden and the picture is off, so the sheet is never blank:
  it names why the screen is empty and carries the Watch/Listen toggles and the
  QuickKeysBar, both reachable from a keypad. Not shown while the setting is Auto,
  which keeps the joystick in that case)_
- Show controls handle — button — `remote-input-restore-chrome` — R✅ I✅ _(the
  floating top-center "Controls" pull-down that restores the chrome; the ONLY
  affordance shown in collapsed Game mode; the restored chrome puts itself away
  again after the same idle period the mirror controls use)_
- Quick-keys + Live View overlay (inside Game mode) — container —
  `remote-input-quick-keys-toggle` — R✅ I✅ via the `#` key _(carries the
  QuickKeysBar and the Watch/Listen toggles over the bottom of the picture; `#`
  shows and hides it, and it auto-hides on the same idle timer — this is what makes
  Watch reachable with the controls hidden and no touchscreen)_
- **A/V mirror controls** (`remote-input-mirror-controls`) _(Content Explorer
  A/V Mirror; pinned in the sheet chrome when `audio_mirror_enabled` or
  `video_mirror_enabled` is on and the device advertises streaming — on the compact
  profile outside Game mode it sits below the joystick and scrolls with it; in Keys
  mode on the compact profile it moves into the toolbar row as two icon-only 44 px
  buttons, so the keyboard keeps at least three complete key rows; shares the
  single app-wide session with Home's Live View)_
  - Audio toggle — button — `av-audio-toggle` — R✅ I✅ _(flag `audio_mirror_enabled`)_
  - Video toggle — button — `av-video-toggle` — R✅ I✅ _(flag `video_mirror_enabled`)_
- **Immersive screen mirror** (`av-mirror-immersive`) _(mounts above the input
  controls when a video stream is on; the maximised zoom/pan surface for
  keypad-driven devices — 06-av-mirror-ux §7)_
  - Mode banner — status chip — `av-mirror-mode-chip` — not interactive (the
    glanceable view-lock signal; reads "C64" while driving the machine and "View"
    while adjusting it, with the full "Driving C64" / "Adjusting view" as its
    accessible name. Shares one status row along the top of the picture with the
    video standard and frame rate, so the row reads e.g. `C64 … PAL 50 fps`)
  - Zoom out / Zoom in / Fit — buttons — `av-immersive-zoom-out`,
    `av-immersive-zoom-in`, `av-immersive-fit` — R✅ I✅
  - Screenshot — button — `av-immersive-screenshot` — R✅ I✅ — at the right edge of the picture, and it does not fade;
    saves the whole picture, not the zoomed part, and takes no focus.
    Shown only while a video stream is live. The control row is five 44 px controls in the full-size layout and fits inside 320 px. Keypad: the Remote
    Input controls menu (soft right or menu key) has a **Screenshot** entry (`remote-input-menu-screenshot`) after
    **Adjust view**. It is shown whenever the app can show the picture of this C64, also while no stream runs, because
    a screenshot needs none
  - Follow motion — toggle button — `av-immersive-follow` — R✅ I✅ (off by default)
  - Lock on — press and hold the picture — no testid of its own (the gesture is on
    `av-mirror-immersive-stage`); while following with nothing locked, the hint
    `av-immersive-lock-hint` says so
  - Lock on, no touchscreen — in view-lock Adjust mode the D-pad pans the picture
    under a fixed crosshair (`av-immersive-lock-aim`) and the OK / D-pad-centre key
    confirms what is under it, or releases an existing lock. Turns following on by
    itself, so it is one key rather than two. `0`/`5` keep Fit
  - Lock state — chip and release button — `av-immersive-lock-status` — R✅ I✅ —
    reports "Locked on" / "Looking…" / "Lost it" and releases the lock when tapped
  - Lock marker — `av-immersive-lock-reticle` — not interactive (four corner
    brackets around the tracked object; Settings → Remote Input → Game Mode →
    "Mark what the view is following", `settings-follow-marker`, on by default)
  - Fit / Done view-lock — toggle button — `av-immersive-mode-toggle` — R✅ I✅
    — flips physical-key ownership between relaying to the C64 and adjusting the
    view; also reachable via the `*`/Menu physical key and auto-reverts after idle. Not shown
    in the thin preview strip that the compact profile uses in the Remote Input sheet while
    Watch is on (the sheet's room goes to the joystick or keyboard); the physical key still works
  - Minimap — draggable viewport rectangle — `av-mirror-minimap` /
    `av-mirror-minimap-viewport` — pointer-drag to reposition (shown once zoomed in)
  - The picture itself — pinch to zoom, drag to pan, double-tap to zoom-to-point
    (touch on the mirror is always view-control, never relayed)
- **Joystick mode:**
  - Port choice — Port 1 | 2 buttons (one tap each) —
    `remote-input-port-1`, `remote-input-port-2` in the group `remote-input-port-toggle` —
    R✅ I✅ (default Port 2; on the row above the stick outside Game mode, except on the
    compact profile where it sits above FIRE; in the corner above FIRE in Game mode). The
    stick and FIRE are sized to the room the sheet leaves them, so on compact both are
    fully visible without scrolling
  - Movement style toggle: Stick / D-Pad / Swipe — buttons —
    `remote-input-movement-style-{stick,dpad,swipe}` — R✅ I✅ (default Stick;
    switching style never itself releases a held direction; compact: behind Joystick options)
  - **Stick style** — relative thumbstick — pointer-only zone —
    `remote-input-stick-zone` — touch only (see below for the physical
    equivalent)
  - **D-Pad style** (`remote-input-virtual-dpad`) — discrete 8-way
    tap-and-hold buttons — `remote-input-dpad-{up,down,left,right,up-left,
up-right,down-left,down-right}` — R✅ I✅ (touch only)
  - **Swipe style** (`remote-input-swipe-pad`) — a large free-drag surface;
    dragging steers the joystick live along the drawn path (same 8-way live
    resolution as the Stick, no fixed knob) and releases the instant the finger
    lifts — sustained, not a one-shot tap — touch only. Shows a drag dot
    (`remote-input-swipe-dot`) while dragging.
  - Fire — button (press-and-hold) — `remote-input-fire-button` — R✅ I✅
  - Autofire — switch + label — `remote-input-autofire-switch` — R✅ I✅
    (standard horizontal Switch+label row, matching the Port toggle; in a card
    above FIRE with the rate slider beneath, in both standard and Game mode for
    extra thumb clearance)
  - Autofire rate — slider — `remote-input-autofire-rate-slider` — R✅ I✅
    (1–10/s, default 5, persisted; also settable from Settings → Play and disk)
  - **Physical D-pad / regular keyboard cursor keys / T9, while Joystick mode
    is active** (not focus-ring CTAs — raw relay, works regardless of the
    selected touch movement style above): hardware D-pad Up/Down/Left/Right
    and a regular keyboard's Arrow keys (same underlying semantic-action
    keymap) → joystick direction; keypad 2/4/6/8 → direction (1/3/7/9 →
    diagonals); keypad 5/0 or D-pad center/select → fire. Held while the
    physical key is held; released on key-up.
- **BASIC commands** (`remote-input-basic-commands`, Keys mode, above the keyboard) —
  disclosure button `remote-input-basic-commands-toggle` (`aria-expanded`, 44 px high) —
  R✅ I✅ _(folded by default; the keypad reaches the same commands through the controls
  menu while it drives the C64)_. Unfolded it shows the hint
  `remote-input-basic-commands-hint` ("These work at the BASIC prompt.") and four buttons
  `remote-input-basic-command-list`, `-run`, `-load-directory`, `-load-first-program` (LIST,
  RUN, LOAD"$",8, LOAD"*",8,1), each 44 px high. A press types the command and RETURN through the
  shared keyboard-buffer queue that autostart uses.
- **Type mode — on-screen C64 keyboard** (`remote-input-type-keyboard`, the
  primary Type surface) — buttons `remote-input-key-<name>` (e.g.
  `remote-input-key-a`, `remote-input-key-return`) — R✅ I✅ for every key.
  Compact/medium profiles render a high-value deck
  (`remote-input-keyboard-deck`: cursor pad `remote-input-cursor-pad-group` +
  immediate RETURN/SPACE `remote-input-keyboard-immediate`, then f 1–f 8
  `remote-input-keyboard-function` — always two rows f 1–f 4/f 5–f 8 (compact and
  medium) — then the larger high-value special keys directly below: CLR/HOME/INST/DEL
  `remote-input-keyboard-edit` and the system keys `remote-input-keyboard-system`
  split into two rows RUN/STOP·SHIFT-LOCK·RESTORE / C=·CTRL·SHIFT), then the
  alphanumeric/symbol grid (`remote-input-keyboard-grid`), and finally a bottom
  row `remote-input-keyboard-bottom-row` of SHIFT · wide SPACE · RETURN
  (`remote-input-key-shift-bottom`, `remote-input-key-space-bottom`,
  `remote-input-key-return-bottom`) so SHIFT, SPACE and RETURN each appear twice
  (top/system + bottom). Function keys are printed lower-case with a space (`f 1`,
  `f 3` …) exactly as on the C64 keycaps, and the odd/unshifted ones (f 1/f 3/f 5/f 7)
  carry a slightly darker "function-primary" tint that sets them apart from the
  shifted f 2/f 4/f 6/f 8. Ordinary typing keys 0-9/A-Z carry a distinct
  "character" colour, SHIFT and SHIFT LOCK a distinct high-visibility "shift"
  colour applied consistently wherever they appear. RESTORE is spelled in full on
  compact and medium (there is room); only the dense expanded profile abbreviates
  it to `REST.` (full "Restore" accessible label preserved). Every grid row
  is a contiguous slice of exactly one physical C64 row (segment invariant — no
  split QWERTY rows, no horizontal scrolling); the deck and grid share one scroll
  container (`remote-input-keyboard-scroll`) so the whole keyboard scrolls as a
  unit on short viewports; the expanded profile renders the physical C64 rows
  directly in `remote-input-keyboard-grid` with the function-key cluster
  alongside. The cursor-pad keys
  (`remote-input-key-cursor-{up,down,left,right}`) auto-repeat while held by
  touch (initial delay then a brisk repeat, like C64 hardware); a keypad/
  focus-ring activation still emits a single cursor move (R✅ I✅ preserved)
  - One-shot SHIFT / CTRL / C= (Commodore) latches — buttons —
    `remote-input-key-shift`, `remote-input-key-ctrl`,
    `remote-input-key-commodore` — R✅ I✅ (apply to exactly the next key,
    then auto-clear); CTRL/C= `[disabled: kernal-fallback tier — no
PETSCII/keyboard-buffer equivalent for these modifiers]`
  - SHIFT LOCK — button (persistent latch, separate from the one-shot SHIFT
    above) — `remote-input-key-shift-lock` — R✅ I✅ — stays applied to every
    key until toggled off
  - RUN/STOP, RESTORE, C=, CTRL — buttons — `remote-input-key-run-stop`,
    `remote-input-key-restore`, `remote-input-key-commodore`,
    `remote-input-key-ctrl` — R✅ I✅ `[shown but disabled on the
kernal-fallback tier — no keyboard-buffer equivalent; a plain-language footer
`remote-input-modifier-unavailable-hint` and per-key tooltip explain "not
available on this device", with no REST/firmware jargon]`
  - F1–F8 — buttons — `remote-input-key-f{1..8}` — R✅ I✅
- **Standard Joystick mode only — quick-keys bar**
  (`remote-input-quick-keys-bar`): a fixed five-row deck mirroring the physical
  C64 clusters — **row 1** RUN/STOP · CTRL · SPACE · RETURN, **row 2** f 1 · f 2 ·
  f 3 · f 4, **row 3** f 5 · f 6 · f 7 · f 8, **row 4** cursor ← ↑ ↓ →, **row 5**
  C= · SHIFT · SPACE · SHIFT. RUN/STOP keeps the caution-styled solid double
  border in the theme's warning colour (matching the Keys tab) and, though it
  shares row 1 with RETURN, CTRL and SPACE always sit between them so a wide
  RETURN tap can never halt the program. Function keys are printed lower-case
  (`f 1` …) with the odd ones f 1/f 3/f 5/f 7 tinted, and both SHIFTs carry the
  shared primary-blue "shift" colour. SPACE and SHIFT
  each appear as two distinct keys (`remote-input-key-space` /
  `remote-input-key-space-bottom`, `remote-input-key-shift-left` /
  `remote-input-key-shift-right`). On the compact display profile RUN/STOP is
  printed `RSTOP` and RETURN `RTRN` (and, on the Keys tab, RESTORE is printed
  `RSTR`), because at 320 CSS px the full names are wider than the keys that
  carry them; all keep their full accessible names on every profile. — buttons —
  `remote-input-key-{run-stop,ctrl,space,return,f1,f2,f3,f4,f5,f6,f7,f8,cursor-up,cursor-down,cursor-left,cursor-right,commodore,shift-left,space-bottom,shift-right}`
  — R✅ I✅ (hidden in Game mode and Type mode). The modifier keys (RUN/STOP,
  CTRL, C=, both SHIFTs) have no kernal-buffer equivalent so are `[disabled off
the full machine:input tier]`; SPACE/RETURN/f-keys/cursors also work on the
  kernal-fallback tier and only disable on `auth-required` (password needed).
- **Standard Joystick mode and Type mode only — pinned top-right action**
  - Safety — Release All (panic button) — button (destructive) —
    `remote-input-panic-button` — R✅ I✅ — releases every held input regardless
    of tracked state; right-aligned in the pinned chrome row, to the right of
    the Joystick/Keys toggle (moved here from the old footer); icon-only on the
    compact profile
- **Close**: the sheet's top-right X (`remote-input-close`) is the sole Close
  affordance (the duplicate footer Close was removed). Closing — via the X or
  Android Back — releases the inputs this phone holds and leaves another
  client's held inputs alone; only Release All releases everything
- **Joystick Game mode only**: Release All is intentionally hidden (no-look
  play); dismissal is via the sheet header X or the `remote-input-immersive-toggle`
  "Exit" control, both of which release all held inputs. Both live in the
  chrome, which Game Mode collapses — the floating `remote-input-restore-chrome`
  handle (touch) or the Back key (any input) is the way out

**Quick Menu** (`keypad-quick-menu`): a keypad-navigable list, opened either by
the Menu key (when the focused item has no context menu) or by the app bar's
`app-bar-quick-menu` button, which is on every page.

What it holds depends on how it was opened. From the keypad it lists jump-to-page
(×6), and each entry names the key that reaches it directly — `1`–`6` for the
pages, `8` for Pause / Resume machine, `9` for Reset machine, `0` for Game Mode,
`✱` for Diagnostics, `#` for Switch device — which puts those shortcuts somewhere
they can be discovered without reading the manual. The same keys press those
entries while the menu is open (`7` presses Search). From
the app-bar button the page jumps are omitted: a reader who tapped it is holding
a touchscreen and has the TabBar in front of them.

The two machine entries (`keypad-quick-menu-machine-pause`,
`keypad-quick-menu-machine-reset`) are keypad-only, and are listed here rather
than moved out of Home's Quick actions grid: the grid is where they read best on
screen, and it was ten and eight presses from a cold arrival. They raise the same
requests the `8` and `9` keys do, so both paths run one implementation — the same
SID-mixer handling before a pause, and the same confirmation before a reset.

While the newest open notification (the one Back would close) carries an action
(Retry, Save a local copy), the entry under Search is "Notification: <action>"
(`keypad-quick-menu-toast-action`), which presses that action, because
notifications are outside the focus ring. If the notification closed while the
menu was open, the entry runs nothing and says so.

Always present: Game Mode (flag `remote_input_enabled`), Diagnostics, Switch
device (when >1 saved device), and — on a page that has collapsible cards —
`keypad-quick-menu-sections-expand` and `keypad-quick-menu-sections-collapse`
(both always listed, so the one you want is always in the same place; whichever
would do nothing is disabled) and
`keypad-quick-menu-section-descriptions` (show or hide the one-line description
under each card title).

C64U Remote only: above the list, a summary of the current F1 and F3 assignments
with a **Configure** link (`keypad-quick-menu-configure-function-keys`). It opens
Settings, expands Play and disk, and focuses the F1 assignment inside the Remote
function keys card (`settings-remote-function-actions`) through the same resolver
search results use.

Per-entry testids `keypad-quick-menu-tab-<label>`, `keypad-quick-menu-game-mode`,
`keypad-quick-menu-machine-pause`, `keypad-quick-menu-machine-reset`,
`keypad-quick-menu-diagnostics`, `keypad-quick-menu-switch-device`,
`keypad-quick-menu-sections-expand`, `keypad-quick-menu-sections-collapse`,
`keypad-quick-menu-section-descriptions`, `keypad-quick-menu-toast-action`,
`keypad-quick-menu-stop-live-view` (only while Live View streams; stops picture and sound),
`keypad-quick-menu-leave-sid-player` (SID Player only; opens the Leave confirmation) and
`keypad-quick-menu-use-sid-player` (labeled "SID Player", near the bottom after Diagnostics and Switch device; in the Full App and Demo Mode whatever the connection, and absent in SID Player; at least 44 px; opens the Enter confirmation, the same path as Settings → App mode; `SPM-QM-01`). In SID Player the tab entries are Play, Settings and Docs on keys 1 to 3 and the machine,
Game Mode and device-switcher entries are absent (`SPM-QM-01`).
`keypad-quick-menu-game-mode` is absent on a device that cannot stream, such as a U2,
like the Home Game tile; a function key assigned to Game Mode explains why there instead.

### 5.1 Lighting Studio (`lighting-studio-sheet`)

Opened from the Home lighting card's **Studio** button (`home-lighting-studio`,
§4.1). Code-verified against source, **not yet enumerated on hardware** — the R/I
marks are omitted below rather than guessed, the way §3's Content Explorer note
describes for the flag-gated controls there.

The sheet has a header, a device mockup, three sections and a footer. Listed in
DOM order, which is the order the focus ring walks.

**Header** (`lighting-header-actions`)

- Why this look? — icon button (info icon, accessible name only) — `lighting-open-context-lens` —
  opens the **Context Lens** sheet (`lighting-context-lens-sheet`): one card per surface
  (`lighting-context-lens-case`, `-keyboard`) naming the rule that owns it, then a
  Signals list (`lighting-context-lens-signals`, rows `lighting-context-signal-<id>`) with
  the value of each contributing signal. Display only, so no further controls
- The active profile chip (`lighting-active-profile-chip`) reads "<name> (edited)" while
  the active profile has unsaved changes
- Unlock look — button — `lighting-unlock` `[visible only while a manual lock is held]`

**Device mockup** (`lighting-device-mockup`) — the C64 picture that chooses which
surface is being edited. It is a graphic, so all but one of its `lighting-mockup-*`
ids mark geometry rather than controls.

- Case / Keys — button — `lighting-select-surface-case`, `lighting-select-surface-keyboard` —
  Keys is **not rendered** when the connected machine has no keyboard lighting
  (`lighting-keyboard-unsupported` explains why in its place)
- Case shell — `lighting-mockup-case-shell` — the case drawing itself carries
  `role="button"` and the accessible name "Edit case lighting", so tapping the picture
  selects the case surface too. A second route to `lighting-select-surface-case` rather
  than a control of its own

**Profiles** (`lighting-profiles-section`)

- New profile name — text — `lighting-profile-save-name`
- Save as new profile — button — `lighting-profile-save` — saves the current draft under
  that name (icon only on the compact profile, icon and "Save" elsewhere)
- Selected profile (`lighting-profile-detail-card`), for the profile a chip selects:
  - Rename field — text — `lighting-profile-rename-input`
  - Apply — button — `lighting-profile-apply`
  - Duplicate — button — `lighting-profile-duplicate`
  - Pin / Unpin — button — `lighting-profile-pin`
  - Rename — button — `lighting-profile-rename`
  - Delete — button — `lighting-profile-delete`

**Compose** (`lighting-compose-section`)

- Link mode — select — `lighting-link-mode` — how the two surfaces track each other

**Automation** (`lighting-automation-section`) — four independent rules, each a switch
with its own controls beneath it, revealed only while that switch is on.

- Connection sentinel — switch — `lighting-connection-sentinel-toggle` — maps link
  state to looks; a per-state profile select sits beneath it for each state
- Quiet Launch — switch — `lighting-quiet-launch-toggle` — a calm look at startup,
  handed off afterwards; Launch profile — select — `lighting-quiet-launch-profile`
- Source identity map — switch — `lighting-source-identity-toggle` — reflects the
  active source on Play and Disks; a per-bucket select sits beneath it for each bucket
- Circadian palette — switch — `lighting-circadian-toggle` — offline sun phases. Its
  location can come from three places and all three are shown at once:
  - Use device location — switch — `lighting-use-device-location` ; Refresh location — button —
    `lighting-request-device-location` (status in `lighting-device-location-status`)
  - Latitude / Longitude — number — `lighting-manual-latitude`, `lighting-manual-longitude`
    (errors in `lighting-manual-{latitude,longitude}-error`) ; Use manual coordinates —
    button — `lighting-apply-manual-coordinates`
  - City — text — `lighting-city-search` ; results `lighting-city-results` ; Use city —
    button — `lighting-apply-city`

**Footer**

One non-wrapping row of three equal buttons, each with an icon: Clear
(accessible name "Clear preview") — `lighting-clear-preview`, Preview —
`lighting-preview`, Apply — `lighting-apply-draft`.

---

### 5.2 Diagnostics (`diagnostics-dialog`)

Opened from Settings → **Diagnostics** (`diagnostics-open-dialog`, §4.5), from the
Quick Menu (`keypad-quick-menu-diagnostics`, §5.0.2) or with the **✱** key (§1).
Code-verified against source, **not yet enumerated on hardware** — the R/I marks
are omitted below rather than guessed, as in §5.1.

The dialog is a sheet: a header with the overflow menu, a health header, a filter
bar, the activity list, and a set of sub-screens the overflow menu opens. Listed in
DOM order.

**Sheet header**

- ⋯ — button — `diagnostics-overflow-menu` — toggles the **Views** panel described
  below. The panel is a dismissable layer, so Back/Escape closes the panel and not
  the whole dialog

**Views panel** (`diagnostics-overflow-panel`) — three groups, in this order.

- Connection details — button — `diagnostics-connection-details-action` — opens the
  connection surface (below)
- Manage devices — button — `diagnostics-manage-devices-action` — closes the dialog
  and navigates to Settings
- Screens, each replacing the dialog body:
  - Config drift — button — `open-config-drift-screen`
  - Decision state — button — `open-decision-state-screen`
  - Latency — button — `open-latency-screen`
  - Key explorer — button — `open-key-explorer-screen` (the popup itself is §5.0.2)
  - Health history — button — `open-timeline-screen`
  - REST heat map — button — `open-rest-heatmap-screen`
  - FTP heat map — button — `open-ftp-heatmap-screen`
  - Config heat map — button — `open-config-heatmap-screen`
- Sticky footer:
  - Share all — button — `diagnostics-share-all`
  - Share filtered — button — `diagnostics-share-filtered` — shares only the entries
    the current filters leave visible
  - Clear all — button — `diagnostics-clear-all-trigger` — opens a confirmation whose
    **Clear** is `diagnostics-clear-all-confirm` and whose Cancel is the shared
    `AlertDialogCancel`

**Health header** (`diagnostics-header`)

- Device line — button — `diagnostics-device-line` — Enter/OK opens the connection
  surface in view mode; long-press or context-menu opens it in edit mode
- Run health check — button — `run-health-check`
- Use simulated device — button — `use-simulated-device-action` `[only while no
device is reachable]` — pins Demo Mode
- Expand/collapse — button — `diagnostics-header-toggle` `[rendered only once a health
check has run or is running]` — reveals `diagnostics-header-expanded`
  - Health check detail (`health-check-detail-view`) — Why was _check_ skipped? —
    button — `health-check-probe-info-<probe>` `[only on a skipped check that recorded a
reason]` — opens a popover (`health-check-probe-info-<probe>-explanation`) that says
    in plain language why the check did not run; Back/Escape or a tap outside closes it

**Filter bar** (`filters-collapsed-bar`)

- Funnel — button — `open-filters-editor` — opens the filter editor sheet
  (`filters-editor-surface`), whose quick filters each set severity, evidence types,
  contributor and device filter in one action:
  - Errors only — button — `quick-filter-errors`
  - Problems only — button — `quick-filter-problems`
  - REST — button — `quick-filter-rest`
  - FTP — button — `quick-filter-ftp`
  - Reset — button — `quick-filter-reset`

**Activity list** (`evidence-list`) — rows expand in place; the list also pages on
scroll, so the button is a keypad-reachable equivalent of reaching the end.

- Load more — button — `load-more-activity` `[only while more entries exist]`

**Connection surface** — one dialog with a view mode and an edit mode.

- Edit — button — `connection-view-edit` `[view mode]`
- Edit fields — `connection-edit-*`, the shared saved-device editor fields
- Cancel — button — `connection-edit-cancel` `[edit mode]`
- Save — button — `connection-edit-save` `[edit mode]`

**Connection actions** (`connection-actions-region`) — rendered inside the dialog and
in the connection summary. In panel mode it is collapsible.

- Connection actions — button — `connection-actions-toggle` `[panel mode only]`
- Retry connection — button — `retry-connection-action`
- Switch device — button — `switch-device-toggle` — reveals an inline host/port form:
  - Host — text — `switch-device-host-input`
  - Port — number — `switch-device-port-input`
  - Connect — button — `switch-device-connect` `[disabled while the host is empty]`
  - Cancel — button — `switch-device-cancel`
  - Open connection settings — link — `open-connection-settings` — navigates to Settings
    for the editing the inline form does not offer

**Sub-screens.** Each replaces the dialog body and returns with its own Back control,
so Back has a target inside the dialog before it reaches the dialog itself.

- Device detail — Back — button — `device-detail-back`
- Config drift (`config-drift-surface`) — Back — button — `config-drift-back` ;
  Refresh — button — `config-drift-refresh`
- Decision state (`decision-state-surface`) — Back — button — `decision-state-back` ;
  Resync / repair — button — `decision-state-repair`
- Health history (`health-history-popup`) — Zoom in — button — `health-history-zoom-in` ;
  Zoom out — button — `health-history-zoom-out` (each disabled at its end of the
  zoom-window list). Each event row's toggle expands its checks below it; a skipped
  check there carries Why was _check_ skipped? — button —
  `health-history-probe-info-<event>-<probe>` — with the same popover as the health
  check detail
- Latency — funnel — button — `open-latency-filters` — the same filter editor pattern
  as the main list
- ← Diagnostics — button — `analytic-popup-return` — the return control shared by every
  screen built on `AnalyticPopup` (health history, latency and the three heat maps); it
  sits in the title row, so Back has a visible equivalent

**Test-only surface: Switch Lab.** `DeviceSwitchLabPage` and its launcher are bundled
only in coverage-probe builds (`shouldBundleCoverageProbeModules`), so no release build
renders them and they are not part of the keypad surface. The launcher
`switch-lab-launcher` appears only on `/__device-switch__` or when
`VITE_DEBUG_DEVICE_SWITCH_SOAK_JSON` is set; the page carries `switch-lab-from-device`,
`switch-lab-to-device`, `switch-lab-iterations`, `switch-lab-delay-ms` and
`switch-lab-run-soak`.

### 5.2.1 Device switcher (`switch-device-sheet`)

Opened by long-pressing the status badge, the keypad **#** key, or Quick Menu →
Switch device (§1). Shown only when more than one device is saved. Code-verified
against source; the R/I marks are omitted, as in §5.1.

- Close — button — the sheet's shared close control
- Per saved device, in list order:
  - Device row — button — `switch-device-row-<id>` — switches to that device
  - Expand/collapse device health detail — button — `switch-device-expand-<id>` —
    reveals that device's health check detail (`health-check-detail-view`)
  - Why was _check_ skipped? — button — `health-check-probe-info-<probe>` `[inside the
expanded detail, only on a skipped check that recorded a reason]` — opens the
    plain-language explanation popover described in §5.2; on this sheet Telnet and
    Config are always skipped, because the switcher does not open Telnet sessions or
    change settings

---

### 5.2.2 Connection help cards and sheet

One card explains why the C64 is not answering, or what is left to set up, and offers
at most two buttons. The same card appears on several surfaces; each surface prefixes
its test ids, so the card is listed once here with its placements. Code-verified
against source; the R/I marks are omitted, as in §5.1. Every button is the shared
`Button` (44 px minimum) and is found by the focus engine of the scope it sits in.

**The card** — `<prefix>-connection-help-card` (not a control). Title, lead, up to
three numbered steps (`<prefix>-connection-help-step-<n>`, reading stops, not
controls) and notes, then:

- Primary action — button — `<prefix>-connection-help-primary` — Try again, Open
  Wi-Fi settings, Enter address, Enter password, Turn on file and menu access, Save
  settings, Turn on file access, Turn on menu access, or OK, depending on the situation;
  Try again also retries turning a service on after the C64 refused the change
- Secondary action — button — `<prefix>-connection-help-secondary` — usually Not now
  or Enter address; absent on some situations
- A status line under the buttons (`<prefix>-connection-help-waiting`, not a control)
  while the app watches for the C64 or checks access after a repair starts. The
  repair card buttons are disabled during that check. The sheet can still be closed.

Placements, with `<prefix>`:

- `startup` — inside **No C64 found** (`DeviceDiscoveryInterstitial`), below the
  address field; Enter address focuses that field, and Try again tries the typed
  address when there is one
- `welcome` — inline on the Connect your C64 step of the first-run welcome; it omits
  Try again because the step has its own check action
- `home` — on Home (§4.1) while no C64 answers, outside Demo Mode and SID Player; in
  the offline arrangement it sits inside **Connect a C64** (`home-connect-c64`)
  in place of that card's general advice
- `live-view` — inside the Live View card when a stream could not start or stopped
  arriving (`live-view-connection-help-primary` only; none when the firmware lacks
  streaming). Below it, `live-view-requirements` is a static "What Live View needs"
  list with no controls
- `diagnostics` — at the top of Diagnostics (§5.2), only while the connection has a
  problem, in the compact size of the Diagnostics panels; wrapper `diagnostics-connection-help`
- no prefix — inside the connection help sheet below

**Connection help sheet** (`connection-help-sheet`, title `connection-help-sheet-title`) —
one app-level sheet that every "Show me how" opens. It holds the unprefixed card. The
app opens it by itself once per C64 and session to offer setup after the first
connection.

**Welcome overlay** (`welcome-overlay`) — the guided first-run surface for new
installs and for updated installs that never connected. The shared footer has Skip / Back / Next — buttons — `welcome-skip`,
`welcome-back`, `welcome-next` — each at least 44 px. On Connect your C64, the primary button reads Try again while
the app is looking for a device and Enter address while a found device awaits
selection. The header's `welcome-progress` reports the current step. On the
choices step, three equal cards are buttons —
`welcome-choice-c64`, `welcome-choice-sid-player`, `welcome-choice-demo` — each with a
title and one explanatory line. A background search may add `welcome-searching`, then a
found-device card with a wrapped name and a Use it button
(`welcome-use-discovered-device-<id>`); a password-protected device also exposes
`welcome-found-password-<id>` before Use it. On Connect your C64, connection help uses
the shared card controls with the `welcome` prefix. Enter address opens the inline
`welcome-address-form`, containing `welcome-address-input` and Connect button
`welcome-address-connect`; a rejected value adds the `welcome-address-error` message.
Status, body copy and Live View requirements are informational, not controls. When the
C64 answers, the overlay advances to Connected, then Next hands over to the tour. Skip
ends the welcome and leaves the app offline; it does not enter Demo Mode or start the
tour. Back behavior is defined by the current step.

On an updated install that never connected and already took or skipped the tour, the
overlay opens once on **Let's connect your C64** (`data-welcome-step="connect"`) with a two-step
counter and no greeting or choices. Back is disabled there, and Escape and the left soft
key do nothing, except that while the address form is open they close it. Connected
shows **Done** in place of Next; Done ends the welcome on Home without the tour. Skip
leaves the tour record unchanged.

Connect your C64 always offers **Enter address** (`welcome-enter-address`, while no C64 is listed and the form is
closed; with a C64 listed the footer button holds the address entry) and **Search this network**
(`welcome-search-network`, in `welcome-search-network-action` with its explanation
`welcome-search-network-explanation`; 44 px high, reachable and operable with the focus ring and OK). One
tap asks every address of the phone's own network once; while it runs the button stays in place with the focus,
reads "Waiting to search this network" until the running search has ended and then "Searching this network" and ignores taps (`welcome-search-network-running` is its screen-reader status), and
nothing asks the network when the step only opens. Where the app cannot ask the network (iOS, web) the button is not
shown. Both stay on the
step while the automatic search runs, after it stopped with an error and beside a found C64.

While nothing was found, Connect your C64 starts with the question "Is your C64 connected to your
home network?" (`welcome-network-question`): three buttons in one group, `welcome-network-cable`
("With a cable"), `welcome-network-wifi` ("With Wi-Fi") and `welcome-network-unsure` ("I'm not sure"),
each at least 44 px and `aria-pressed` for the chosen one. Choosing one shows its steps below
(`welcome-network-steps`; each step `welcome-network-step` is a reading stop that the keypad ring
stops on and scrolls into view, with no OK action), then the remote control steps of the help card. The
answer is kept while the automatic check runs and when a found C64 hides the question and it
returns. The question is absent while a found C64 is offered, and while the help card diagnoses that the
C64 or something at its address answered (remote control off, not a C64, password needed) or that the
phone is off the home network; it returns, with the answer kept, when the diagnosis changes back.

Opened by hand (`openWelcome({ mode: "manual" })`), the overlay starts on Connect your C64
(`data-welcome-step="connect"`) without a step counter. Its leaving button is **Close**
(`welcome-skip`); Close, Escape and the left soft key close it and change nothing: not the
connection, the start-up mode, the tour record, the welcome record or the page underneath.
There is no Back button on that first screen. While a C64 is connected it shows
`data-welcome-step="current"` instead of Connected: the connected C64's name as the title,
and the primary button **Connect another C64** (`welcome-next`). That opens
`data-welcome-step="another"`: a search for other C64s with found-device cards (the connected
one is not listed), **Search this network** (`welcome-search-network`, also when nothing else was found and while a search runs, then busy in place; not shown on iOS or web; it asks
every address of the phone's own network, once per tap, and `welcome-search-network-explanation` under it says so),
the primary button **Enter address** that opens the same address form, and Back
(`welcome-back`), which returns to the current C64. When a C64 connects there, the overlay
returns to `current` with the new one. An address typed there is checked first and saved as a new
device, never over the connected one; Nothing answered, a refused connection, a busy C64 and "not a C64" show in the status line
(`welcome-connect-result`) and change nothing; the typed address becomes the one the help card is about. The connected
C64 is never listed as another one, at any of its addresses. A C64 that connects while the wizard is open ends a
Demo Mode or SID Player start-up mode. Close also ends a search the wizard started, so no result or failure
of it is left to open a picker or the Demo Mode offer. Close, Back and a new address also cancel a check of a
typed address that is still running; a late answer saves and switches nothing. While SID Player is on, the
overlay opens on a short notice instead (`welcome-sid-player-gate`, title "SID Player is on") with the primary
button **Leave SID Player** (`welcome-next`), which turns SID Player off and shows the connect step, and Close, which
changes nothing. No search, check or address form is available before that. While the connect step is shown, the screen is kept on for at most ten minutes. Its background search for a C64 stops after 15 minutes in the foreground and starts again on the next touch or key press. Connect your C64 in Diagnostics
closes the Diagnostics sheet first.

**Other entries into connection help**

- Connect your C64 — button — `diagnostics-connect-c64` — at the top of Diagnostics, only while no
  real C64 is connected (below the problem card when there is one; alone otherwise); opens the
  connection wizard by hand. Tapping the status badge while offline opens Diagnostics, so the badge
  reaches it too; the switch device sheet opens only with two saved devices and carries no such button
- Connect your C64 in app search — action `action.connect-c64` — found by connect, setup, wizard,
  Wi-Fi, find, not working, cable; opens the connection wizard by hand
- Turn on file access, Turn on menu access, or Turn on file and menu access — button —
  `diagnostics-connection-help-setup` — at the top of Diagnostics, only while a real C64 is
  connected with that service switched off; the label names what it turns on
- Show how to fix — button — `health-check-how-to-fix-<probe>` — in a failed REST, FTP
  or TELNET row of the health check detail, in Diagnostics and in the device switcher
  (§5.2.1); opens the sheet at the matching situation
- Show me how — button — `connection-help-setup-hint` — in a panel
  (`connection-help-setup-hint-panel`, portaled to the page body) shown during the
  first automatic search while no device has ever connected; opens the sheet
- Show me how — toast action — on the "C64 not reachable" notice (§5.4)
- The badge explanation (`badge-explanation`) at the top of the device switcher is
  text, not a control

**Connection guard** (`connection-guard-dialog`) — asks before a config write that
could cut the app off (Web Remote Control Service set to Disabled, Network Password,
Host Name, or any item of Ethernet Settings or WiFi settings), from either Config
write path.

- Cancel — button — `connection-guard-cancel` — focused when the dialog opens; writes
  nothing. Closing the dialog in any other way also writes nothing
- Change anyway / Switch off anyway — button — `connection-guard-confirm` — writes the
  value

---

### 5.2.3 Switch to another C64 (`machine-switch-offer-dialog`)

Opens by itself when the selected C64 does not answer at startup, on resume or after a
manual check, and another saved C64 does answer with a different unique id, or with the same
unique id and a different hostname. A machine is named by unique id and hostname together, so
Stay and closing the question for one machine do not hide another machine that shares its
unique id. When the search also finds a C64 that is not saved, the question is not asked and
the search result picker lists every C64 found. It does not
open while the welcome is on screen, in SID Player, while a search runs, or while
playback or Live View is running, because switching stops both; it opens when they
stop. It closes without a choice when the selected C64 connects or the selection
changes. Code-verified against source; the R/I marks are omitted, as in §5.1.

- Stay — button — `machine-switch-offer-stay` — focused when the dialog opens; keeps the
  selected C64 unchanged and the question is not asked again for that machine. The choice
  is stored per saved device in localStorage, so it survives restarts, and it is dropped when
  that saved device is removed. Escape and closing the dialog in any other way only close it
  for now: nothing is stored and the question is not asked again until the app restarts
- Switch — button — `machine-switch-offer-switch` — selects the C64 that answered and
  connects to it

---

### 5.2.4 Connected to your C64 (`auto-connect-dialog`)

Opens when a search found exactly one C64 that needs no password, nobody has connected to a C64 before, and
Demo Mode or SID Player was not chosen on purpose. The app has already connected to that C64 and the dialog
shows which one it is (`auto-connect-device`). While the connection is being made the dialog is titled
"Connecting to your C64" and has no buttons, and Escape is ignored. After 15 s without a result it shows
Close (`auto-connect-close`), and Escape then does the same: it takes the C64 back as Not this one does.
The wizard shows no dialog until the connection ends. The device picker and the wizard's found list stay quiet while
this connection is made; the wizard's connect step makes the connection itself and shows the same dialog.
Code-verified against source; the R/I marks are omitted, as in §5.1.

- Use it — button — `auto-connect-use-it` — focused when the dialog opens (first in the DOM); keeps the C64.
  Escape and closing the dialog in any other way do the same
- Not this one — button — `auto-connect-not-this-one` — switches back to the saved device that was selected
  before, like any other device switch, and does not connect to that C64 by itself again in this session. Once the
  switch back is done, the entry of the C64 that was found is removed when this connection added it and it is not the
  selected one; an entry that existed before stays. A device the user selected since is left selected
- Close — button — `auto-connect-close` — only while the connection is still being made and 15 s have passed
  without a result; does what Not this one does

---

### 5.3 Add items (`add-items-sheet`)

Opened from Play → **Add items to playlist** (`add-items-to-playlist`, §4.2) and from
the Mount disk sheet's **Add disks** (`mount-sheet-add-disks`, §4.3). Code-verified
against source, **not yet enumerated on hardware** — the R/I marks are omitted, as in
§5.1.

The sheet has three stages: pick a source, browse or search it, confirm the selection.

**Source picker** — Local / C64U / HVSC / CommoServe — buttons — `import-option-*`
(`import-option-{local,c64u,hvsc,commoserve}`). HVSC and CommoServe appear only when
their feature flag and library state allow it. The Ultimate button is named after the connected
product (C64U, U64, U64E, U64E2 or U2; C64U when the product is unknown), and while no device is
connected it is disabled with the reason `import-option-c64u-unavailable` ("Needs a connected device").

**Header**

- Confirm — button — `add-items-confirm` — labelled by the caller ("Add to playlist",
  "Mount"); the compact header copy shortens an "Add to …" label to "Add", with the full label
  as its accessible name;
  disabled while nothing is selected or a confirm is already running. It is rendered
  **twice**: in the header on the compact profile (`showCompactHeaderConfirm`) and in
  the footer otherwise, so exactly one is on screen at a time

**Search and scope** (`[not shown for an archive source]`)

- Search / filter — text — `add-items-filter` — its accessible name follows the scope:
  "Filter this folder" or "Search the whole source"
- Scope (`add-items-search-scope`) `[only when the source can search past the current
folder]`:
  - This folder — button — `add-items-scope-folder` `[not on the compact profile]`
  - Everywhere — button — `add-items-scope-source` `[not on the compact profile]`
  - Scan — button — `add-items-deep-scan` `[only for a source that has to be walked
rather than one that answers as you type]` — runs the source-wide search
- Search reach — button (toggles between This folder and Everywhere, face shows the current
  reach) — `add-items-scope-toggle` `[compact profile only, while the filter holds text; on the
filter's own row, so the list keeps its height]`

**Browser** (`add-items-scroll`) — the folder listing, `ItemSelectionView`.

- Root — button — `navigate-root` — jumps to the source root; disabled at the root
- Up, Refresh — buttons — no testid; the pair either side of Root
- _On the compact profile the three are 44px icon buttons (Up, Root, Refresh, keeping those
  accessible names) on the same row as the path, and the browser takes the whole screen below
  the status bar._
- Entry row — `source-entry-row` — not a keypad stop itself: a folder row has two, its
  checkbox and its "Open <folder>" button, and a file row has one, its checkbox, which
  carries the selection. A tap anywhere else on a folder row opens it. Its expanded detail
  is `source-entry-detail`. A folder row's "Open <folder>" button fills the row's height,
  at least 44px
- Back (the keypad Back key, or Escape) — goes up one folder while the browser is below the source
  root, and closes the browser at the root. While a folder is loading it does neither
- Load more — button — `add-items-load-more` `[only while the source has more entries]`

**Archive source** (`ArchiveSelectionView`) — search-first rather than folder-first.

- About this archive — button — `archive-about-toggle` — opens the source and host; closed by
  default. The license sentence (`archive-legal-notice`) is small text at the top of the results
  (`archive-selection-results`), shown once a search has results; it is not a stop
- Search — button — `archive-search-button` — disabled until the composed query has at
  least one term and while a search is running. It sits in a bar pinned to the bottom of the
  scrolling body (`archive-search-bar`), beside a plain-language summary of the filled-in filters
  (`archive-filter-summary`), so it is on screen however far the form is scrolled. The raw query
  (`archive-query-preview`) appears only in developer mode. A finished search scrolls its results
  into view
- Select all (N) — button — `archive-select-all` `[only once there are results]`
- Clear selection — button — `archive-clear-selection` `[only once something is
selected]`
- Result row — `archive-result-row` — the checkbox in the row carries the selection; the
  row is its label, so a tap anywhere on it toggles the checkbox. The checkbox is the only
  keypad stop in the row

**Import progress** (`add-items-overlay` on Play, `add-disks-overlay` on Disks) — shown
while a confirmed selection is scanned and added. It is a modal dialog scope, so the
keypad ring holds only its one control while it is up; the page and the hidden tab bar
are out of reach.

- Cancel — button — no testid — stops the import. Escape and the device Back key do the
  same

### 5.4 Notifications (`app-toast`)

Notifications sit in a strip directly above the tab bar. The page area ends above that strip
(the Toaster reserves its height as `--app-toast-reserved-height`), so a notification never
covers a page control; dialogs and sheets draw over it. Only one notification is drawn at a time,
the newest. An error, or a notification with an action, that a newer one covers waits behind it
(errors first; up to two behind a notification that closes itself, one behind an error) and is drawn again when the newer one has gone; a covered notice without an action
is dropped. Errors stay until closed or used. Every other notification, with or without
an action, closes itself after the Notifications duration (4 to 10 s, default 6 s), plus 0.3 s per word beyond eight and
4 s for an action, at most 10 s; one with an action waits while the
Quick menu is open or while one of its buttons has focus. Each notification
is one `app-toast` (the container, not a control). Tapping its body does nothing; swiping it
sideways closes it. A notification carries at most one action. Code-verified against source and
`playwright/toastPlacement.spec.ts`, **not yet enumerated on hardware**.

- Details — button — `app-toast-details` — `[only on an error without its own action]` closes the
  notification and opens Diagnostics on the error log (§5.2)
- Close notification — icon button (44x44) — `app-toast-close` — closes the notification
  `[only on an error or a notification with an action; a notice without an action has no Close
button and is not a ring stop]`
- Retry (or another action, such as Save a local copy) — button — no testid, inside
  `app-toast-action` `[only on a notification raised with an action; it replaces Details]`. Each such
  notification closes itself when its action stops being valid: Undo when the queue is replaced,
  Save a local copy when the cached disk expires (10 minutes after it was cached), Connect when Demo Mode ends,
  Read them now when the ROM setting is switched on or the KERNAL and BASIC ROMs have been read, Show me how when the C64 answers again.
- Connect — button — `demo-found-connect`, inside `app-toast-action` — on the notice "Found your C64. Connect?",
  raised while Demo Mode is active when a search finds a C64. It is shown with notifications set to errors only
  and closes itself after the Notifications duration, or earlier when Demo Mode ends. One C64 that needs no new password is connected to directly; several, or one whose password
  is not saved, start the search that leaves Demo Mode and opens the picker or the password prompt. Each C64 is
  announced once per session, and nothing connects until Connect is pressed.

Keypad: notifications render outside the focus ring, so the ring does not move onto them. The
device Back key (and the keymap's Back binding) presses `app-toast-close` on the newest open
notification before doing anything else, unless a dialog or sheet is open, which takes Back
first. A notice that closes itself has no Close button, so Back leaves it alone. Details is reached by keypad through `*`, which opens Diagnostics directly. A
notification's action is reached through the Quick Menu (Menu key), which lists it as
"Notification: <action>" (`keypad-quick-menu-toast-action`) while that notification is the newest open one. For the Demo Mode notice that entry reads "Notification: Connect".

---

## 6. Known findings / limitations (as of last verification)

**Resolved on this branch:**

1. **Coarse grouping / "needless descending" (Home) — FIXED.** A
   `[data-section-label]` container is promoted to a focus group only when it is
   the innermost one, so an outer wrapper (e.g. `Quick Config`) no longer
   swallows a whole card; progression is page → card → control.
2. **Viewport follows focus — FIXED.** `focusRingElement` reserves scroll-margin
   for the fixed header (top) and the guidance bar + tab bar (bottom) so the
   focused control is always fully revealed.
3. **Device Switcher keypad path — ADDED.** Keypad `#` (and Menu → Quick Menu →
   Switch device) opens the device switcher, equivalent to long-pressing the
   status badge. (Still requires ≥2 saved devices to do anything.)

**Open:**

4. **Long-press census.** Long-press is used in exactly two places: the status
   badge (→ device switcher; now also keypad `#`) and the Diagnostics device line
   (long-press → connection _edit_; tap → _view_). The Diagnostics-line _edit_
   gesture still has no keypad equivalent.
5. **Hardware Back** reaches Capacitor, not the WebView. The app registers one
   Back listener for the whole app, which delivers the key to the page as an
   Escape keydown at the focused element (see §1).

---

## 7. How this inventory was verified

- Real device: Pixel 4 `9B081FFAZ001WX`, app foreground, connected to c64u.
- Keys injected as real OS key events via `adb shell input keyevent <code>`
  (the same codes the device is assumed to emit).
- Per-page CTA enumeration via the WebView DevTools (CDP): the active focus
  scope is scanned for interactive elements (role/label/testid/disabled/
  key-selected). Re-run this enumeration after UI changes to refresh §3/§4.
- Slider correctness cross-checked against the c64u firmware
  (`CPU Speed` read back as `4` after three keypad Right presses, then restored
  to `1`).
- Mechanical completeness by `npm run lint:reference-docs`, which fails when an
  interactive `data-testid` in `src/pages` or `src/components` is not mentioned here.
  Its `UNDOCUMENTED_BASELINE` is empty, so all 298 interactive testids currently have an
  entry. The check cannot judge keypad reachability: the sections marked as code-verified
  (§5.1, §5.2, §5.3, and the entries added with them elsewhere) carry no R/I marks and
  still need a device pass.

The Playlist **View all** title, close control and filter share the virtual list’s scroller and leave the viewport as rows scroll. Scroll to the top to edit the filter; Back closes the sheet from any row. The alphabet rail remains beside the rows and stays clear of the title and filter.

Radio shuffle uses the existing `station-queue-edited-dialog` with the title **Shuffle these radio tunes?**: `station-queue-keep` becomes **Shuffle radio tunes** and `station-queue-return` becomes **Cancel**. Both use the dialog focus ring; Back cancels without changing the queue.
