# Connection wizard and network resilience review

Date: 2026-12-17. Reviewed revision: `05e4cd35d` (release 1.2.5). Scope: the first-run connection wizard, connection
help, device discovery and reconnection, in both editions. This is a review. No application code was changed.

"C64" below means any Ultimate device: Commodore 64 Ultimate (C64U), Ultimate 64 family, Ultimate-II+(L). "Keypad
edition" is the app variant for a keypad phone, which must mention only the C64U. "Keypad handset" is the phone that edition is
built for.

## Summary

**Both things that were asked for are missing today.**

1. **The wizard does not start for most users who updated the app and never managed to connect.** It opens only if the
   older feature tour was neither finished nor skipped. Versions 0.10.0-rc2 to 1.2.4 showed that tour on first launch,
   so a user of those versions who answered it never sees the wizard. They get the Demo Mode offer instead, which
   contains no setup steps.
2. **There is no way to open the wizard by hand.** No button, menu entry or search result opens it. Skipping it once
   removes it until the app is reinstalled.

**What is already good.** On a fresh install the wizard searches in the background, lists the C64s it finds, explains how
to switch on remote control, keeps checking every few seconds and continues by itself when the C64 answers. Connection
help distinguishes 18 situations. The app follows a known C64 to a new address and can switch on file and menu access.

**Other problems that can leave a user unconnected:**

3. Choosing a found C64 marks it as "connected before", even if the connection then fails, for example because of a
   wrong password. That user is never treated as a first-time user again.
4. No help text explains how to connect the C64 itself to the network.
5. Moving from mobile data to Wi-Fi does not trigger a reconnect while the app stays in the foreground.
6. In Demo Mode the app never searches the network again. It only checks the one stored address.
7. The app does not choose the Wi-Fi network for C64 traffic. If Wi-Fi has no internet access, Android can send that
   traffic over mobile data. This is documented Android behavior, but it was not measured with this app.
8. The search covers at most 254 addresses per network and tries each address once, for 650 ms.
9. Typing a wrong address immediately replaces the saved one and deletes the identity the app needs to find that C64.
10. Several C64 Commander screens say "C64 Ultimate" or "C64U" to owners of other Ultimate devices.

**Recommended order:** fix 1 to 4 and 6 first. They are small changes in existing code and help the users who are stuck
now. Then do 5, 8, 9 and 10. Item 7 needs a phone measurement before the design is fixed. Section 7 has the full plan.

**Evidence.** Fifteen install scenarios were run in a browser against production builds of both editions, with a
simulated C64 and a simulated search (section 3). Everything else comes from reading the code. No phone, C64 or other
bench device was used. Section 8 lists the checks that still need hardware.

## 1. What exists today

| Area | Behavior | Where |
| --- | --- | --- |
| Wizard steps | Greeting; "How do you want to start?" (C64, music player, Demo Mode); connect; connected; then the tour | `src/components/welcome/WelcomeFlow.tsx` |
| Search in the wizard | Starts at launch. Found devices get "Use it", with a password field if needed | `useWelcomeFoundDevices.ts`, `FoundDeviceCard.tsx` |
| Waiting in the wizard | Checks the address every 5 s and searches every 30 s. Restarts after its 10-minute limit | `useSetupWatch.ts`, `setupWatch.ts` |
| Connected step | Offers to switch on missing services and lists what Live View needs | `WelcomeConnectedStep.tsx` |
| Connection help | 18 situations, each with a title, steps and one main action | `connectionHelp.ts`, `connectionHelpCopy.ts` |
| Where help appears | Home card, "No C64 found" dialog, help sheet, Diagnostics, Live View | `src/components/connection/` |
| Service repair | Switches on file and menu access after consent, verifies the result and saves it | `deviceServiceRepair.ts` |
| Changed address | Finds the same C64 by its unique ID and updates the saved address | `relocateSavedDevice.ts` |
| Network return | After "no network", checks the C64 at 0, 0.5, 1, 2, 4 and 8 s intervals | `networkTransitions.ts` |
| Offline retry | Checks the stored address every 5 s, slowing to 60 s. Full searches follow with gaps of 5 to 30 minutes | `ConnectionController.tsx`, `c64PollingGovernance.ts` |

