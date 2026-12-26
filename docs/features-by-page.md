# C64 Commander Feature Surface

## 1. Scope

This document defines the implemented UI-driven feature surface of C64 Commander.

- Source of truth: current code in `src/pages/`, `src/components/`, `src/hooks/`, and `src/lib/`.
- Scope: user-facing routes, global page-affecting surfaces, and routed auxiliary pages.
- This complements:
  - `docs/architecture.md`: runtime layers, data flow, and storage model
  - `docs/ux-interactions.md`: interaction inventory and historical coverage notes
  - `docs/code-coverage.md`: test and coverage strategy

This document favors implemented behavior over intended behavior. Where the code does not confirm behavior, the status is marked `uncertain`.

## 2. Page Inventory

| Page                 | Component                | Route                            | Responsibility                                                                                                   |
| -------------------- | ------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Home                 | `HomePage`               | `/`                              | Operational dashboard for machine control, quick config, drives, printer, SID, streams, and app config snapshots |
| Play                 | `PlayFilesPage`          | `/play`                          | Build playlists from Local/C64U/HVSC, control playback, and manage HVSC lifecycle                                |
| Disks                | `DisksPage`              | `/disks`                         | Drive control, disk library management, and mount/eject workflows                                                |
| Config               | `ConfigBrowserPage`      | `/config`                        | Browse and edit full C64U configuration categories and items                                                     |
| Settings             | `SettingsPage`           | `/settings`                      | Connection, diagnostics, app behavior, archive settings, and device-safety tuning                                |
| Open Source Licenses | `OpenSourceLicensesPage` | `/settings/open-source-licenses` | Render bundled third-party notices                                                                               |
| Docs                 | `DocsPage`               | `/docs`                          | Static in-app usage guidance and external reference links                                                        |
| Coverage Probe       | `CoverageProbePage`      | `/__coverage__`                  | Test-only probe route; available only when coverage probes are enabled                                           |
| Not Found            | `NotFound`               | `*`                              | Catch-all fallback for unknown routes                                                                            |
| Music Player         | `MusicPlayerPage`        | Unrouted                         | Legacy SID/HVSC player component; not mounted by `src/App.tsx`                                                   |
| Remote Input         | `RemoteInputSheet`       | Shared sheet (no route)          | Joystick/keyboard relay to the real device; independently mounted by Home and Play, not a routed page            |

## 3. Page Feature Specifications

### Home

#### Page Overview

Operational dashboard. Combines machine actions, high-value config shortcuts, per-device drive/printer/SID/stream control, and app-stored config snapshots.

#### UI Feature Inventory

| Feature                                             | UI Element                                                                                                                                                            | User Action                                                                       | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Internal Wiring                                                                                                                                                                                            |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| View system summary                                 | System info strip                                                                                                                                                     | Tap card                                                                          | Expands/collapses app/device/build metadata                                                                                                                                                                                                                                                                                                                                                                                                                     | `SystemInfo` -> `useC64Connection` + `getBuildInfo`                                                                                                                                                        |
| Enter Game Mode _(flag `remote_input_enabled`)_     | Quick action card **Game Mode** (`home-machine-inline-openGameMode`), first in the grid                                                                               | Tap                                                                               | Starts the remembered Watch/Listen feeds and opens the Remote Input sheet in Game Mode. Disabled while disconnected                                                                                                                                                                                                                                                                                                                                             | `MachineControls` -> `HomePage` -> `startGameMode()` -> `avMirrorSession` + the Game Mode request bus -> `RemoteInputSheet`                                                                                |
| Run machine actions                                 | Quick action cards, in ring order: Game Mode, Menu, Pause/Resume, Remote Input, Save REU, Save RAM, Load RAM, Reset, Reboot, Reboot (Clr Mem), Power Cycle, Power Off | Tap                                                                               | Uses REST for primary reboot and shared busy-state orchestration for the remaining machine actions. All extra Telnet-only actions render inline as quick action cards (no overflow menu). Power Cycle and Reboot (Clr Mem) are Telnet-only, hidden by default, and gated by `home_telnet_power_cycle_enabled` and `home_telnet_clear_ram_reboot_enabled` respectively                                                                                           | `MachineControls` -> `HomePage` -> `deviceControl` / `useC64MachineControl` / `useTelnetActions` -> `c64api` + Telnet                                                                                      |
| Save/load RAM and REU images                        | `Save RAM`, `Load RAM`, `Save REU`                                                                                                                                    | Tap                                                                               | Uses folder-backed RAM snapshots plus filesystem-backed REU snapshots. `Load RAM` now includes REU entries with `Load into REU` and `Preload on Startup` actions                                                                                                                                                                                                                                                                                                | `MachineControls` -> `ramOperations` / snapshot store / REU workflow -> memory REST endpoints + FTP + Telnet                                                                                               |
| Select RAM dump folder                              | RAM Dump Folder card                                                                                                                                                  | Tap `Change Folder`                                                               | Persists target SAF folder for later RAM dumps                                                                                                                                                                                                                                                                                                                                                                                                                  | `HomePage` -> `useHomeActions.handleSelectRamDumpFolder` -> native folder picker + `ramDumpFolderStore`                                                                                                    |
| Adjust quick config                                 | CPU/video/joystick/LED controls                                                                                                                                       | Change slider/select/checkbox                                                     | Applies config change immediately and marks app config dirty                                                                                                                                                                                                                                                                                                                                                                                                    | `HomePage` -> shared config actions -> `c64api.setConfigValue` / batch update -> `/v1/configs/...`                                                                                                         |
| Manage home drives                                  | Drive cards                                                                                                                                                           | Toggle, select bus/type, tap path, reset                                          | Updates drive config and mounts via REST. The Telnet shortcut footer (drive A reset, drive B turn on, Soft IEC turn on/reset/set dir) is hidden by default and gated by `home_telnet_drive_actions_enabled`                                                                                                                                                                                                                                                     | `DriveManager` -> shared config actions / `getC64API().mountDrive` / `useTelnetActions` -> config + drive endpoints + Telnet                                                                               |
| Manage printer                                      | Printer card                                                                                                                                                          | Toggle, change bus/config, reset                                                  | Updates printer emulation settings via REST. The Telnet shortcut footer (turn on, flush/eject, reset) is hidden by default and gated by `home_telnet_printer_actions_enabled`                                                                                                                                                                                                                                                                                   | `PrinterManager` -> shared config actions / `useTelnetActions` -> `/v1/configs/...` + Telnet                                                                                                               |
| Manage SID mixer                                    | SID cards                                                                                                                                                             | Toggle enablement, move sliders, change UltiSID profile, reset                    | Updates SID socket/address/audio mixer items; reset sends silence sequence then restores                                                                                                                                                                                                                                                                                                                                                                        | `AudioMixer` -> shared config actions / `silenceSidTargets` -> config endpoints + machine writes                                                                                                           |
| Manage streams                                      | Stream rows                                                                                                                                                           | Start/Stop/Edit endpoint                                                          | Starts or stops configured UDP streams; validates endpoint edits. **Live View precedence:** while the shared A/V mirror session is receiving the VIC (video) or Audio feed, that row goes read-only with a "Live View" badge + note (`home-stream-liveview-badge/note-*`); the user's target resumes control when Live View stops.                                                                                                                              | `StreamStatus` -> `useStreamData` + `useAvMirror` -> stream config writes + `/v1/streams/*`                                                                                                                |
| Mirror device audio _(flag `audio_mirror_enabled`)_ | **Live View** card Audio toggle (`av-audio-toggle`) beneath the quick actions                                                                                         | Tap `Listen` / `Listening`                                                        | Receives the device UDP audio stream and plays it in-app via the single app-wide A/V mirror session (a live dot signals it is running). User-visible and non-developer, **off by default** until the phone stream receiver ships; only mounted when `deviceCapabilities.supportsStreaming` is true                                                                                                                                                              | `HomePage` -> `LiveViewCard` -> `AvMirrorControls` -> `useAvMirror(avMirrorSession)` -> `AudioMirrorController` (StreamReceiver + AudioMirrorPlayer) -> stream start/stop (`/v1/streams/*`)                |
| Mirror device video _(flag `video_mirror_enabled`)_ | **Live View** card Video toggle (`av-video-toggle`) + preview that opens full screen (`live-view-full-screen-open`)                                                   | Tap `Watch` / `Watching`; tap the picture for full screen, Close or Back to leave | Decodes the device VIC UDP stream (shared session) and renders it to a 384×272 canvas (GPU integer-scaled, `image-rendering: pixelated`), showing fps. The full-screen view (`live-view-full-screen`) zooms and pans like Game Mode, turns the picture with the phone, and sends nothing to the C64. User-visible and non-developer, **off by default** until the phone stream receiver ships; only mounted when `deviceCapabilities.supportsStreaming` is true | `HomePage` -> `LiveViewCard` -> `AvMirrorControls`/`AvMirrorPreview` -> `useAvMirror`/`useAvMirrorCanvas` -> `VideoMirrorController` (StreamReceiver + `vicDecode`) -> stream start/stop (`/v1/streams/*`) |
| Choose Ethernet or Wi-Fi for the streams            | `Connection for streams and Live View` in the Streams card (`home-stream-connection`), `Connection for Live View` in Settings, Play and disk                          | Select                                                                            | One setting for the whole app: Automatic (default), Ethernet or Wi-Fi, plus the options of the Wi-Fi streams. Applies to a running Live View at once. The badge `av-mirror-link` names the link in use                                                                                                                                                                                                                                                          |
| Take a screenshot of the C64                        | **Photo** in the quick actions, camera button of the Live View card, of the full-screen view and of Game Mode, **Screenshot** in the Remote Input controls menu       | Tap                                                                               | With Live View running, uses the frame on screen at the tap; else `GET /v1/machine:screenshot`, or a frame of a short video stream. Saves the PNG (enlarged four times) to the gallery without a question (Android 9 and older ask where; the web downloads it) and shows a thumbnail with **Share**; the thumbnail opens the larger picture. A keypad gets the larger picture directly                                                                         |
| Manage device/app configs                           | Config action cards                                                                                                                                                   | Save/load/reset flash; save/load/revert/manage app configs                        | Flash save/load/reset and app config save/load/revert/manage are always available. The advanced Telnet-backed `Save (file)`, `Load (file)`, and `Clear Flash` cards are hidden by default and gated by `home_telnet_config_actions_enabled`                                                                                                                                                                                                                     | `useC64MachineControl` + `useAppConfigState` -> flash endpoints + app config store                                                                                                                         |

#### Internal Wiring

