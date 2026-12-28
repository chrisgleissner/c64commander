# Clean-install release walkthrough

Use the release candidate from the revision to be tagged. Record the revision, platform,
Android API level, hardware/firmware where used, and the result of each row in the release
evidence. Resolve failures before tagging.

## Android handoffs

Run `npm run test:e2e:native` on an Android 13+ emulator or test phone with the default
Commander edition. Each flow below clears app data. The first chooses SID Player and
the others choose Demo Mode. They need no C64. Use an English system locale.

| Feature | Required Maestro flow and outcome |
| --- | --- |
| SID Player notification permission | `smoke-sid-player-notifications` sees Android's notification permission dialog. |
| Settings export | `smoke-settings-share` sees the Android share sheet. |
| C64 screen photo | `smoke-demo-screenshot` sees the successful save notice. |
| Settings import | `smoke-settings-import-picker` sees Android's file chooser. |
| Full App local import | `smoke-full-app-local-picker` sees Android's folder picker from Play > Add items > Local. |

## Manual checks

Start from a clean install or browser profile. Use hardware for device control and actual
streaming. See the [README feature list](../../README.md#features) for the supported surfaces.

| Feature | Manual release check |
| --- | --- |
| Platforms and device support | Launch the Android, iOS and Docker builds. Connect to a C64 Ultimate, an Ultimate 64 Elite and an Ultimate-II+(L), and verify controls match the device capabilities. |
| Welcome, guided tour and Demo Mode | Follow the tour through each tab. Enter Demo Mode and try Home, Config, Disks, Play, Remote Input and Live View. |
| Saved devices and diagnostics | Save two devices, compare health in the switcher and switch between them. Open activity, traces, filters and latency, then share a diagnostics report. |
| Home dashboard | Operate machine controls, drives, printer, SID mixer, lighting and streams. Save and restore a RAM snapshot. |
| Remote Input, Game Mode and Live View | Send joystick and keyboard input, launch Game Mode, listen and watch, then exercise zoom, pan and view lock. Check transport and stats. Open and share a saved C64 photo from the gallery. |
| Play, playlists and sources | Browse local files, device storage, HVSC and CommoServe. Add a program or tune from each. Exercise transport, autoplay, shuffle, repeat, subsongs and song lengths. |
| SID Player, SID Radio and Spectrum | Play a local SID offline, open HVSC, start a radio station and a collection, rate a tune, and check the Spectrum and audio processing. Switch back to Full App and verify the playlist persisted. |
| Disks and Content Explorer | Create and mount a blank image, eject it, rotate a multi-disk group, inspect and search an image, launch a program, and exercise Launch Safety with a cartridge boot menu. |
| Configuration and Settings | Edit and read back a reversible device setting. Check connection, safety, playback and HVSC preferences. Export settings to a file and import it back. |
| Search and Docs | Find a page, setting, action, tune and disk. Jump to a chapter through the Docs contents. |
| Appearance and display profiles | Switch color styles and Light/Dark, try Match my device, and check Small, Standard and Large layouts. |
| Keyboard and keypad | Navigate, activate and go back with physical controls. Try numeric shortcuts, keypad playback keys and T9, and confirm the key in Key Explorer. |