One fact shapes everything else: a factory-new C64U on stock firmware 1.1.0 or later has all network services switched
off. Nothing can find it over the network until the user enables "Web Remote Control Service" on the C64U and saves the
setting. The wizard must therefore teach one step at the C64 and notice when it is done. The Ultimate 64 and
Ultimate-II+ firmware enables these services by default.

## 2. The two requested checks

### 2.1 Does the wizard start after an update? Mostly no.

`isWelcomeDue` in `src/lib/welcome/welcomeSession.ts:26` requires all of the following:

- the wizard was neither finished nor skipped;
- the start-up mode is the default;
- no saved device has a `lastSuccessfulConnectionAt` value;
- the tour was neither finished nor skipped.

The last condition excludes the affected users. The comment above the function says that older installs never see the
wizard, and two tests lock that in: `tests/unit/lib/welcome/welcomeSession.test.ts` and `playwright/welcomeFlow.spec.ts`.
The original design asked for this so that updates would not interrupt people. It did not separate "has used the app
successfully" from "tried and failed".

| Updated install | Wizard? | What the user gets instead |
| --- | --- | --- |
| Never connected, tour finished or skipped | **No** | Demo Mode offer |
| Never connected, no tour record (for example, installed before 0.10.0-rc2) | Yes | |
| Never connected, start-up mode set to Demo Mode or music player | No | That mode. This is correct, because the user chose it |
| Picked a found C64, then the connection failed | **No** | Treated as a C64 that worked before (section 4.1) |
| Wizard skipped in 1.2.5 | No | Connection help if "Connect a C64" was chosen first, otherwise the Demo Mode offer |
| Connected successfully at least once | No | Correct |

**Recommended rule.** Remove the tour condition. Open the wizard once for every install that never connected, uses the
default start-up mode and has not answered the wizard. Three details matter:

- If the tour was already finished or skipped, end the wizard on Home. `finishWelcome` currently always starts the tour.
- For an updated install, replace the greeting with "Let's connect your C64" and open on the connect step. These users
  know the app.
- Keep "once". A second automatic full-screen interruption is not justified when a manual entry exists.

### 2.2 Can the user start it by hand? No.

`beginWelcomeIfDue()` is the only function that opens the wizard, and it runs once at start-up. Related controls lead
elsewhere:

| Control | What it opens |
| --- | --- |
| Settings > About > "Take the tour", the tour card in Docs, search "tour" | The feature tour, without connection setup |
| Home > "Set up a device" | Settings > Connection, with address fields |
| "Show me how" | The help sheet, shown only after certain failures |
| Last wizard page for Demo Mode | Text telling the user to open Settings > Connection, which has no wizard link |

**Recommended entry points**, all with the same label, "Connect your C64":

1. Settings > Connection, as the first control.
2. The Home card, as its main button, replacing "Set up a device".
3. The Demo Mode offer, as its main button (section 4.3).
4. App search, for words such as "connect", "setup", "wizard", "Wi-Fi", "find" and "not working".
5. Docs, next to "Fix connection problems".
6. The status badge and Diagnostics while nothing is connected.

**The existing wizard is not safe to reopen as it is.** Reopening needs its own mode, which starts at the connect step
and changes nothing until the user confirms:

| Current behavior | Effect if reopened | Needed |
| --- | --- | --- |
| Skip calls `transitionToOfflineNoDemo` from every state except offline | Disconnects a working C64 | Close without changing the connection |
| Skip resets the start-up mode to default | Loses a chosen start-up mode | Leave it unchanged |
| Skip marks the tour as skipped | Loses a pending tour | Leave it unchanged |
| A connected app jumps straight to "Connected" | The user cannot add or change a C64 | Offer "Connect another C64" |
| A typed address replaces the selected device before it answers | Damages a working entry (section 4.7) | Check first, then save as a new device |
| Finish always starts the tour | Repeats the tour | Return to the page the user came from |

In the keypad edition, every new control must work with the direction keys and OK, and `docs/cta-inventory.md` must be
updated in the same change.