- Home-wide writes are funneled through shared config actions from `ConfigActionsContext`, then through `useC64Connection` queries/mutations and `c64api`.
- Home machine actions now centralize Menu, Reboot, Reboot (Clr Mem), and Power Cycle in `src/lib/deviceControl/deviceControl.ts`; primary reboot stays REST-only, power cycle stays Telnet-only, and concurrent actions are blocked by page task state plus the Telnet in-flight guard for remaining Telnet-only flows.
- Drive, printer, SID, and stream widgets mix optimistic UI, query invalidation, and explicit refetches; device state and UI can diverge briefly.
- App config snapshots are local-only. Device flash save/load/reset is separate from app snapshot save/load/manage, and REU snapshots are stored as native files with lightweight metadata in app storage.

#### Existing Test Coverage

| Feature                                                   | Test Type         | Test File                                                                               | Coverage |
| --------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------- | -------- |
| Machine controls, streams, drive/printer/SID interactions | Playwright        | `playwright/homeInteractivity.spec.ts`                                                  | Full     |
| App config save/load/manage                               | Playwright        | `playwright/homeConfigManagement.spec.ts`                                               | Full     |
| RAM dump folder, RAM actions, and REU workflows           | Playwright + Unit | `playwright/homeRamDumpFolder.spec.ts`, `tests/unit/pages/HomePage.ramActions.test.tsx` | Partial  |
| Basic home rendering                                      | Playwright + Unit | `playwright/ui.spec.ts`, `tests/unit/pages/HomePage.test.tsx`                           | Partial  |
| Connection/diagnostics header surfaces used on Home       | Playwright        | `playwright/homeDiagnosticsOverlay.spec.ts`, `playwright/demoMode.spec.ts`              | Partial  |

#### Observed Risk Areas

- Machine-task serialization is page-local; external device actions can still race UI assumptions.
- RAM save/load moves full-memory images through SAF/native bridges, and REU save/restore adds a staged FTP plus Telnet workflow with long-running progress state.
- Home mixes many independent config categories; partial fetch or invalidation lag can leave cards temporarily stale.
- Drive path/status summaries rely on both config and drive-status queries.

#### Known or Suspected Bugs

- Button active-state regressions are historically significant; guarded by `registerGlobalButtonInteractionModel` and `playwright/buttonHighlightProof.spec.ts`.
- RAM restore hard-fails on wrong image size; permission loss on saved SAF folders produces operational failures until the folder is re-selected.
- Drive/path/status cards can briefly drift from device state until explicit refetch completes.

#### Testability Assessment

| Feature Class      | Features                                                                  |
| ------------------ | ------------------------------------------------------------------------- |
| Deterministic      | System info, app-config dialogs, most quick-config selectors              |
| Timing-sensitive   | Stream start/stop feedback, machine-task busy state, drive/status refresh |
| Hardware-dependent | Machine controls, RAM operations, drive/printer/SID/stream actions        |
| State-sensitive    | Flash save/load/reset, app-config revert/load, drive/path summaries       |

#### Required Tests

| Done | Feature          | UI Element                | Test Name                      | Test Steps                                       | Test Assertions                                                |
| ---- | ---------------- | ------------------------- | ------------------------------ | ------------------------------------------------ | -------------------------------------------------------------- |
| [ ]  | Machine controls | Quick action cards        | Home machine actions serialize | Open Home; tap Pause then Resume/Reset           | Busy state gates taps; correct toast/state refresh             |
| [ ]  | RAM ops          | RAM buttons + folder card | Home RAM dump and restore      | Set folder; save RAM; load valid dump            | Folder persists; save succeeds; restore triggers expected flow |
| [ ]  | Drive/SID/stream | Drive, SID, stream cards  | Home device widgets update     | Change drive/path, SID slider, stream start/stop | Writes persist; status refreshes; errors surface               |
| [ ]  | App configs      | Config action cards       | Home app-config lifecycle      | Save snapshot; modify config; load/revert/manage | Snapshot persists locally; dirty state changes correctly       |

### Play

#### Page Overview

Playlist and playback surface. Supports Local, C64U, and HVSC sources, mixed-source playlists, transport control, duration metadata, and HVSC install/ingest status.

#### UI Feature Inventory

| Feature                         | UI Element                     | User Action                                                                         | Behavior                                                                                                 | Internal Wiring                                                                                          |
| ------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Choose source                   | Add items dialog interstitial  | Tap `Local`, `C64U`, or `HVSC`                                                      | Opens source-scoped browser; local can invoke picker and optionally auto-confirm selected root           | `ItemSelectionDialog` -> source locations from local/FTP/HVSC adapters                                   |
| Browse source scope             | Source browser                 | Root, Up, Refresh, filter, open folder, toggle item checkbox                        | Lists source entries and collects selected files/folders within source root                              | `useSourceNavigator` -> source adapter `listEntries` / `listFilesRecursive`                              |
| Import to playlist              | Add to playlist + scan overlay | Confirm selection                                                                   | Recursively enumerates files, builds playlist items, discovers songlengths files, updates playlist state | `createAddFileSelectionsHandler` -> local/HVSC runtime file builders -> playlist state                   |
| Control playback                | Transport buttons              | Play/Stop, Pause/Resume, Prev/Next                                                  | Starts runner, pauses machine, resumes, advances playlist, or stops playback                             | `usePlaybackController` -> `playbackRouter.executePlayPlan` -> REST runner endpoints and drive endpoints |
| Track progress and auto-advance | Progress bar and counters      | Observe during playback                                                             | Updates elapsed/remaining/playlist totals and advances when due time is reached                          | `PlaybackClock` + auto-advance guard + `syncPlaybackTimeline` + background execution plugin              |
| Control volume and mute         | Volume slider + mute button    | Drag or tap                                                                         | Updates enabled SID volume items; mute/unmute preserves prior values                                     | `useVolumeOverride` -> config batch writes to Audio Mixer                                                |
| Set default duration            | Duration slider/input          | Adjust                                                                              | Changes fallback duration used for songs lacking metadata                                                | `PlayFilesPage` local state -> passed into `usePlaybackController`                                       |
| Apply songlengths metadata      | Songlengths card               | Pick/change file                                                                    | Stores songlengths file, parses entries, and applies durations to matching playlist items                | `useSonglengths` -> local file/native picker -> songlength parsing                                       |
| Select SID tune                 | Tune dialog                    | Open and pick a tune within the SID                                                 | Rebuilds request with selected `songNr` and restarts current item                                        | `PlaybackSettingsPanel` -> `handleSongSelection` -> replay through controller                            |
| Manage playlist                 | Playlist list                  | Filter by type, select all/deselect all, remove selected, clear, view all, play row | Renders grouped list with source icons and details-only item menu; no per-row edit actions               | `PlaylistPanel` + `SelectableActionList` + `usePlaylistListItems`                                        |
| Persist playlist/session        | Page lifecycle                 | Navigate/reload/background                                                          | Restores playlist and active session from repository/local/session storage                               | `usePlaybackPersistence` -> playlist repository + storage                                                |
| Manage HVSC lifecycle           | HVSC card                      | Download, Ingest, Stop, Reset status                                                | Downloads archive, extracts/indexes, surfaces progress, cancellation, and summary state                  | `useHvscLibrary` -> HVSC service/native bridge                                                           |

#### Internal Wiring

- Source import is shared across Local/C64U/HVSC via `ItemSelectionDialog` and source adapters; only the data source changes.
- Playback uses `buildPlayPlan`/`executePlayPlan`:
  - SID/MOD/PRG/CRT -> runner REST endpoints
  - disk images -> drive mount endpoints plus autostart injection or DMA first-PRG load
- Ultimate SID duration propagation is best-effort: FTP fetch + SSL upload when duration exists, otherwise direct `/v1/runners:sidplay`.
- Playback completion is duration-driven, not device-state-driven. Lock/background recovery depends on JS reconciliation plus `BackgroundExecution.setDueAtMs()` on native. When repeat is off and the playlist reaches its final item, the app ends its local playback guard without issuing an additional device stop/reset command.
- Playlist persistence is split: item list in repository/local storage, current playback session in session storage.

#### Existing Test Coverage

| Feature                                        | Test Type                   | Test File                                                                                                                                                                                                                        | Coverage |
| ---------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Source selection, browsing, import             | Playwright + Unit           | `playwright/playback.spec.ts`, `playwright/playback.part2.spec.ts`, `playwright/itemSelection.spec.ts`, `tests/unit/components/ItemSelectionDialog.test.tsx`                                                                     | Full     |
| Transport, progress, auto-advance, persistence | Playwright + Unit + Maestro | `playwright/playback.spec.ts`, `tests/unit/playFiles/usePlaybackController.test.tsx`, `tests/unit/playFiles/usePlaybackPersistence.test.tsx`, `.maestro/edge-auto-advance-lock.yaml`, `.maestro/smoke-background-execution.yaml` | Full     |
| Volume and mute                                | Playwright + Unit + Maestro | `playwright/playback.spec.ts`, `playwright/playback.part2.spec.ts`, `tests/unit/playFiles/volumeMuteRace.test.ts`, `.maestro/edge-volume-mute-race.yaml`                                                                         | Full     |
| Playlist filtering, selection, view-all        | Playwright + Unit           | `playwright/playback.spec.ts`, `playwright/playlistControls.spec.ts`, `tests/unit/components/SelectableActionList.test.tsx`                                                                                                      | Full     |
| HVSC download/ingest/browse/failure handling   | Playwright + Unit + Maestro | `playwright/hvsc.spec.ts`, `tests/unit/playFiles/useHvscLibrary.test.tsx`, `tests/unit/hvsc/*.test.ts`, `.maestro/smoke-hvsc.yaml`, `.maestro/edge-hvsc-ingest-lifecycle.yaml`                                                   | Full     |

#### Observed Risk Areas

- Auto-advance depends on local timing and resume reconciliation; there is no authoritative runner-finished endpoint in the current REST surface.
- Mixed-source playlists can lose local file access when SAF permissions or runtime file handles expire.
- Pause/resume mutates both machine state and audio-mixer state, creating multi-request race windows.
- Volume preview writes are intentionally coalesced and rate-limited by the persisted preview interval setting to avoid request storms during fast drags.
- Disk playback mixes mount/reset/autostart behavior into playlist transitions.
- HVSC actions are long-running and stateful across app sessions.

#### Known or Suspected Bugs

- Automatic next-track behavior remains a regression hotspot; guard logic, single-flight play starts, and lock-screen watchdogs exist specifically to prevent cascades and double-skips.
- Background playback under screen lock is OEM/power-policy sensitive; mitigated by `BackgroundExecution` but not fully device-deterministic.
- Volume control and mute/unmute are regression-prone; dedicated race tests exist for slider/mute ordering and pause/resume restoration.
- HVSC download, 7z extraction, ingestion, and low-RAM failure paths are first-class failure modes with explicit test flows.
- Historical button-highlight regressions also affect playback transport and reshuffle controls.

#### Testability Assessment

| Feature Class      | Features                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| Deterministic      | Playlist filtering, view-all rendering, source chooser, songlength parsing                               |
| Timing-sensitive   | Play/stop/pause, auto-advance, lock-screen recovery, reshuffle                                           |
| Hardware-dependent | Real playback, FTP-backed C64U browsing, HVSC install/ingest on native, background execution             |
| State-sensitive    | Mixed-source playlist restore, local permission reuse, volume/mute snapshots, repeat/shuffle transitions |

#### Required Tests

| Done | Feature        | UI Element               | Test Name                       | Test Steps                                      | Test Assertions                                             |
| ---- | -------------- | ------------------------ | ------------------------------- | ----------------------------------------------- | ----------------------------------------------------------- |
| [ ]  | Source import  | Source chooser + browser | Play imports source items       | Open chooser; browse Local/C64U/HVSC; add items | Correct items added with source metadata                    |
| [ ]  | Transport      | Playback controls        | Play transport and auto-advance | Start item; pause/resume; wait due time         | Runner starts/stops; clock updates; next item advances once |
| [ ]  | Volume/mute    | Slider + mute button     | Play volume state restore       | Change volume; mute/unmute; pause/resume        | Prior levels restore; no race-induced drift                 |
| [ ]  | HVSC lifecycle | HVSC card                | Play HVSC install lifecycle     | Download; ingest; cancel/reset as allowed       | Progress/status updates; failure and reset paths surface    |

### Remote Input

#### Page Overview

Not a routed page: a shared sheet/modal (`RemoteInputSheet`) mounted independently by both Home (`MachineControls` quick-action tile) and Play (button shown while an item is actively playing). Each mount point owns its own `useState` open flag and instantiates its own `<RemoteInputSheet>`, so Home's and Play's sheets are two independent component instances, not a shared singleton. Provides two mutually exclusive output modes - Joystick (analog/D-pad/swipe relay + FIRE/autofire) and Keys (on-screen C64 keyboard) - against the real device over `POST /v1/machine:input`, with a KERNAL-keyboard-buffer fallback when that endpoint is unsupported.

Status: implemented and HIL-verified on real c64u/u64 hardware (2026-07-06); see Known/Suspected Bugs and the hardening session report below for exact findings.

#### Entry Points

| Entry point         | Component                                                         | Trigger                                                                                                        |
| ------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Home quick action   | `MachineControls` -> `HomePage` (`remoteInputSheetOpen` state)    | Tap the "Input" tile in Quick actions                                                                          |
| Play transport      | `PlayFilesPage` (`remoteInputSheetOpen` state)                    | Tap "Remote Input" button, shown only while a playlist item is actively playing                                |
| Home Game Mode tile | `MachineControls` -> `startGameMode()`                            | Tap "Game", in the first band of Quick actions; starts the remembered Watch/Listen and opens the sheet to play |
| Play Game Mode      | `PlayFilesPage` -> `startGameMode()`                              | Tap "Game Mode"; leads the row for a `prg`/`crt`/`disk` item, follows Remote Input for a `sid`/`mod` one       |
| `0` key             | `useFocusNavigation` shortcuts -> `App` -> `startGameMode()`      | Anywhere outside a text field or an open overlay; navigates to Home first where no sheet is mounted            |
| Quick Menu          | `KeypadQuickMenu` -> `startGameMode()`                            | Menu key -> "Game Mode"                                                                                        |
| Game launch         | `usePlaybackController` -> `PlayFilesPage.handleUserLaunchedItem` | A user-initiated `prg`/`crt`/`disk` launch that succeeded, with the sheet closed and the setting on            |

Both entry points render their own `RemoteInputSheet`; because each instance owns a fresh `useRemoteInputSession`, held-input state does not carry over between opening from Home vs. Play (only size/port/movement-style preferences persist, via `localStorage`). The module-level `activeInputRelease` registry still coordinates safety releases across instances (e.g. on a saved-device switch).

#### UI Feature Inventory

| Feature                                                                       | UI Element                                                                                                                               | User Action                                                                                    | Behavior                                                                                                                                                                                                                                                                            | Internal Wiring                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Switch output mode                                                            | Joystick / Keys toggle buttons                                                                                                           | Tap                                                                                            | Calls `session.setOutputMode`, which first `releaseAll()`s the outgoing mode's held inputs (device-side) before switching                                                                                                                                                           | `RemoteInputSheet` -> `useRemoteInputSession.setOutputMode`                                                                                                                                                         |
| Stick joystick                                                                | Draggable stick zone                                                                                                                     | Pointer down/move/up                                                                           | Computes 8-way direction from drag vector via `resolveDragDirections`; diffs against last-sent held set                                                                                                                                                                             | `VirtualJoystick` -> `resolveDragDirections` -> `session.setHeldJoystickInputs`                                                                                                                                     |
| D-Pad joystick                                                                | 4 discrete direction buttons                                                                                                             | Pointer down/up per button                                                                     | Direct press/release per button, no drag math                                                                                                                                                                                                                                       | `VirtualDPad` -> `session.setHeldJoystickInputs`                                                                                                                                                                    |
| Swipe joystick                                                                | Same zone as Stick, drag-from-touchdown                                                                                                  | Pointer down/move/up                                                                           | Direction computed relative to the touch-DOWN point (not center), unlike Stick                                                                                                                                                                                                      | `SwipePad` -> `session.setHeldJoystickInputs`                                                                                                                                                                       |
| FIRE + autofire                                                               | FIRE button, Autofire toggle + rate slider                                                                                               | Hold FIRE; toggle/adjust autofire                                                              | Autofire duty-cycles FIRE on a dedicated interval, independent of the coalesce window, so it survives a concurrent drag move                                                                                                                                                        | `VirtualJoystick` -> `session.setAutofireEnabled/RateHz`                                                                                                                                                            |
| Port switch                                                                   | Port 1/2 toggle                                                                                                                          | Tap                                                                                            | Releases held inputs on the OLD port immediately (bypasses coalesce) before switching                                                                                                                                                                                               | `VirtualJoystick` -> `session.setPort`                                                                                                                                                                              |
| Control size                                                                  | Size stepper (S..XXL)                                                                                                                    | Tap +/-                                                                                        | Scales joystick/FIRE geometry; persisted via `saveRemoteInputControlSize`                                                                                                                                                                                                           | `RemoteInputSheet` -> `remoteInputControlScale`                                                                                                                                                                     |
| Game mode                                                                     | "Game mode" / "Exit" button (Joystick tab only, full tier only)                                                                          | Tap                                                                                            | Edge-anchored, maximized, no-look layout; strips mode toggle, quick-keys bar, size stepper, and Release All/Close footer (HARD13 accessibility - deliberate, tested)                                                                                                                | `RemoteInputSheet` immersive state                                                                                                                                                                                  |
| On-screen keyboard                                                            | `TypeKeyboard` deck/expanded layout                                                                                                      | Tap/hold keys                                                                                  | Declarative layout resolved from measured container size (`resolveKeyboardProfile`), independent of the app-wide Settings display-profile setting                                                                                                                                   | `TypeKeyboard` -> `useKeyboardHoldDispatch` -> `session.setHeldKeyboardInputs`                                                                                                                                      |
| Modifier keys (SHIFT/CTRL/C=)                                                 | Modifier buttons                                                                                                                         | Tap (one-shot latch) or hold (chord)                                                           | Bare tap latches for the next key then auto-clears; hold-while-chording releases with the modifier's own release; SHIFT LOCK is independent/persistent                                                                                                                              | `useKeyboardHoldDispatch`                                                                                                                                                                                           |
| Quick keys bar                                                                | Always-visible RUN/STOP, CTRL, SPACE, RETURN, f1-f8, cursor keys                                                                         | Tap/hold                                                                                       | Rides alongside the Joystick tab for one-tap keyboard access without leaving joystick control                                                                                                                                                                                       | `QuickKeysBar`                                                                                                                                                                                                      |
| Kernal-fallback typing                                                        | Keys tab on kernal-fallback tier                                                                                                         | Tap character keys                                                                             | Injects characters via the C64 KERNAL keyboard buffer ($0277/$00C6) instead of `machine:input`; RUN/STOP and RESTORE are disabled (no fallback equivalent)                                                                                                                          | `kernalFallbackInjector`                                                                                                                                                                                            |
| Panic release                                                                 | "Release All" button (footer, hidden in Game mode)                                                                                       | Tap                                                                                            | Immediate (non-coalesced) `release_all` device call plus full local state reset, including stopping autofire                                                                                                                                                                        | `session.releaseAll`                                                                                                                                                                                                |
| Physical key input                                                            | Hardware D-pad/keypad while the sheet has focus                                                                                          | Physical key press                                                                             | Maps Android `KEYCODE_DPAD_*`/arrows to semantic joystick actions via `resolveInputProfile`/`resolveSemanticAction`                                                                                                                                                                 | `RemoteInputSheet` `onKeyDown`/`onKeyUp` -> `dpadActionToJoystickInputs`/`t9KeyToJoystickInputs`                                                                                                                    |
| A/V mirror controls _(flags `audio_mirror_enabled` / `video_mirror_enabled`)_ | Audio/Video toggles pinned in the sheet chrome (`remote-input-mirror-controls`, `av-audio-toggle`/`av-video-toggle`)                     | Tap Listen / Watch                                                                             | Hear/see the machine while driving it, sharing the single app-wide A/V mirror session with Home's Live View (no second stream). Shown when a mirror flag is on and the device advertises streaming                                                                                  | `RemoteInputSheet` -> `AvMirrorControls` -> `useAvMirror(avMirrorSession)`                                                                                                                                          |
| Immersive screen mirror _(flag `video_mirror_enabled`)_                       | Maximised zoom/pan surface above the input controls (`av-mirror-immersive`) with zoom/fit/follow/adjust controls and a draggable minimap | Pinch/drag/double-tap on the picture; on-screen ＋/−/⤢/◎ buttons; physical keys in Adjust mode | Full-width, native-aspect mirror for keypad-driven devices (e.g. Keypad handset): GPU-scaled zoom 1×–8×, clamped pan, smart activity-follow, and a colour-coded **view-lock mode** so a physical key is never ambiguously "drive the C64" vs "adjust the view" (06-av-mirror-ux §7) | `RemoteInputSheet` (game mode) -> `AvMirrorImmersive` -> `useMirrorViewport` (`mirrorViewport`/`motionTracker`) + `AvMirrorMinimap`; physical keys route to viewport ops in Adjust mode, else to the existing relay |
| Connection indicator                                                          | Wifi/WifiOff icon + "Reconnecting..." label in the header                                                                                | Passive                                                                                        | Reflects `session.connectionStatus` ("sending"/"idle"/"error"); only clears back to connected on the NEXT successful send - see Known/Suspected Bugs                                                                                                                                | `RemoteInputSheet` header                                                                                                                                                                                           |