## 3. Scenarios that were run

Setup: production builds, a C64 that does not answer, Android behavior simulated in a browser, 393 x 727 px for C64
Commander and 320 x 427 px for the keypad edition. All 15 scenarios behaved the same in both editions, apart from wording
and layout.

| # | Scenario | Observed |
| --- | --- | --- |
| A | Update, tour skipped, never connected | **Demo Mode offer after 2 s. No wizard** |
| A2 | Update, tour finished, never connected | **Same as A** |
| A3 | As A, automatic Demo Mode switched off | "No C64 found" dialog with setup steps. No wizard |
| B | Update, no tour record, never connected | Wizard opens |
| C | Connected once, C64 now silent, Demo Mode offer never seen before | Demo Mode offer, although the user owns a C64 |
| D | Start-up mode is Demo Mode | Demo Mode, no dialog |
| E | Wizard skipped after choosing "Connect a C64" | "No C64 found" dialog with setup steps |
| E2 | Wizard skipped on the first page | **Demo Mode offer on the next launch** |
| F | Fresh install, nothing found | Wizard opens |
| F2 | Fresh install, one C64 found | Wizard opens. The found C64 is not mentioned on the greeting page |
| F3 | Fresh install, "Connect a C64" chosen | Connect step shows the setup steps and keeps checking |
| G | Update, never connected, one C64 found | "Choose your C64" dialog with "Save" and "Use" |
| H | User accepts the Demo Mode offer, C64 appears 8 s later | **Not noticed within 75 s** |
| H2 | As H, but offline on Home | Found after 38 s, then the user must choose "Use" |
| I | Update on mobile data | Demo Mode offer |

Notes:

- F3 and I were meant to test the "phone is not on Wi-Fi" message. The browser version of the plugin always reports the
  network type as "unknown", so the message cannot appear there. These two runs say nothing about the real message, and
  no browser test can currently cover it. That is a test gap.
- H is intended behavior for a user who deliberately chose Demo Mode. It is a problem here because scenario A presents
  Demo Mode as the main answer to a failed connection.
- On the keypad edition's small screen, the Demo Mode offer opens with all of its buttons below the visible area.

## 4. Issues found

Severity: **High** can leave a C64 owner unconnected. **Medium** causes delay or confusion. **Low** is polish.

### 4.1 High: a failed attempt is recorded as a successful connection

`useConnectDiscoveredDevice` calls `persistDiscoveredDevice` before it tries to connect. That function calls
`completeSavedDeviceVerification`, which sets `lastSuccessfulConnectionAt`. "Save" in the device picker does the same
without connecting at all.

A user who picks a found C64 and then enters a wrong password therefore counts as having connected. The wizard is no
longer due, and the app talks about a known C64 that is out of reach. This defeats the rule in section 2.1 for exactly the
users it is meant to help.

Fix: set the value only after the app has completed a connection. Store "seen in a search" separately.

### 4.2 High: nothing explains how to connect the C64 to the network

The setup steps cover opening the menu, enabling remote control and saving. They then say that both devices must be on
the same network. They do not say how to put the C64 there. A user who unpacked a C64U and never joined it to Wi-Fi can
follow every step correctly and still fail.

Fix: make this the first step, as a question: "Is your C64 connected to your home network?" Offer "With a cable", "With
Wi-Fi" and "I'm not sure", and then show the steps for that answer. The C64U menu has WI-FI NETWORK SETUP and WIRED
NETWORK SETUP. A cable is the simplest advice, and Live View needs one anyway. The exact screens must be checked on a
C64U before the text is written.

### 4.3 High: Demo Mode is offered before connection help

A user who never connected sees "Demo Mode" as the title, "Continue in Demo Mode" as the main button, and no setup steps.
While Demo Mode is active, the help card on Home is hidden as well.

Fix: for a user who never connected, do not show this dialog. Open the wizard, where Demo Mode is one of three equal
choices. For other users, title the dialog "Can't reach your C64", make "Connect your C64" the main button, and keep Demo
Mode second. In the keypad edition the main button must be visible without scrolling.

### 4.4 High: Demo Mode never searches the network

`ConnectionController` starts a full search only in the offline state. In Demo Mode it checks just the stored address, and
only if the user did not choose Demo Mode. The default address is `c64u`, but a stock C64U names itself
`C64-Ultimate-XXXXXX`, so on most home networks that check cannot succeed.

Fix: while Demo Mode was not chosen deliberately, search at the same intervals as in the offline state. If Demo Mode was
chosen, search rarely and show one quiet notice: "Found your C64. Connect?" Never switch automatically.

### 4.5 High: switching from mobile data to Wi-Fi is not treated as a network change

`recordNetworkStatus` notifies listeners only when the phone moves between "no network" and "network". Mobile data counts
as a network, so turning on Wi-Fi changes the type but sends no notification. If the user leaves the app to change the
setting, returning to it triggers a check of the stored address. If they use the notification shade, the next check can
be up to 60 s away, and the next full search up to 30 minutes away.

The help card has a related gap: `useConnectionHelp` does not subscribe to the network type, so it can keep saying "not on
Wi-Fi" until something else refreshes it.

Fix: notify on every change of network type. On arrival at Wi-Fi or Ethernet, check the stored address and start a full
search immediately. Reset the retry delays.

### 4.6 High if confirmed: C64 traffic can leave through the wrong network

The app never selects a network for its connections. When Wi-Fi has no internet access, Android may keep mobile data as
the default network. Google's guidance says that from Android 5, requests are not routed to such a Wi-Fi network by
default and that an app should request and bind to it ([Android Developers Blog][wifi-device]). Typical cases are a
router whose internet connection is down, a travel router, and a C64 and phone on an isolated network. A VPN can have the
same effect.

The help then misleads the user: `readNetworkTransport` looks only at the default network, reports "cellular", and the app
says "Your phone is not on Wi-Fi" although it is.

Fix, after measurement:

- Keep a reference to the Wi-Fi or Ethernet network through `ConnectivityManager`, without requiring internet access.
- Use that network for C64 traffic only: search, REST, FTP, Telnet and streams. Do not bind the whole app, because music
  downloads and online archives need the internet connection.
- Report "Wi-Fi without internet" as its own state.

REST is the larger part of this work, because those requests go through Capacitor's HTTP plugin, which offers no choice of
network. They would need a small native request path.

### 4.7 Medium: a typed address replaces the saved one before it is checked

`saveConfiguredHostAndRetry` writes the new address to the selected device immediately. If the address changed, the saved
hostname and unique ID are cleared. One typing error therefore removes both the working address and the identity needed to
find that C64 again. Typing is especially error-prone on a keypad.

Fix: check the address first and save it only after a C64 answers. If nothing answers, keep the old entry and show "Nothing
answered at ..." with the typed text still in the field.

### 4.8 Medium: the network search misses reachable devices

| Limit | Effect | Improvement |
| --- | --- | --- |
| Networks larger than /24 are cut to the phone's own block of 254 addresses | A C64 in another block is never found. Some mesh and larger home networks use /22 or /16 | Search the own block first, then neighboring blocks, with a limit |
| One attempt of 650 ms per address | A C64 on weak Wi-Fi can be missed | Retry addresses that timed out, with a longer limit |
| Results arrive only when the search ends, after up to 8 to 10 s | The wait looks like failure | Report each C64 as soon as it answers |
| Every active private IPv4 interface is searched | Time is spent on mobile or VPN networks | Search Wi-Fi and Ethernet first and skip mobile networks |
| Only REST on port 80, plus ports of saved devices | An Ultimate with REST off but identification on is missed | Add the UDP identification request as a supplement. It does not help a factory-new C64U |

A refused connection is also useful information. If exactly one address refuses port 80 quickly, it may be the C64 with
remote control off, but it can equally be a printer or PC. Use it only to word a hint, never as a claim.

### 4.9 Medium: the setup check ignores a C64 it finds for a first-time user