#### Capability Model

- `useRemoteInputCapabilityTier` probes `/v1/machine:input` once per device/session and resolves one of three tiers: `full` (200 - U64-family with `machine:input` support), `kernal-fallback` (404/405/501/unsupported-family - Type mode only, via KERNAL buffer injection), `auth-required` (403 - distinct hint, since the fallback injection needs the same password the probe already failed without).
- Only definitive firmware answers are cached; transient/auth states are not, so a later retry (e.g. after entering a password) can upgrade the tier without a full remount.
- `RemoteInputSheet` auto-switches `outputMode` away from `"joystick"` to `"type"` if the tier resolves to joystick-unavailable while the Joystick tab is active - the in-sheet "joystick unavailable" hint (`VirtualJoystick`'s own paragraph, single location as of 2026-07-06) is consequently only visible for at most one transient render, not a steady-state condition a user is likely to see.
- Game mode is only offered on the `full` tier (`joystickAvailable`); it cannot be entered from a joystick-unavailable state, but a mid-session tier downgrade while already in Game mode is a documented, HIL-tested-safe edge case (Exit Game Mode + hardware Back both fully release input even then).

#### Internal Wiring

- `useRemoteInputSession` is the single hook owning all wire traffic: a held-set-diffing architecture (Set of currently-held joystick/keyboard inputs, diffed against `lastSentHeldSetRef`) coalesces rapid changes into a `COALESCE_WINDOW_MS` (40ms) batched `POST /v1/machine:input`, with a 0ms leading-edge fast path for keyboard taps and a dedicated 10ms autofire coalesce window.
- A `sendGenerationRef` counter ensures an immediate safety-critical send (Release All, port swap, mode switch) can never be overtaken by a still-in-flight coalesced send that would re-assert an input the user just cleared.
- `runSerializedMachineInput` (JS-side) plus `serializeMachineInputRequest` (native-request-lane, single in-flight slot) together guarantee the app never has two `machine:input` calls in flight, matching the Ultimate firmware's single-threaded network task; the lane is deliberately exempt from the shared bulk-REST circuit breaker/backoff/cooldown so heavy polling elsewhere can never starve it below its throughput floor.
- A batch of typed characters (letters, digits, symbols, space, with or without Shift) that gets no answer within the request timeout is sent once more, with a WARN; the only risk is a character that appears twice. It is not sent again after a release-all, a port swap or another failed batch, after Remote Input closed, or when newer input is already waiting behind it. RETURN, INST/DEL, CLR/HOME, cursor and function keys, CTRL and C= chords, RUN/STOP and RESTORE are never sent twice, because a second delivery would run a BASIC line again or act again. Any other batch-send failure drop-coalesces (does not retry) local held-set state, and - if the failed batch could have left something asserted on the device - fires one recovery `release_all` call. That recovery call is best-effort: if IT also fails (e.g. a transient network blip), nothing currently retries it (see Known/Suspected Bugs).
- Visibility-change and unmount handlers, plus the module-level `activeInputRelease` registry (invoked before a saved-device switch retargets the API), are the safety nets backing the "never leave input stuck" requirement; all were HIL-verified working (Android Back/Home/lock, sheet close mid-hold, device switch) in the 2026-07-06 session.

#### Existing Test Coverage

| Feature                                                                                                                                    | Test Type                 | Test File                                                                                                                                                                 | Coverage                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session state machine (coalesce, generation guards, autofire, releaseAll, port/mode switch)                                                | Unit                      | `tests/unit/hooks/useRemoteInputSession.test.tsx`, `.chaos.test.tsx`, `.keyLatency.test.tsx`                                                                              | Full - the chaos suite specifically covers the races this session tried and failed to reproduce concurrently via adb (two-touch port-switch-while-held, movement-style-switch-while-held) |
| Capability tier resolution/caching                                                                                                         | Unit                      | `tests/unit/hooks/useRemoteInputCapabilityTier.test.tsx`, `tests/unit/lib/remoteInput/capabilityTier.test.ts`                                                             | Full                                                                                                                                                                                      |
| Sheet composition, mode/game-mode/tier gating, physical key routing                                                                        | Unit                      | `tests/unit/components/remoteInput/RemoteInputSheet.test.tsx`                                                                                                             | Full                                                                                                                                                                                      |
| Joystick/D-Pad/Swipe/keyboard/quick-keys components                                                                                        | Unit                      | `VirtualJoystick.test.tsx`, `VirtualDPad.test.tsx`, `SwipePad.test.tsx`, `CursorPad.test.tsx`, `KeyHoldButton.test.tsx`, `TypeKeyboard.test.tsx`, `QuickKeysBar.test.tsx` | Full                                                                                                                                                                                      |
| Held-set diffing, kernal-fallback encoding/injection, throttle/lane serialization, autofire, drag-direction math                           | Unit                      | `tests/unit/lib/remoteInput/*.test.ts` (14 files)                                                                                                                         | Full                                                                                                                                                                                      |
| Kernal-fallback typing on real hardware, keypad reachability, key-press latency                                                            | Playwright                | `playwright/remoteInputFallbackTyping.spec.ts`, `remoteInputKeypadReachability.spec.ts`, `remoteInputKeyPressLatency.spec.ts`                                             | Partial (targeted scenarios, not full feature)                                                                                                                                            |
| Real hardware HIL (joystick relay, autofire timing, kernal-fallback injection, capability fallback, Play integration, safety-net releases) | Manual HIL (this session) | `docs/plans/hardening/<session>/hil-remote-input-review.md`                                                                                                               | First-pass, not yet automated                                                                                                                                                             |
| Maestro                                                                                                                                    | -                         | none                                                                                                                                                                      | Gap: no native-device smoke/edge coverage for Remote Input exists yet                                                                                                                     |

#### Observed Risk Areas

- Two independent `RemoteInputSheet` instances (Home, Play) each with their own session state; no cross-instance held-input visibility beyond the shared `activeInputRelease` safety-net registry.
- `session.connectionStatus` only flips from `"error"` back to connected on the NEXT successful send; there is no independent periodic health probe, so it can visually strand at "Reconnecting..." indefinitely if the user stops interacting (see bug below).
- Real HVSC background metadata hydration (unrelated feature) can starve the JS main thread severely enough to make Remote Input's network calls appear to fail/time out even though the device itself is fully healthy - a whole-app risk that happens to manifest most visibly here because this is the most latency-sensitive REST consumer.
- Concurrent multi-touch gesture combinations (e.g. port switch while a direction is physically held) cannot be reliably reproduced via `adb shell input` (single virtual pointer); that coverage lives entirely in the unit chaos suite, not HIL.
- Game mode intentionally strips all chrome including Release All; safety depends entirely on Exit Game Mode and the hardware Back button both being wired to release-on-exit, which is not visually obvious from the stripped-down UI itself.

#### Known or Suspected Bugs

- **[FIXED 2026-07-06]** Duplicate "joystick unavailable" hint text: `RemoteInputSheet` rendered its own copy of the hint alongside `VirtualJoystick`'s own copy. Consolidated into `VirtualJoystick` alone (the only location that stays correct across `immersive`); low real-world impact since the auto-switch-to-Keys effect makes the underlying state near-transient. Regression coverage: existing `VirtualJoystick.test.tsx` hint test; no dedicated sheet-level test is possible because the sheet never settles in the affected state.
- **[NOT A BUG - verified deliberate]** Game mode hides the Release All button entirely (`showFooterActions = !(immersive && outputMode === "joystick")`). Initially miscategorized as a bug in this session; a pre-existing test (`"game mode hides the mode toggle and quick-keys bar, keeping only joystick controls"`) proves this is intentional HARD13 no-look-play accessibility behavior, with Exit Game Mode and hardware Back confirmed (HIL) to still fully release input. Left unchanged.
- **[ROOT-CAUSED AND FIXED 2026-07-06, in HVSC not Remote Input]** Opening/using Remote Input during HVSC metadata hydration showed a false, non-recovering "Reconnecting..." status and unresponsive UI for minutes, with an `F3` key confirmed physically stuck held on real u64 hardware after a `release_all` recovery attempt itself failed with no retry. Root cause: `hydrateHvscMetadata` saved a full snapshot (O(song-count) folder rebuild + disk write) every 8-song chunk, an O(songs²) blowup for a real ~60k-song library that pegged the JS thread. See `hvscMetadataHydrator.ts`/`hvscService.ts`/`hvscBrowseIndexStore.ts` fixes and memory `hvsc-hydration-starved-remote-input.md`.
- Not independently re-verified this session, carried from an earlier hardening pass: a lead-F5 "won't-fix" gap where a typed character still sitting in the 40ms coalesce window at the moment `releaseAll()` runs (e.g. a mode switch) is dropped rather than flushed first; requires two taps on different controls within 40ms, accepted as negligible risk against touching the safety-critical clearing path.

#### Testability Assessment

| Feature Class      | Features                                                                                                                                                                                                        |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deterministic      | Capability tier resolution, held-set diffing, coalesce/generation-guard logic, kernal-fallback encoding, autofire duty-cycle math - all covered by the existing unit suite, including its dedicated chaos tests |
| Timing-sensitive   | Coalesce window batching, autofire interval, connection-status recovery, port/mode-switch release ordering                                                                                                      |
| Hardware-dependent | Actual `machine:input` wire delivery/latency, kernal-fallback KERNAL-buffer injection correctness, real capability-tier probing per firmware, Play-page playback interaction                                    |
| State-sensitive    | Game mode entry/exit mid-tier-downgrade, device-switch safety release, Home vs. Play independent session instances                                                                                              |

#### Required Tests

| Done | Feature                             | UI Element                                | Test Name                                                | Test Steps                                                                         | Test Assertions                                                           |
| ---- | ----------------------------------- | ----------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [x]  | Joystick relay                      | Stick/D-Pad/Swipe/FIRE/autofire           | Real-hardware joystick relay HIL                         | Hold each movement style + FIRE/autofire on real u64                               | Correct press/release payloads, no stuck input after release (2026-07-06) |
| [x]  | Keys relay                          | On-screen keyboard, quick-keys, modifiers | Real-hardware keyboard relay HIL                         | Type characters, chord/latch SHIFT, use quick-keys                                 | Correct chords, one-shot latch/SHIFT LOCK behave as designed              |
| [x]  | Capability fallback                 | Joystick tab disabled state               | Kernal-fallback HIL on c64u (fw lacking `machine:input`) | Confirm tier resolves `kernal-fallback`, Type mode still injects via KERNAL buffer | Injection works; RUN/STOP and RESTORE correctly disabled                  |
| [x]  | Play integration                    | Play "Remote Input" button                | Play page + Remote Input HIL                             | Start playback; open Remote Input; hold direction/FIRE; close sheet mid-hold       | Playback state coherent throughout; no stuck input after close            |
| [ ]  | Automated capability/HIL regression | -                                         | Maestro smoke for Remote Input                           | Open from Home and Play, exercise both tabs, Release All                           | First native-device automated coverage (currently a gap)                  |
| [ ]  | Connection-status recovery          | Header Wifi/Reconnecting indicator        | Independent health-probe recovery                        | Force a transient send failure with no further user input                          | Status eventually clears without requiring a new user-initiated send      |

### Disks

#### Page Overview

Drive-management and disk-library surface. Supports physical drives A/B, Soft IEC, disk imports from Local/C64U, grouping, rotation, mount/eject, and library cleanup.

#### UI Feature Inventory

| Feature                                                | UI Element                                                          | User Action                                                                                | Behavior                                                                                                                                                                                                                                                                                              | Internal Wiring                                                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inspect drive state                                    | Drive cards                                                         | View card/status                                                                           | Shows enabled state, bus/type, mounted image/path, and formatted DOS status                                                                                                                                                                                                                           | `HomeDiskManager` -> `useC64Drives` + `useC64ConfigItems`                                                                                                      |
| Mount/eject disk                                       | Drive header action, mount dialogs                                  | Tap mount/eject, choose drive                                                              | Mounts selected disk or clears drive                                                                                                                                                                                                                                                                  | `HomeDiskManager` -> `mountDiskToDrive` / `c64api.unmountDrive`                                                                                                |
| Power or reset drives                                  | Drive buttons                                                       | Toggle power, tap reset                                                                    | Sends drive power/reset request and refreshes drive query                                                                                                                                                                                                                                             | `HomeDiskManager` -> `c64api.driveOn/driveOff/resetDrive`                                                                                                      |
| Update drive config                                    | Bus/type/default-path selectors                                     | Change value                                                                               | Persists drive config and invalidates config/drive queries                                                                                                                                                                                                                                            | `HomeDiskManager` -> `c64api.setConfigValue`                                                                                                                   |
| Add disks to library                                   | Add disks dialog                                                    | Choose Local or C64U, browse, confirm                                                      | Recursively scans selected folders/files and stores normalized `DiskEntry` records                                                                                                                                                                                                                    | `ItemSelectionDialog` -> local/FTP source adapters -> `useDiskLibrary.addDisks`                                                                                |
| Filter/manage library                                  | List, filter, select all, view all                                  | Filter text, bulk select/remove                                                            | Uses persisted disk library with query-backed tree/list rendering                                                                                                                                                                                                                                     | `useDiskLibrary` + `SelectableActionList`                                                                                                                      |
| Edit disk metadata                                     | Item menu + dialogs                                                 | Set group, rename, remove                                                                  | Updates local disk entry metadata or deletes entry; mounted disks are ejected before delete when possible                                                                                                                                                                                             | `useDiskLibrary.updateDiskGroup/updateDiskName/removeDisk`                                                                                                     |
| Rotate grouped disks                                   | Prev/Next drive buttons                                             | Tap rotate                                                                                 | Mounts previous or next disk within same group                                                                                                                                                                                                                                                        | `HomeDiskManager.handleRotate` -> `handleMountDisk`                                                                                                            |
| Manage Soft IEC path                                   | Soft IEC directory picker                                           | Select C64U directory                                                                      | Updates `Default Path`; only C64U source is accepted                                                                                                                                                                                                                                                  | `HomeDiskManager` -> `handleSoftIecDirectorySelect` -> `c64api.setConfigValue`                                                                                 |
| Create blank disk _(flag `new_disk_enabled`)_          | `New disk` header button (`new-disk-open`) + New disk dialog        | Tap `New disk`; pick Type/File name/Disk label/Tracks/Storage folder; tap `Create & mount` | Creates a formatted blank D64/D71/D81/DNP image on the device, adds it to the library, and mounts it to drive A. Behind `new_disk_enabled` (experimental, default off). Tracks field appears for D64/DNP only                                                                                         | `HomeDiskManager` -> `NewDiskDialog` -> `buildCreateDiskPlan` (`lib/disks/createDisk`) -> `c64api.createDisk` -> `useDiskLibrary.addDisks` + `handleMountDisk` |
| Explore disk contents _(flag `disk_explorer_enabled`)_ | Per-disk `Open (Disk Explorer)…` menu action + Disk contents dialog | Open action; tap `Run`, `Load`, or `Mount & Load` on an entry                              | Reads the disk directory in-app and launches a single program via DMA (`Run`/`Load`) or mounts the whole image then loads the entry (`Mount & Load`), instead of only mounting the disk. Behind `disk_explorer_enabled` (experimental, default off); action shown only for `.d64/.d71/.d81/.dnp` rows | `HomeDiskManager` -> `useDiskExplorer` -> `listDirectory` (`lib/disks/diskImage`) + `runDiskEntry`/`mountAndLoadEntry` (`lib/playback/diskLaunch`) -> `c64api` |

#### Internal Wiring

- Disk library is local app state persisted per device id through `diskStore`; runtime `File` handles are transient.
- Mount behavior is source-dependent:
  - C64U disk -> `/v1/drives/{drive}:mount?image=...`
  - Local disk -> read blob via SAF/runtime file -> upload mount endpoint
- Drive-card state merges device query results, optimistic overrides, and disk-library metadata.
- Soft IEC is configured through config items, not through the same mount endpoints as physical drives.

#### Existing Test Coverage

| Feature                                        | Test Type  | Test File                                                                                                          | Coverage |
| ---------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------ | -------- |
| Mount/eject, rotate, grouping, library actions | Playwright | `playwright/diskManagement.spec.ts`, `playwright/navigationBoundaries.spec.ts`                                     | Full     |
| Disk import/browse failure handling            | Playwright | `playwright/diskManagement.spec.ts`                                                                                | Full     |
| Disk mount service and library persistence     | Unit       | `tests/unit/diskMount.test.ts`, `tests/unit/hooks/useDiskLibrary.test.ts`, `tests/unit/disks/diskGrouping.test.ts` | Full     |
| Disk-page render/layout                        | Playwright | `playwright/ui.spec.ts`                                                                                            | Partial  |
| Maestro/mobile disk coverage                   | Maestro    | `Status: uncertain`                                                                                                | None     |

#### Observed Risk Areas

- UI uses optimistic mounted-drive overrides; failed or delayed refetch can temporarily misstate mounted state.
- Local-disk mounting depends on SAF/runtime file availability after import.
- Multi-disk rotation depends on consistent group metadata and current mounted-disk resolution.
- Soft IEC combines config writes and drive refreshes; error handling differs from physical-drive mount flows.

#### Known or Suspected Bugs

- Disk mount synchronization can drift when optimistic mounted state and drive query state disagree.
- Removing a mounted disk is best-effort: the delete flow first ejects mounted drives, then drops the library row.
- FTP listing failures and login failures are explicit failure modes and remain operational hotspots for C64U imports.

#### Testability Assessment

| Feature Class      | Features                                                               |
| ------------------ | ---------------------------------------------------------------------- |
| Deterministic      | Library filtering, rename/group dialogs, bulk selection                |
| Timing-sensitive   | Mount/eject feedback, drive reset/power refresh, grouped rotation      |
| Hardware-dependent | Real drive mount/eject, C64U browse, Soft IEC path selection           |
| State-sensitive    | Mounted-state resolution, group rotation order, local permission reuse |

#### Required Tests

| Done | Feature        | UI Element                  | Test Name                         | Test Steps                                | Test Assertions                                     |
| ---- | -------------- | --------------------------- | --------------------------------- | ----------------------------------------- | --------------------------------------------------- |
| [ ]  | Disk import    | Add disks dialog            | Disks import to library           | Add Local/C64U disks; confirm selection   | Entries persist with expected names/groups          |
| [ ]  | Mount/eject    | Drive cards + mount actions | Disks mount and eject             | Mount disk to drive; eject it             | Mounted state/path update; eject clears state       |
| [ ]  | Group rotation | Prev/Next buttons           | Disks rotate grouped media        | Create group; mount one; rotate next/prev | Correct sibling mounts in stable order              |
| [ ]  | Mounted delete | Item menu + remove          | Disks delete mounted entry safely | Remove mounted disk entry                 | UI attempts eject first; row removed or error shown |

### Config

#### Page Overview

Full configuration browser. Exposes all categories returned by the device and applies edits immediately.

#### UI Feature Inventory

| Feature                       | UI Element                       | User Action             | Behavior                                                           | Internal Wiring                                                  |
| ----------------------------- | -------------------------------- | ----------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| Search categories             | Search input                     | Type                    | Filters category names client-side                                 | `ConfigBrowserPage` local state over `useC64Categories`          |
| Open category                 | Category accordion header        | Tap                     | Lazily fetches category payload and renders rows                   | `CategorySection` -> `useC64Category`                            |
| Edit config item              | `ConfigItemRow` controls         | Change value            | Immediately writes updated value to device                         | `useC64SetConfig` -> `c64api.setConfigValue`                     |
| Refresh category              | `Refresh` button                 | Tap                     | Re-fetches current category                                        | `CategorySection` -> `refetch()`                                 |
| Reset audio mixer             | `Reset` in Audio Mixer category  | Tap                     | Writes reset values for mixer rows                                 | `CategorySection.resetAudioMixer` -> batch config update         |
| Solo SID output               | `Solo` switch per SID volume row | Toggle                  | Temporarily mutes other SID outputs and restores prior state later | `soloReducer` + `buildSoloRoutingUpdates` -> batch config update |
| Sync clock                    | `Sync clock` in Clock Settings   | Tap                     | Writes current clock-related values to device                      | `CategorySection.handleSyncClock`                                |
| Respect DHCP read-only fields | Ethernet/WiFi rows               | View while DHCP enabled | Static IP/netmask/gateway/DNS rows become read-only                | `CategorySection` local row-state logic                          |

#### Internal Wiring

- Category list is fetched once through `useC64Categories`; individual categories are fetched only when opened.
- Standard edits use `useC64SetConfig`; audio-mixer multi-row changes use `useC64UpdateConfigBatch`.
- Audio-mixer solo stores a session snapshot in `sessionStorage` and attempts restoration on unmount/re-entry.
- Config changes mark app-config dirty state through `updateHasChanges(runtimeBaseUrl, true)`.

#### Existing Test Coverage

| Feature                                      | Test Type         | Test File                                                              | Coverage |
| -------------------------------------------- | ----------------- | ---------------------------------------------------------------------- | -------- |
| Category rendering and config widget editing | Playwright + Unit | `playwright/ui.spec.ts`, `tests/unit/pages/ConfigBrowserPage.test.tsx` | Full     |
| Editing regressions                          | Playwright        | `playwright/configEditingBehavior.spec.ts`                             | Full     |
| Audio mixer solo                             | Playwright + Unit | `playwright/solo.spec.ts`, `tests/unit/audioMixerSolo.test.ts`         | Full     |
| Clock/audio mixer group actions              | Playwright        | `playwright/ui.spec.ts`, `playwright/navigationBoundaries.spec.ts`     | Partial  |

#### Observed Risk Areas

- Each edit writes immediately; there is no page-level transaction or batch save for general config edits.
- Category contents are device-driven and heterogeneous, so row widget behavior depends on device payload shape.
- Audio-mixer solo performs multiple writes and state restoration across navigation.

#### Known or Suspected Bugs

- No confirmed active defect from code inspection.
- Historical documentation terminology about generic “reset category” is broader than the current implementation; current UI exposes category-level actions only for Audio Mixer and Clock Settings.

#### Testability Assessment

| Feature Class      | Features                                                   |
| ------------------ | ---------------------------------------------------------- |
| Deterministic      | Category search, category open/close, DHCP read-only rules |
| Timing-sensitive   | Audio-mixer solo restore, refresh-after-write behavior     |
| Hardware-dependent | All actual config writes and clock sync                    |
| State-sensitive    | Dirty-state marking, audio-mixer solo snapshot/restore     |

#### Required Tests

| Done | Feature             | UI Element                | Test Name                  | Test Steps                                | Test Assertions                                      |
| ---- | ------------------- | ------------------------- | -------------------------- | ----------------------------------------- | ---------------------------------------------------- |
| [ ]  | Category browse     | Search + accordion        | Config search and open     | Search category; open matching section    | Filter is client-side; opened rows render correctly  |
| [ ]  | Config write        | Config row control        | Config immediate write     | Change select/slider/checkbox/text value  | Device write fires once; UI reflects persisted value |
| [ ]  | Audio mixer actions | Solo switch + Reset       | Config audio mixer actions | Solo one SID; unsolo; reset mixer         | Other channels mute/restore; reset applies defaults  |
| [ ]  | Clock/DHCP rules    | Clock sync + network rows | Config special-case rules  | Tap clock sync; inspect DHCP-enabled rows | Sync writes occur; static IP rows remain read-only   |

### Settings

#### Page Overview

App-level control plane. Configures saved devices, diagnostics, UI theme, preference persistence, feature flags, and device-safety behavior.

#### UI Feature Inventory

| Feature                                                                                     | UI Element                                                                                                                                                                                                                      | User Action                      | Behavior                                                                                                                                                                                                                                                                                                                                                                    | Internal Wiring                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Switch theme                                                                                | Appearance card                                                                                                                                                                                                                 | Tap Light/Dark/System            | Updates theme immediately                                                                                                                                                                                                                                                                                                                                                   | `SettingsPage` -> `ThemeProvider.setTheme`                                                                                                                                                                   |
| Select saved device                                                                         | Saved devices list                                                                                                                                                                                                              | Tap device row                   | Switches the selected device immediately from saved metadata, updates the editor fields, and starts `/v1/info` verification                                                                                                                                                                                                                                                 | saved-device store + `useSavedDeviceSwitching`                                                                                                                                                               |
| Add or delete saved device                                                                  | Icon-only add / delete buttons in Connection card                                                                                                                                                                               | Tap                              | Creates or removes saved devices while preserving per-device host, ports, and password state, and warns before deleting referenced items                                                                                                                                                                                                                                    | saved-device store + secure storage                                                                                                                                                                          |
| Save selected device                                                                        | Device name/host/port/password inputs + `Save & Connect`                                                                                                                                                                        | Edit and tap                     | Persists the selected device definition, restores product-derived automatic names when the name is blank, updates runtime routing, verifies the current target, and shows the result toast                                                                                                                                                                                  | saved-device store + secure storage + `useC64Connection.updateConfig` + `useSavedDeviceSwitching`                                                                                                            |
| Retry discovery                                                                             | Refresh button                                                                                                                                                                                                                  | Tap                              | Re-runs device discovery without changing stored config                                                                                                                                                                                                                                                                                                                     | `discoverConnection("manual")`                                                                                                                                                                               |
| Toggle automatic demo mode                                                                  | Checkboxes in Connection and Config cards                                                                                                                                                                                       | Toggle                           | Persists whether demo mode is offered automatically when probes fail                                                                                                                                                                                                                                                                                                        | `saveAutomaticDemoModeEnabled`                                                                                                                                                                               |
| Open diagnostics                                                                            | `Diagnostics` button or app-bar activity indicator                                                                                                                                                                              | Tap                              | Opens diagnostics dialog on the requested tab for health, current-device details, activity, and secondary actions                                                                                                                                                                                                                                                           | diagnostics overlay store + dialog state                                                                                                                                                                     |
| Quick switch saved device                                                                   | App-bar activity indicator                                                                                                                                                                                                      | Long press                       | Opens a compact `Switch device` picker with name-first rows, passive concurrent health checks for every saved device, per-row expandable probe detail, 10s auto-refresh while open, and immediate switching from saved metadata                                                                                                                                             | saved-device store + `useSavedDeviceSwitching` + passive saved-device health polling + badge long-press interaction                                                                                          |
| Filter/share/clear diagnostics                                                              | Diagnostics dialog                                                                                                                                                                                                              | Type, share, clear               | Filters logs/traces/actions/errors, exports a timestamped per-tab ZIP or Share All bundle, or clears local stores                                                                                                                                                                                                                                                           | `getLogs/getTraceEvents` + `shareDiagnosticsZip/shareAllDiagnosticsZip` + `clearLogs/clearTraceEvents`                                                                                                       |
| Enable debug logging and SAF diagnostics                                                    | Diagnostics section                                                                                                                                                                                                             | Toggle or tap tools              | Persists debug logging; on Android can enumerate persisted SAF URIs                                                                                                                                                                                                                                                                                                         | app settings + native folder picker diagnostics                                                                                                                                                              |
| Transfer settings                                                                           | Export/Import buttons                                                                                                                                                                                                           | Tap or choose file               | Exports or imports non-sensitive settings JSON                                                                                                                                                                                                                                                                                                                              | `settingsTransfer.exportSettingsJson/importSettingsJson`                                                                                                                                                     |
| Tune play/disk prefs                                                                        | List preview limit, disk autostart mode                                                                                                                                                                                         | Edit/select                      | Persists list preview limit and disk DMA vs KERNAL autostart preference                                                                                                                                                                                                                                                                                                     | `useListPreviewLimit` + `saveDiskAutostartMode`                                                                                                                                                              |
| Tune device safety                                                                          | Safety mode select + advanced fields                                                                                                                                                                                            | Change mode or numeric overrides | Persists FTP pacing/cache/backoff/circuit-breaker limits; REST mutation scheduling stays internal; relaxed mode requires confirm dialog                                                                                                                                                                                                                                     | `deviceSafetySettings` store                                                                                                                                                                                 |
| Search inside disk images _(flag `in_image_search_enabled`)_                                | `Search inside disk images` checkbox (`settings-search-inside-disks`) in the Play and disk card                                                                                                                                 | Toggle                           | Persists whether media search also matches the programs inside `.d64/.d71/.d81` images, not just their filenames. Behind `in_image_search_enabled` (experimental, default off; depends on Disk Explorer)                                                                                                                                                                    | `SettingsPage` -> `saveSearchInsideDisks` (persisted app setting)                                                                                                                                            |
| Tune launch safety / boot menu _(flag `launch_safety_enabled`)_                             | Play and disk card: `Answer cartridge boot menu after reset` checkbox (`settings-boot-menu-answer`) + `Menu key` select (`settings-boot-menu-key`) + `Boot settle (ms)` input (`settings-boot-settle`, both shown when checked) | Toggle / select / edit           | Persists whether, after a Mount & Load reset, the app presses a key to answer a cartridge boot menu (configurable key + settle delay). The primary Launch Safety behavior — parking the configured cartridge around direct-memory launches so a freezer cartridge can't hijack a Run/Load — is automatic and invisible. Behind `launch_safety_enabled` (stable, default on) | `SettingsPage` -> `saveBootMenuAnswerEnabled` / `saveBootMenuKey` / `saveBootSettleMs`; consumed by `lib/playback/launchSafety.ts` (`withCartridgeParked`, `bootSettle`) via `diskLaunch` / `playbackRouter` |
| Set mirror stream ports _(flags `audio_mirror_enabled` / `video_mirror_enabled`)_           | Play and disk card: `Video stream port` / `Audio stream port` inputs (`settings-stream-video-port` / `settings-stream-audio-port`)                                                                                              | Edit                             | Persists the UDP ports the device streams Audio/Video Mirror to (defaults 11000 / 11001). Shown when `audio_mirror_enabled` or `video_mirror_enabled`                                                                                                                                                                                                                       | `SettingsPage` -> `saveStreamVideoPort` / `saveStreamAudioPort` (persisted app settings)                                                                                                                     |
| Set the connection of the streams _(flags `audio_mirror_enabled` / `video_mirror_enabled`)_ | Play and disk card: `Connection for Live View` (`settings-stream-link`) and the Wi-Fi options (`settings-stream-wifi-*`)                                                                                                        | Select/toggle                    | Persists the link choice and the options of the Wi-Fi streams. The options are hidden while Ethernet is chosen                                                                                                                                                                                                                                                              |
| Enable developer mode                                                                       | About card                                                                                                                                                                                                                      | Tap 7 times in 3s                | Enables developer-only controls                                                                                                                                                                                                                                                                                                                                             | `developerModeStore`                                                                                                                                                                                         |
| Open licenses                                                                               | About card button                                                                                                                                                                                                               | Tap                              | Navigates to bundled notices route                                                                                                                                                                                                                                                                                                                                          | `navigate("/settings/open-source-licenses")`                                                                                                                                                                 |

#### Internal Wiring

- Connection settings are now per saved device. Selecting a device projects local metadata into runtime config first, then verifies with `/v1/info`.
- Diagnostics dialog is local-app data only: logs, traces, and action summaries come from structured logging and tracing stores.
- Most settings are local persistence only (`localStorage`, `sessionStorage`, secure storage); they do not touch the C64U until another page uses them.
- Device safety settings directly affect request throttling, FTP concurrency, cooldown, and retry behavior used across REST/FTP flows.
- The `Automatic Demo Mode` control is intentionally duplicated in two sections and writes the same persisted setting.
- Saved-device switching invalidates only the active route's essential queries after verification instead of refetching the full config tree.

#### Existing Test Coverage

| Feature                                         | Test Type                   | Test File                                                                                                                                                                                                                                                                       | Coverage |
| ----------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Saved-device selection and connection editing   | Unit                        | `tests/unit/pages/SettingsPage.test.tsx`, `tests/unit/components/diagnostics/DiagnosticsDialog.savedDeviceSwitch.test.tsx`                                                                                                                                                      | Partial  |
| Diagnostics dialog/share/clear                  | Playwright + Maestro + Unit | `playwright/settingsDiagnostics.spec.ts`, `playwright/homeDiagnosticsOverlay.spec.ts`, `.maestro/ios-diagnostics-export.yaml`, `tests/unit/components/diagnostics/DiagnosticsDialog.test.tsx`, `tests/unit/components/diagnostics/DiagnosticsDialog.savedDeviceSwitch.test.tsx` | Full     |
| Settings transfer and safety/config persistence | Unit + Maestro              | `tests/unit/config/settingsTransfer.test.ts`, `tests/unit/config/deviceSafetySettings.test.ts`, `.maestro/ios-config-persistence.yaml`, `.maestro/ios-secure-storage-persist.yaml`                                                                                              | Partial  |

#### Observed Risk Areas

- Connection save success depends on follow-up discovery, not just persistence.
- Diagnostics export depends on platform share/filesystem capabilities.
- Device-safety overrides can materially change request behavior across the whole app.
- Duplicate Automatic Demo Mode controls can create UX confusion even though they share storage.

#### Known or Suspected Bugs

- No confirmed active defect from code inspection.
- Relaxed safety mode is intentionally high-risk and guarded by confirmation; misuse can destabilize hardware interactions.

#### Testability Assessment

| Feature Class      | Features                                                                  |
| ------------------ | ------------------------------------------------------------------------- |
| Deterministic      | Theme switch, most local preference edits, About/developer tap            |
| Timing-sensitive   | Save & Connect, diagnostics activity badges, settings import side effects |
| Hardware-dependent | Discovery/probe outcomes, SAF diagnostics on Android                      |
| State-sensitive    | Demo mode, feature flags, device-safety overrides, imported settings      |

#### Required Tests

| Done | Feature           | UI Element                     | Test Name                      | Test Steps                                           | Test Assertions                                             |
| ---- | ----------------- | ------------------------------ | ------------------------------ | ---------------------------------------------------- | ----------------------------------------------------------- |
| [ ]  | Connection save   | Host/password + Save & Connect | Settings save and discover     | Edit creds; save/connect; retry discovery            | Config persists; runtime target updates; result toast shown |
| [ ]  | Diagnostics       | Diagnostics dialog             | Settings diagnostics lifecycle | Open dialog; filter; export/share; clear             | Filter works; export triggers; stores clear                 |
| [ ]  | Local persistence | Transfer + theme               | Settings persistence controls  | Toggle theme/demo; export/import settings            | Values persist; imports apply expected fields               |
| [ ]  | Safety mode       | Safety controls                | Settings relaxed mode confirm  | Choose Relaxed; confirm/cancel; edit advanced fields | Confirm gate appears; values persist only after accept      |

### Docs

#### Page Overview

Static usage guide implemented as hardcoded accordion sections plus external reference links.

#### UI Feature Inventory

| Feature                 | UI Element          | User Action        | Behavior                                                    | Internal Wiring                             |
| ----------------------- | ------------------- | ------------------ | ----------------------------------------------------------- | ------------------------------------------- |
| Read in-app guides      | Accordion cards     | Tap section header | Expands/collapses static copy for setup and workflow topics | `DocsPage` local `isOpen` state per section |
| Open external resources | External links card | Tap link           | Opens external documentation in new tab/window              | plain anchor tags                           |

#### Internal Wiring

- Content is static JSX in `DocsPage`; it is not generated from live feature state.
- External links are direct `target="_blank"` anchors.

#### Existing Test Coverage

| Feature                            | Test Type  | Test File                          | Coverage |
| ---------------------------------- | ---------- | ---------------------------------- | -------- |
| Page render and basic availability | Playwright | `playwright/ui.spec.ts`            | Partial  |
| Route accessibility                | Playwright | `playwright/accessibility.spec.ts` | Partial  |

#### Observed Risk Areas

- Docs can drift from implemented behavior because the page is static.
- External links are outside app control.

#### Known or Suspected Bugs

- Documentation drift is a standing risk; this page is not implementation-bound.

#### Testability Assessment

| Feature Class      | Features                                      |
| ------------------ | --------------------------------------------- |
| Deterministic      | Accordion expansion, static content rendering |
| Timing-sensitive   | None significant                              |
| Hardware-dependent | None                                          |
| State-sensitive    | None significant                              |

#### Required Tests

| Done | Feature       | UI Element          | Test Name               | Test Steps              | Test Assertions                                |
| ---- | ------------- | ------------------- | ----------------------- | ----------------------- | ---------------------------------------------- |
| [ ]  | Static guides | Accordion cards     | Docs accordion behavior | Open/close each section | Copy renders; toggle state behaves predictably |
| [ ]  | External refs | External links card | Docs external links     | Tap each external link  | Correct target URLs/open behavior              |

### Open Source Licenses

#### Page Overview

Bundled notices viewer for `THIRD_PARTY_NOTICES.md`.

#### UI Feature Inventory

| Feature              | UI Element                   | User Action | Behavior                                                                     | Internal Wiring                                                                        |
| -------------------- | ---------------------------- | ----------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Load bundled notices | Full-screen licenses overlay | Open route  | Fetches bundled markdown and parses headings, lists, and markdown-table rows | `OpenSourceLicensesPage` -> `fetch(BASE_URL + THIRD_PARTY_NOTICES.md)` -> local parser |
| Close licenses view  | Close button                 | Tap         | Returns to Settings                                                          | `navigate("/settings")`                                                                |

#### Internal Wiring

- Fetch is client-side and uncached (`cache: "no-store"`).
- Parser is custom; it supports headings, paragraphs, lists, and simple markdown tables.

#### Existing Test Coverage

| Feature            | Test Type  | Test File           | Coverage |
| ------------------ | ---------- | ------------------- | -------- |
| Route availability | Playwright | `Status: uncertain` | None     |

#### Observed Risk Areas

- Fetch or parse failures surface a plain error message rather than a structured fallback UI.
- Large notice files rely on custom markdown parsing rather than a mature renderer.

#### Known or Suspected Bugs

- Status: uncertain.

#### Testability Assessment

| Feature Class      | Features                     |
| ------------------ | ---------------------------- |
| Deterministic      | Overlay render, close action |
| Timing-sensitive   | Initial fetch                |
| Hardware-dependent | None                         |
| State-sensitive    | None significant             |

#### Required Tests

| Done | Feature       | UI Element       | Test Name                          | Test Steps               | Test Assertions                                |
| ---- | ------------- | ---------------- | ---------------------------------- | ------------------------ | ---------------------------------------------- |
| [ ]  | Notice render | Licenses overlay | Licenses page loads notices        | Open route from Settings | Markdown content renders headings/lists/tables |
| [ ]  | Close flow    | Close button     | Licenses close returns to Settings | Tap Close                | Navigates back to Settings route               |

### Coverage Probe

#### Page Overview

Test-only route. Not part of production user workflows.

#### UI Feature Inventory

| Feature             | UI Element      | User Action | Behavior                                                                           | Internal Wiring                                   |
| ------------------- | --------------- | ----------- | ---------------------------------------------------------------------------------- | ------------------------------------------------- |
| Run internal probes | Probe page body | Open route  | Exercises API, playback, HVSC, feature-flag, and sid-player internals for coverage | `CoverageProbePage` -> direct service invocations |

#### Internal Wiring

- Route is only mounted when coverage probes are enabled.
- Uses direct service calls; it is not representative of normal user interaction flow.

#### Existing Test Coverage

| Feature     | Test Type  | Test File                           | Coverage |
| ----------- | ---------- | ----------------------------------- | -------- |
| Probe route | Playwright | `playwright/coverageProbes.spec.ts` | Full     |

#### Observed Risk Areas

- Not a product feature.

#### Known or Suspected Bugs

- Status: uncertain for production relevance.

#### Testability Assessment

| Feature Class      | Features                                 |
| ------------------ | ---------------------------------------- |
| Deterministic      | Probe execution                          |
| Timing-sensitive   | None significant                         |
| Hardware-dependent | Optional, depending on probe environment |
| State-sensitive    | Low                                      |

#### Required Tests

| Done | Feature     | UI Element      | Test Name                     | Test Steps                          | Test Assertions                               |
| ---- | ----------- | --------------- | ----------------------------- | ----------------------------------- | --------------------------------------------- |
| [ ]  | Probe route | Probe page body | Coverage probe route executes | Enable probes; open `/__coverage__` | Probe calls run without blocking route render |

### Not Found

#### Page Overview

Fallback route for unknown paths.

#### UI Feature Inventory

| Feature           | UI Element | User Action               | Behavior                                                                   | Internal Wiring            |
| ----------------- | ---------- | ------------------------- | -------------------------------------------------------------------------- | -------------------------- |
| Show 404 fallback | 404 page   | Navigate to unknown route | Shows not-found copy and home link; logs console error with attempted path | `NotFound` + `useLocation` |

#### Internal Wiring

- No app-state dependencies.

#### Existing Test Coverage

| Feature               | Test Type  | Test File                         | Coverage |
| --------------------- | ---------- | --------------------------------- | -------- |
| Legacy route fallback | Playwright | `playwright/featureFlags.spec.ts` | Partial  |

#### Observed Risk Areas

- None significant.

#### Known or Suspected Bugs

- None identified.

#### Testability Assessment

| Feature Class      | Features    |
| ------------------ | ----------- |
| Deterministic      | Entire page |
| Timing-sensitive   | None        |
| Hardware-dependent | None        |
| State-sensitive    | None        |

#### Required Tests

| Done | Feature      | UI Element                 | Test Name              | Test Steps                         | Test Assertions                       |
| ---- | ------------ | -------------------------- | ---------------------- | ---------------------------------- | ------------------------------------- |
| [ ]  | 404 fallback | Not-found page + home link | Unknown route fallback | Navigate to unknown path; tap Home | 404 copy renders; link returns to `/` |

### Music Player

#### Page Overview

Legacy SID/HVSC player component.

Status: uncertain for active product relevance; `MusicPlayerPage.tsx` exists but is not routed by `src/App.tsx`.

#### UI Feature Inventory

| Feature                      | UI Element                  | User Action         | Behavior                                                                                      | Internal Wiring                                                         |
| ---------------------------- | --------------------------- | ------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Legacy SID/HVSC/local player | Tabs and transport controls | `Status: uncertain` | Component includes standalone SID queue, HVSC install/browse, and local folder browsing logic | `MusicPlayerPage` -> `useSidPlayer` + legacy HVSC/local source services |

#### Internal Wiring

- Separate from the routed Play page.
- Uses older SID-player-specific flows, not the current playlist/playback architecture.

#### Existing Test Coverage

| Feature             | Test Type  | Test File                        | Coverage |
| ------------------- | ---------- | -------------------------------- | -------- |
| Legacy player route | Playwright | `playwright/musicPlayer.spec.ts` | Partial  |

#### Observed Risk Areas

- Architectural drift versus the routed Play page.

#### Known or Suspected Bugs

- Status: uncertain because the page is currently unrouted.

#### Testability Assessment

| Feature Class      | Features                          |
| ------------------ | --------------------------------- |
| Deterministic      | None confirmed                    |
| Timing-sensitive   | Playback/HVSC flows if re-enabled |
| Hardware-dependent | Playback and HVSC                 |
| State-sensitive    | High if re-routed                 |

#### Required Tests

| Done | Feature       | UI Element             | Test Name                     | Test Steps                           | Test Assertions                                         |
| ---- | ------------- | ---------------------- | ----------------------------- | ------------------------------------ | ------------------------------------------------------- |
| [ ]  | Route absence | App routing            | Music Player remains unrouted | Start app; inspect registered routes | No navigation path exposes `MusicPlayerPage`            |
| [ ]  | Legacy smoke  | Legacy tabs + controls | Music Player standalone smoke | Mount component in isolated harness  | Status: uncertain; legacy controls render without crash |

## 4. Cross-Page Behavior

| Behavior                                       | Pages                                               | Implementation                                                                                                                               | Primary Risk                                                                                |
| ---------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Connection lifecycle                           | All routed pages                                    | Global `ConnectionController` initializes discovery, reacts to saved settings, and schedules background rediscovery while demo/offline       | State drift between persisted settings, runtime API target, and visible indicator state     |
| Global app bar diagnostics/connection surfaces | All routed pages except overlay-style licenses page | `AppBar` hosts `DiagnosticsActivityIndicator` and `ConnectivityIndicator`; both can open diagnostics flows globally                          | Cross-page state confusion when diagnostics overlay is already active                       |
| Playlist lifecycle                             | Play, Settings                                      | Playlist/session persist across navigation; Settings can alter preview limits, HVSC flag, and disk autostart mode used by Play               | Mixed-source permission loss and stale playback session restore                             |
| Disk mounting vs playback                      | Play, Disks, Home                                   | Play can mount disk images as playback targets; Disks/Home can mount/eject/manage drives directly                                            | Drive state drift and autostart timing                                                      |
| Configuration application                      | Home, Config, Settings                              | Home and Config both write config immediately; Home app-config snapshots persist locally; Settings changes app-wide local behavior           | Dirty-state ambiguity between device config, flash, and app snapshots                       |
| Connection troubleshooting                     | Settings, Home app bar, Docs                        | Settings saves connection; app bar exposes retry/diagnostics; Docs explains workflow                                                         | Static docs can diverge from actual settings flow                                           |
| HVSC lifecycle                                 | Play, Settings                                      | Settings toggles HVSC availability and mirror override; Play performs download/ingest/browse                                                 | Long-running install state and mirror/config mistakes                                       |
| Remote Input entry                             | Home, Play                                          | Each page mounts its own independent `RemoteInputSheet` instance/session; only size/port/movement-style preferences share via `localStorage` | No held-input visibility across the two instances beyond the shared release-safety registry |

## 5. Interaction With The C64 Ultimate

| Area                 | Mechanism                                                                                                                                                                 | Implemented Operations                                                                                                                    | Inconsistency Windows                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Device discovery     | REST probe to `/v1/info` plus connection manager state                                                                                                                    | startup/manual/settings/background discovery                                                                                              | Probe result can lag stored host/password changes                                                                             |
| Config               | REST `/v1/configs`, `/v1/configs/{category}`, `/v1/configs/{category}/{item}`, `/v1/configs:save_to_flash`, `/v1/configs:load_from_flash`, `/v1/configs:reset_to_default` | fetch categories/items, set values, save/load/reset flash                                                                                 | UI writes are immediate; flash persistence is separate                                                                        |
| Machine control      | REST `/v1/machine:*`                                                                                                                                                      | reset, reboot, pause, resume, power off, menu button, memory read/write, joystick/keyboard input relay (`machine:input`, U64-family only) | Machine state is inferred; no full machine-state subscription                                                                 |
| Drives               | REST `/v1/drives`, `/v1/drives/{drive}:mount`, `:remove`, `:reset`, `:on`, `:off`                                                                                         | mount/eject/reset/power and drive inspection                                                                                              | Mounted-state optimistic overrides can diverge until refetch; Eject re-reads the drive and leaves another app's disk in place |
| Playback runners     | REST `/v1/runners:*`                                                                                                                                                      | SID, MOD, PRG, CRT start operations                                                                                                       | No authoritative completion endpoint for auto-advance                                                                         |
| Streams              | REST `/v1/streams`, `/v1/streams/{stream}:start`, `:stop`, `:start_wifi`, `:stop_wifi`                                                                                    | start/stop configured UDP stream targets                                                                                                  | Stream status is request/result based, not device-pushed                                                                      |
| FTP                  | FTP bridge/client                                                                                                                                                         | C64U file browsing, recursive listing, remote SID blob fetch for MD5/duration propagation                                                 | Network latency, auth failures, and stale directory listings                                                                  |
| Local/native bridges | SAF/folder picker/background execution/secure storage                                                                                                                     | local file import, persistent folder access, screen-lock watchdog, password storage                                                       | Permission revocation, native bridge availability, platform-specific behavior                                                 |

Synchronization notes:

- Drive/path/playback state is partially inferred from prior successful operations and refetches.
- Demo mode is a first-class runtime state; some UI surfaces intentionally continue to operate against mock services.
- Local playlist items persist longer than local file permissions; the UI can restore an unavailable item record.

## 6. Test Infrastructure Mapping

| Feature Area                                 | Unit        | Playwright | Maestro | MCP-Based Agentic Fit                                                                   |
| -------------------------------------------- | ----------- | ---------- | ------- | --------------------------------------------------------------------------------------- |
| Home controls and config snapshots           | Strong      | Strong     | Partial | Good for real-hardware validation of machine/reset/stream/device effects                |
| Play import and playlist management          | Strong      | Strong     | Strong  | Very strong; combines UI, files, and observable audio/video outcomes                    |
| Playback timing and lock/background behavior | Strong      | Strong     | Strong  | Best validated with droidctl + C64 Scope on real devices                                |
| Disk library and drive mount sync            | Strong      | Strong     | Weak    | Good for droidctl + C64 Bridge when UI mount fails or needs recovery                    |
| Config editing and audio-mixer solo          | Strong      | Strong     | Weak    | Good for deterministic UI/state exploration; hardware needed for real effect validation |
| Settings, diagnostics, and persistence       | Strong      | Strong     | Strong  | Good for cross-session/stateful exploration                                             |
| HVSC lifecycle                               | Very strong | Strong     | Strong  | Best candidate for long-running agentic hardware workflows                              |

Notes:

- Unit tests cover service logic, persistence, parsing, and many page hooks.
- Playwright is the main authoritative UI regression layer for routed page behavior.
- Maestro covers native/mobile-specific paths: picker behavior, playback basics, diagnostics export, lock/background flows, and HVSC smoke.
- Contract tests validate REST/FTP assumptions but are not page-centric.

Features especially suitable for LLM-driven exploratory testing:

- Playback auto-advance under lock/background
- Mixed-source playlist restore after permission churn
- Disk mount/eject synchronization across Home, Disks, and Play
- HVSC install/ingest/update/cancel/retry on constrained devices
- Connection churn between real device, offline, and demo mode

## 7. High-Risk Behavior Map

| Priority | Feature                              | Why Risk Is High                                                                                                 | Evidence in Code/Test Surface                                                                                            |
| -------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 1        | Background playback and auto-advance | Completion is duration-driven and reconciled across timers, visibility events, and native watchdog callbacks     | `usePlaybackController`, `usePlaybackPersistence`, `playwright/playback.spec.ts`, `.maestro/edge-auto-advance-lock.yaml` |
| 2        | Playlist transitions                 | Mixed-source items, disk reboots, single-flight play starts, and repeat/shuffle state interact                   | `playbackRouter`, `usePlaybackController`, `playwright/playback.spec.ts`                                                 |
| 3        | Volume handling and mute/unmute      | Multiple config writes, pause-mute snapshots, and slider/mute race conditions                                    | `useVolumeOverride`, `usePlaybackController`, `tests/unit/playFiles/volumeMuteRace.test.ts`                              |
| 4        | Device connection lifecycle          | Stored host/password, runtime target, discovery scheduling, demo mode, and indicator UI all interact             | `connectionManager`, `ConnectionController`, `demoMode.spec.ts`                                                          |
| 5        | HVSC ingestion                       | Long-running download/extract/index phases, native bridge availability, 7z extraction, and low-memory conditions | `useHvscLibrary`, `hvsc/*.test.ts`, `playwright/hvsc.spec.ts`, `.maestro/smoke-hvsc-lowram.yaml`                         |
| 6        | Disk mount synchronization           | Mount/eject state spans library state, optimistic overrides, drive queries, and playback side effects            | `HomeDiskManager`, `diskMount.ts`, `playwright/diskManagement.spec.ts`                                                   |

## 8. LLM Exploration Guidance

| Need                        | Guidance                                                                                                                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI-only validation          | Use routed pages, tab bar, dialogs, list filtering, diagnostics dialog, and static Docs/Open Source Licenses pages                                                                                                               |
| Requires hardware           | Machine controls, real playback, disk mount/eject, stream start/stop, config writes with observable device effect, and non-demo connection flows                                                                                 |
| Requires droidctl           | Lock/unlock, backgrounding, picker interactions, repeated taps, scrolls, and device-level state setup on Android                                                                                                                 |
| Requires C64 Bridge         | Direct device recovery, alternate mount/play operations when the UI path is blocked, and validation of device-side state independent of UI                                                                                       |
| Best use of C64 Scope       | Playback start/stop verification, auto-advance confirmation, stream output checks, and visual confirmation that mounted/autostarted content reached the device                                                                   |
| Good first exploration path | `Settings -> save/connect`, `Play -> import local/C64U item -> play -> lock/unlock`, `Disks -> mount/eject/rotate`, `Play -> HVSC lifecycle`, `Home -> machine/stream/SID controls`                                              |
| Caution points              | Prefer real-device mode over demo when validating hardware outcomes; treat Local-source persistence as revocable; treat auto-advance and HVSC flows as timing-sensitive; mark unrouted `MusicPlayerPage` behavior as `uncertain` |