Outside the wizard, `useSetupWatch` searches every 30 s but uses the result only if it matches the unique ID of the saved
C64. A user who never connected has no such ID, and `relocateSelectedDevice` then returns without searching. In scenario
H2 the C64 was found by the slower background search instead, after 38 s. If that search has just run, the next one is at
least 5 minutes away. This check also stops after 10 minutes, while the wizard's version restarts.

Fix: use the wizard's version of the check whenever a never-connected user sees connection help.

### 4.10 Medium: one found C64 still needs a decision

If exactly one C64 is found, and it needs no password, the app still asks the user to choose "Use", next to "Save",
"Settings" and "Not now". The wizard connects by itself only if the hostname equals the stored address.

Fix: in the wizard's connect step, connect automatically when exactly one C64 is found after a complete search and no C64
was used before. Show "Connecting to ..." with "Not this one". With two or more, always ask.

### 4.11 Medium: the app can switch to a different C64 without saying so

At start-up, if the selected C64 does not answer but another saved one does, `tryReachableSavedDeviceFallback` selects the
other one. This suits a user with one C64 saved twice. With two machines, the user may control the wrong one.

Fix: keep the switch when the unique ID matches. Otherwise ask, or show a clear message with "Switch back".

### 4.12 Medium: wording is not right for each edition

| Place | Text | Problem |
| --- | --- | --- |
| `ConnectC64Card.tsx` | "Connect a C64 Ultimate", "C64 Ultimate out of reach" | Wrong for other devices in C64 Commander |
| `DemoModeInterstitial.tsx` | "No C64U was found at ..." | Same, and shows an address the user may never have typed |
| `DeviceDiscoveryInterstitial.tsx` | "Enter your C64 Ultimate host or IP address", "... configured on the C64 Ultimate" | Same, and uses technical terms |
| `DeviceDiscoveryPlugin.kt` | Every password-protected device is labeled "C64 Ultimate" | Wrong product name in C64 Commander |
| `DeviceDiscoveryInterstitial.tsx` | Long device names are cut off, for example "C64-Ultimate-A1..." | Hides the part that tells two devices apart. The wizard already wraps names |

Rule: C64 Commander says "your C64" and uses model names only where the steps differ by model. The keypad edition says
"C64" or "C64 Ultimate" and never mentions another model. No mention of another model was seen in the keypad edition's
screens during the runs. Add a test that checks every connection text in both editions, as already exists for the help
copy.

Also check the Ultimate-II+ instruction. The current text says "the middle rear button"; the earlier research note says
the right-most one. It may have been corrected deliberately in the latest release.

### 4.13 Low: further points

- The Skip button sits beside Back and Next on every wizard page and cannot be undone. After "Connect a C64" was chosen,
  use "Later" and say where the wizard can be found.
- iPhone and web versions cannot search the network. The wizard should go straight to "Enter the address shown on your
  C64" there, with a picture of where to find it.
- Android 17 blocks local network access for apps that target API 37 until the user grants a permission
  ([Android documentation][lnp]). The app targets 36 and is not affected yet. When the target is raised, the wizard must
  ask for the permission before the first search, and "permission denied" needs its own help situation.

## 5. Usage scenarios and target behavior

### 5.1 By install history

| User | Today | Target |
| --- | --- | --- |
| Fresh install, C64 ready | Wizard, choose "Use it" | Wizard, connects by itself if only one C64 is found |
| Fresh install, factory-new C64U | Wizard with steps for remote control | The same, plus the step for joining the network |
| Fresh install, no C64 | Wizard offers music and Demo Mode | Unchanged |
| Updated, never connected | Demo Mode offer | Wizard once, at the connect step |
| Updated, failed after picking a C64 | Treated as connected before | Same as never connected |
| Updated, connected before | Reconnects | Unchanged. Never interrupted by the wizard |
| Skipped the wizard | No way back | Home, Settings and search reopen it |
| In Demo Mode, then buys a C64 | Must find Settings > Connection | "Connect your C64" visible in Demo Mode, plus a notice when one appears |
| Reinstalled, or moved to a new phone | Treated as a fresh install, because backups are disabled | Unchanged |
| Replaces the C64, or owns two | Settings > Connection | "Connect another C64" in the wizard |

### 5.2 By network situation

| Situation | Today | Target |
| --- | --- | --- |
| Phone in airplane mode | Detected. Demo Mode is offered | Say it plainly, offer Wi-Fi settings, reconnect on return |
| Phone on mobile data | Detected on Android | Also react as soon as Wi-Fi is on (4.5) |
| Wi-Fi without internet | May fail and be reported as "not on Wi-Fi" | Works, or is named correctly (4.6) |
| Guest Wi-Fi, or devices isolated from each other | General "can't reach" text | If the phone is on Wi-Fi, the search is empty and the address is silent, suggest this after the basic steps |
| VPN active | One line in the mobile-data help. A VPN alone does not trigger that help | Own hint when a VPN is active and the C64 is silent |
| C64 behind a second router | Not found | Suggest using the same router |
| C64 has a new address | Followed if its unique ID is known | Unchanged. Protect the ID (4.7) |
| C64 switched off, then on | Reconnects within 60 s | Check at once when the user opens the app or taps the badge |
| Remote control lost after power-off | Detected by a fast refusal; advises saving | Unchanged |
| C64 has a password | Asks for it | Unchanged, but a wrong password must not count as connected (4.1) |
| C64 busy or still starting | Two checks before it is shown offline | Unchanged |

### 5.3 Scenarios for the keypad handset

This phone deserves its own acceptance list. It has a 320 x 427 px screen, physical keys, and runs Android apps in a
container that shares the phone's network.

| Scenario | What is known | Needed |
| --- | --- | --- |
| Phone not yet on Wi-Fi | In an earlier session the user could not find the phone's Wi-Fi settings from its launcher | Show the phone's own path to Wi-Fi settings, checked on the handset |
| "Open Wi-Fi settings" | Starts Android's Wi-Fi screen. Inside the container this may show nothing useful | Test it. If it does not help, replace the button with written steps in this edition |
| Network type | The container may not report Wi-Fi or mobile data as a normal Android phone does | Measure. If it is wrong, the "not on Wi-Fi" message must not depend on it |
| Finding a C64U | The search and address change have worked here. A C64U at a new address was connected 8 s after launch | Keep as a regression check |
| C64U refuses or is absent | Measured: refusal in 9 to 14 ms; an absent device times out first, later attempts fail in about 560 ms | Covered by the current 300 ms limit |
| Typing an address | Digits work directly and `*` enters a dot, but letters in a name are slow | Keep typing as the last resort, and ask for the number address instead of a name |
| Choosing a found C64 | Works with direction keys and OK | Place focus on "Use it", and connect automatically if only one is found (4.10) |
| Demo Mode offer | Buttons are below the visible area | 4.3 |
| Long help text | The connect step shows about one and a half steps at a time | One step per page: "Done" moves on, and "Back" returns |
| Permission prompts | The Android prompt ignores the keys and needs touch. The app already holds back its notification prompt during the wizard | Keep this when the wizard is reopened by hand |
| Phone closed or screen off during setup | A hidden app stops its timers after about 60 s (measured on another phone) | Check and search immediately when the app is visible again |
| User walks between phone and C64 | Setup happens at the C64, away from the phone | Keep the screen on during the connect step. Make "Connected" large enough to see from a distance |

## 6. Design principles for a user without technical knowledge

1. **Ask what the user can see, not what they know.** "Is there a cable in your C64?" works. "Is the C64 on your local
   network?" does not.
2. **One action at a time**, with a picture where the menu name alone is not enough.
3. **The app notices success by itself.** The user should never need "Try again".
4. **Say what was checked.** "Your phone is on Wi-Fi. I searched your network and found no C64." tells the user which
   steps are already done.
5. **Never end without a next step.** After several minutes, offer the next most likely cause, then a cable, then a short
   report the user can send for help.
6. **Typing an address is the last resort.**
7. **Demo Mode is a choice, not the result of a failure.**
8. **Never damage a working setup** while trying something new.

Proposed order in the connect step. The app skips every question it can answer itself:

1. Is the phone on Wi-Fi? (Checked automatically.)
2. Search. If one C64 is found, connect. If several are found, ask.
3. Is the C64 switched on and showing its start screen?
4. Is the C64 connected to the home network, by cable or Wi-Fi?
5. Is remote control enabled and saved?
6. Are both on the same network? Mention guest Wi-Fi and VPN here.
7. Enter the address shown on the C64.

The check from step 2 keeps running throughout and ends the wizard as soon as the C64 answers.

## 7. Recommended plan

### Package 1: users who are stuck now

| Change | Section | Size |
| --- | --- | --- |
| Open the wizard once for every install that never connected | 2.1 | Small |
| Add a safe way to reopen it, with all entry points | 2.2 | Medium |
| Count only completed connections as "connected before" | 4.1 | Small |
| Offer connection setup before Demo Mode | 4.3 | Small |
| Add the step for connecting the C64 to the network | 4.2 | Small, needs checking on a C64U |
| Search while in Demo Mode | 4.4 | Small |

Installs of 1.2.5 that already recorded a false connection (4.1) cannot be recognized with certainty. The manual entry
points cover them.

### Package 2: faster and safer connection

| Change | Section | Size |
| --- | --- | --- |
| React to every change of network type | 4.5 | Small |
| Use the wizard's check everywhere for first-time users | 4.9 | Small |
| Check an address before saving it | 4.7 | Medium |
| Connect automatically to a single found C64 | 4.10 | Small |
| Improve the search: show results early, retry, larger networks, skip mobile interfaces | 4.8 | Medium |
| Correct the wording and add a test for both editions | 4.12 | Small |
| Ask before switching to a different C64 | 4.11 | Small |

### Package 3: difficult networks

| Change | Section | Size |
| --- | --- | --- |
| Measure, then use Wi-Fi for C64 traffic | 4.6 | Large |
| Own hints for VPN, isolated Wi-Fi and Wi-Fi without internet | 5.2 | Medium |
| Step-by-step connect pages with pictures | 6 | Medium |
| Add UDP identification to the search | 4.8 | Medium |
| Prepare for the Android 17 permission | 4.13 | Medium, before the target version is raised |

### Tests to add with the changes

- Unit: an updated, never-connected install with a finished or skipped tour opens the wizard. This deliberately replaces
  the two tests named in section 2.1.
- Unit: choosing a found C64 whose password is wrong does not set `lastSuccessfulConnectionAt`.
- Unit: a change from mobile data to Wi-Fi starts a check and a search.
- Unit: a typed address that does not answer leaves the saved device unchanged.
- Browser: each entry point opens the wizard; leaving it while connected keeps the connection, start-up mode and tour.
- Browser: let the simulated plugin report a network type, so the "not on Wi-Fi" message can be tested.
- Browser, keypad edition: complete the wizard with keys only, and show the Demo Mode offer's main button without
  scrolling.
- Android unit: network sizes /16, /22 and /24, and the order in which interfaces are searched.

## 8. Not verified

| Question | How to check |
| --- | --- |
| Does C64 traffic fail on Wi-Fi without internet while mobile data is on? | Normal phone, router without internet access. Compare the app before and after binding to Wi-Fi |
| The same with a VPN | Normal phone with a VPN that blocks, and one that allows, local traffic |
| What does "Open Wi-Fi settings" show on the keypad handset? | Press it on the handset |
| Which network type does the keypad handset report on Wi-Fi, on mobile data and with both? | Read the app's log on the handset |
| How does a factory-new C64U join Wi-Fi, screen by screen? | Walk through it on a C64U |
| Do real updates behave like the simulated ones? | Install 1.2.4, skip the tour, do not connect, then update |
| How often does one 650 ms attempt miss a C64 on weak Wi-Fi? | Repeat searches at a distance from the router |

The scenario runs used simulated storage, network status and search results. They prove which screen the app chooses, not
how a real network behaves. The project's own unit, lint and browser test suites were not run, because no code changed.

[wifi-device]: https://android-developers.googleblog.com/2016/07/connecting-your-app-to-wi-fi-device.html
[lnp]: https://developer.android.com/privacy-and-security/local-network-permission
