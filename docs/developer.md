# C64 Commander Developer Guide

This guide covers development workflows for C64 Commander contributors.

## Prerequisites

- Node.js 24 LTS and npm 10+
- JDK 21 (for Android builds)
- Android SDK (for device builds)
- git

## Quick start

Clone the repository and build:

```bash
git clone https://github.com/chrisgleissner/c64commander.git
cd c64commander
./build
```

For deterministic dependency installs, use:

```bash
npm ci
```

This runs the full build pipeline: dependencies, web build, Capacitor sync, tests, and debug APK.

## Formatting

Repository formatting is standardized with Prettier + ESLint:

```bash
npm run format
npm run format:check
```

Current repo formatting details:

- `.prettierrc.json` sets `printWidth: 120`
- YAML uses a `tabWidth` override of `2`
- TypeScript/TSX/JSON formatting uses Prettier defaults plus the repo ESLint rules

The `./build` script runs `npm run format` automatically before build steps (use `--skip-format` to bypass).

## Documentation map

Use these files as the current-state canonical references:

- [docs/index.md](index.md) - documentation entrypoint
- [docs/architecture.md](architecture.md) - runtime architecture and integrations
- [docs/features-by-page.md](features-by-page.md) - implemented feature surface
- [docs/code-coverage.md](code-coverage.md) - coverage model and CI gates
- [docs/reproducible-builds.md](reproducible-builds.md) - rebuilding and verifying the Android release APK
- [docs/c64/](c64/) - C64 Ultimate REST, FTP, and stream protocol docs

## HVSC performance suites

The HVSC perf tooling now has three explicit profiles:

- `smoke`: short local checks with minimal loops for fast regressions.
- `nightly`: CI-grade runs with stable loop counts and real archive preparation.
- `manual-extended`: a wider manual profile for deeper perf investigations without changing the scheduled workflow runtime contract.

Local smoke runs:

```bash
npm run test:perf
```

That command runs three deterministic lanes:

- web scenario observation lane (`test:perf:smoke`)
- web secondary browse/playback lane (`test:perf:secondary:smoke`)
- Node data-path lane for HVSC and playlist hot paths (`test:perf:node:smoke`)

Nightly/manual web runs use the same collector with `HVSC_PERF_PROFILE` and archive preparation metadata:

```bash
HVSC_PERF_PROFILE=nightly npm run test:perf:nightly
HVSC_PERF_PROFILE=manual-extended npm run test:perf:secondary:nightly
HVSC_PERF_PROFILE=manual-extended npm run test:perf:node:nightly
```

Artifacts are written under `ci-artifacts/hvsc-performance/`:

- `archive-preparation.json` for the resolved real-archive contract
- `web/*.json` and matching `web/*.md` summaries
- `node/*.json` and matching `node/*.md` summaries

The scheduled `perf-nightly` workflow resolves `HVSC_PERF_PROFILE=nightly` automatically. Manual dispatch keeps the same workflow but lets you select `smoke`, `nightly`, or `manual-extended` without editing YAML.

## Manual SID playback (local file)

If you need to validate the exact local SID upload/playback path without launching the full app UI, use the
manual playback script:

```bash
scripts/manual-play-sid.sh /path/to/song.sid
```

Optional inputs:

```bash
export C64U_HOST=192.168.1.50
export C64U_PASSWORD=your-password
scripts/manual-play-sid.sh /path/to/song.sid --song 1 --duration-ms 180000
```

Notes:

- `C64U_HOST`, `C64U_DEVICE_HOST`, or `C64U_BASE_URL` control the target device.
- `C64U_PASSWORD` is optional.
- `--song` and `--duration-ms` (or `C64U_SONGNR` / `C64U_DURATION_MS`) are optional.

## HVSC duplicate file name scan

To list HVSC file name frequencies from `songlengths.txt`/`Songlengths.txt`:

```bash
python3 scripts/hvsc_filename_frequency.py /path/to/HVSC
```

To print only duplicate file names:

```bash
python3 scripts/hvsc_filename_frequency.py /path/to/HVSC --duplicates-only
```

The script also accepts a direct Songlengths file path:

```bash
python3 scripts/hvsc_filename_frequency.py /path/to/HVSC/DOCUMENTS/Songlengths.md5 --duplicates-only
```

## HVSC ingestion completeness contract

- HVSC ingestion now tracks strict counters for every SID candidate in each archive:
  - `totalSongs`, `ingestedSongs`, `failedSongs`, `songlengthSyntaxErrors`.
- Any SID write/index failure increments `failedSongs` and is treated as ingestion failure.
- Cleanup deletion failures and songlength reload failures are fatal and move ingestion to `error`.
- `Songlengths.md5` syntax errors are tolerated: they increment `songlengthSyntaxErrors`, are logged at WARN, and do not block a `ready` result when `failedSongs` is zero.
- Result counters are stored in `HvscStatus.ingestionSummary` and surfaced in the HVSC controls UI and install/ingest toast messages.

### HVSC index persistence

- HVSC media index storage now uses app data filesystem persistence (`Directory.Data`) rather than localStorage.
- The index exposes a paged folder listing primitive (`getHvscFolderListingPaged`) used as the scalable browse entrypoint; legacy `getHvscFolderListing(path)` remains as a compatibility wrapper.
- Folder adjacency is now persisted in a dedicated browse index sidecar (`hvsc/index/hvsc-browse-index-v1.json`) and updated during ingestion (additions + deletions), removing O(totalSongs) scans for each folder listing request.
- SID header metadata is parsed during ingestion (PSID/RSID v1-v4) and stored with browse index song rows, including model/clock fields, Windows-1252 text metadata, RSID validity, parser warnings, and generated subsong rows.
- Startup now performs deterministic index migration/integrity flow: migrate legacy `c64u_media_index:v1` snapshots once, run sampled filesystem spot-checks against browse index entries, and force a rebuild when corruption is detected.

## Playback auto-advance under lock/background

### Completion signal decision (2026-02)

Primary signal: **duration-based due time** computed in JS (from Songlengths / HVSC metadata / fallback duration).

Why:

- The published C64U REST API spec in `docs/c64/c64u-openapi.yaml` documents runner _start_ endpoints (e.g. `/v1/runners:sidplay`) but does not expose a reliable runner/player state endpoint that can be polled for an authoritative "finished" signal.
- WebView timers are the only cross-platform completion mechanism available in the browser layer.

Secondary watchdog (Android only): **foreground service dueAtMs watchdog**.

Why:

- On some devices and power modes, WebView JS timers may be throttled while backgrounded or locked.
- A foreground service + partial wakelock reduces throttling and provides a secondary wake-up path.

### How it works

- The playback controller assigns an `autoAdvanceGuard` with an absolute `dueAtMs` for song categories.
- `PlayFilesPage` reconciles playback state via `syncPlaybackTimeline()`:
  - Updates elapsed counters.
  - If `Date.now() >= guard.dueAtMs` and the guard is still valid, it triggers `handleNext('auto')` immediately.
- Reconciliation triggers:
  - A periodic interval while playing.
  - `visibilitychange`, `focus`, and `pageshow` when the app returns to the foreground.
  - Android watchdog event `backgroundAutoSkipDue` emitted by the BackgroundExecution foreground service.

### OEM battery constraints

Even foreground services can be constrained by OEM power management (Doze, App Standby buckets, aggressive battery savers).

Expected behavior:

- If `BackgroundExecution.start()` fails or the service is killed, playback continues using JS-only reconciliation.
- Failures are logged with lifecycle state and failure classification to aid triage.

### Manual validation (Maestro / ADB)

Lock/unlock cannot be fully validated in CI. For local Android validation:

1. Start playback on the Play page with a short-duration SID.
2. Lock the device (example): `adb shell input keyevent 26`.
3. Wait until after the track duration.
4. Unlock the device.
5. Verify the playlist advanced exactly once.

If you create/update a Maestro flow for this, follow `docs/testing/maestro.md` and keep the flow runnable locally.

For productionization evidence runs (physical device + startup KPIs), use `docs/testing/physical-device-matrix.md` and execute:

```bash
npm run fixtures:local-source
bash scripts/startup/stage-local-assets-adb.sh
npm run startup:baseline
npm run startup:gate
npm run startup:gate:hvsc
```

The local-source fixture set (`tests/fixtures/local-source-assets`) is deterministic and generated by `scripts/generate-local-source-fixtures.mjs`. Regenerate it whenever fixture provenance or format details need to be refreshed.

## UI typography stability

Root cause (resolved): the app bar and several UI labels used the `font-mono` class, but JetBrains Mono is not bundled. When styles re-applied after interactions, browsers swapped to the default monospace fallback, causing visible font shifts and header height changes. The fix standardizes UI labels/values on the sans-serif stack (`Inter` → `Arial` → system) and removes monospace usage from standard UI elements.

VS Code workspace settings in `.vscode/settings.json` enable:

- format on save
- ESLint fix on save
- TypeScript/JavaScript: built-in formatter + ESLint fixes
- YAML and GitHub workflow YAML: Prettier (2-space indent, double quotes)
- JSON/Markdown: built-in VS Code formatters
- Kotlin: format on save is enabled; no repo-enforced Kotlin formatter is configured

## Diagnostics logging contract

- App-level logging uses a single structured path via `src/lib/diagnostics/logger.ts` and `src/lib/logging.ts`.
- Canonical log envelope remains:
  - `id`, `level`, `message`, `timestamp`, `details`
- Context keys in `details` use runtime trace/action names:
  - `correlationId`, `origin`, `lifecycleState`, `sourceKind`, `localAccessMode`,
    `trackInstanceId`, `playlistItemId`, `actionName`, `component`
- Error payload in `details` uses canonical shape:
  - `error: { name, message, stack }`
  - Legacy compatibility fields (`errorName`, `errorStack`, string `error`) remain readable in existing data.

### Diagnostics tabs semantics

- **Logs** tab: all levels (`debug`, `info`, `warn`, `error`).
- **Errors** tab: `warn` + `error`.

### Native log mirroring

- Android plugins/services mirror structured logs to JS diagnostics via `DiagnosticsBridge`.
- Native logs continue to write to logcat and are additionally forwarded with trace-context fields when available.

## Mock timing profile

- The external Node mock server and the Android in-app demo server now share one ordered timing profile definition from `android/app/src/main/assets/mock-timing-profile.json`.
- The profile now contains explicit rules for the full documented safe REST surface from `docs/c64/c64u-openapi.yaml`, plus estimated timings for the small set of destructive or non-recoverable endpoints that were intentionally not live-probed.
- The profile defines endpoint classes, deterministic jitter ranges, regex-capable route matching, and fallback fault-mode timing so Android demo mode and realistic mock clients observe the same request pacing model.
- Both implementations serialize request handling through a single request-processing lane. This preserves request order under concurrent client activity and makes rate-limit regressions reproducible.
- The profile is calibrated from live C64U measurements captured on 2026-03-12 against hostname `c64u` using five rebooted samples per safe endpoint series. Probe and stream/file artifacts are currently stored under `docs/c64/measurements/mock-timing-calibration-probes-2026-03-12.json` and `docs/c64/measurements/mock-timing-calibration-streams-files-2026-03-12.json`.
- Measured medians now include, for example: `OPTIONS /` 29.6 ms, `GET /v1/version` 15.5 ms, `GET /v1/info` 15.5 ms, `PUT /v1/runners:run_prg` 1987.0 ms, `PUT /v1/drives/b:mount` about 753-766 ms across the earlier rebooted mount probe, `PUT /v1/streams/debug:start` 1017.2 ms, `GET /v1/files/{path}:info` 34.9 ms, and `PUT /v1/files/{path}:create_dnp` 981.8 ms.
- `OPTIONS` now has its own timing class because the live device is consistently slower there than on `GET /v1/info` and `GET /v1/version`.
- Drive mutations no longer share one generic class. The shared profile distinguishes list, mount, reset, remove, power, ROM load, and set-mode paths because live response times differ by orders of magnitude.
- Live `PUT /v1/drives/b:mount` response latency on the physical device measured `752.8`, `766.2`, `757.6`, `757.9`, and `758.5` ms across five rebooted samples. Polling `/v1/drives` after each mount showed the mounted image became observable at the same instant as the HTTP response within probe resolution, so the mock does not add an extra asynchronous completion delay for drive mount.
- This synchronous mount behavior matches the checked-in 1541Ultimate firmware path: `route_drives.cc` calls `SubsysCommand::execute()`, which blocks on the drive subsystem mutex, and `C1541::executeCommand()` performs `fopen`, `mount_d64` or `mount_g64`, drive state updates, and `drive_reset(0)` before returning.
- The timing probe script now records both REST response latency and activity-completion latency. For operations without a dedicated completion observer, completion currently defaults to response time; drive mount uses explicit `/v1/drives` polling.
- The Node mock has two timing modes:
  - `realistic`: uses the shared production-like timings from the JSON profile.
  - `fast`: scales those delays down for low-value web/unit scenarios while preserving ordering and relative endpoint cost.
- The Android in-app demo mock always uses the realistic timing profile. The Node mock defaults to `fast`, and critical Playwright flows opt into `realistic` explicitly.

## Playback volume preview interval

- Playback volume drag previews use the persisted app setting `c64u_volume_slider_preview_interval_ms`.
- Default: `200` ms. Allowed range: `100`–`500` ms.
- The Play page uses the same interval for slider preview coalescing and REST preview suppression, so a long interval deterministically collapses rapid drags into a single final commit.

## build - One-stop build tool

All common development tasks use `./build`:

### Build variants

```bash
./build                  # Full build: deps, build, web + Android unit tests, APK
./build --skip-tests     # Skip all tests
./build --skip-apk       # Build without APK generation
```

### Testing

```bash
./build --test-unit      # Unit tests only (vitest)
./build --test-e2e       # E2E tests only (Playwright, no screenshots)
./build --test-e2e-ci    # Full CI mirror: screenshots + e2e + validation
./build --test-e2e --validate-evidence  # Validate Playwright evidence structure
./build --test-unit --android-tests  # Run Android instrumentation tests (requires device/emulator)
./build --test-unit --coverage       # Web + Android coverage checks
./build --test-fuzz      # Fuzz Test runner (mock target only)
./build --test-contract --c64u-target mock --contract-mode safe --contract-auth off  # Contract test harness
```

Screenshot runs now prune pixel-identical PNG changes automatically (metadata-only churn), including files accidentally staged during local runs.

### Android

```bash
./build --emulator       # Launch Android emulator
./build --skip-tests --install-apk  # Fast local debug APK build/install for one attached device
./build --install-apk        # Build and install debug APK to connected device
./build --install-apk --apk-variant release  # Build and install release APK
./build --device-id R5C... --install-apk  # Install to specific device
./build --test-smoke          # Run emulator smoke tests (mock target only)
./build --test-smoke --c64u-target real  # Run mock + real target smoke tests
./build --test-smoke --c64u-target real --c64u-host C64U
./build --test-smoke --c64u-target real --c64u-host auto  # External mock for emulator
```

Notes:

- `./build --test-maestro-*` auto-starts the Android emulator if none is running and uses it unless `--test-device-id` is provided.
- `./build --install-apk` defaults to the debug APK. Use `--apk-variant release` to install the release APK instead. Release builds require the Android signing config to be present.
- `./build --skip-tests --install-apk` is the fast local deploy path: it skips repository formatting, skips `npm install` when lockfiles are already current, syncs Capacitor to Android only, and auto-selects the sole attached real device or sole `9B0*` device.

Read `docs/testing/maestro.md` before writing or editing Maestro flows.

You can also run the Maestro flows directly from repo root:

```bash
maestro test .maestro
```

Maestro smoke evidence (screenshots + logs + meta) is written to:

```text
test-results/evidence/maestro/<flow-name>/<deviceType>/
```

Raw Maestro runner output is written to:

```text
test-results/maestro/
```

### Screenshots

```bash
./build --screenshots    # Update app screenshots in docs/img
./build --screenshots-only  # Capture screenshots only (no tests or APK)
```

Notes:

- `--screenshots` keeps the default full pipeline and then captures screenshots.
- `--screenshots-only` skips unit tests, E2E tests, and Android builds.
- `--test-e2e` runs Playwright without screenshots.
- `--test-e2e-ci` mirrors CI (screenshots + E2E + evidence validation).
- Screenshot output is organized under page folders in `docs/img/app/`, with section captures written as page-specific PNG files such as `docs/img/app/home/sections/01-system-info-to-cpu-ram.png`.

### Video walkthrough

```bash
./build --video   # Record a Playwright walkthrough video
```

Notes:

- Video output is written to `test-results/evidence/playwright/<testId>/<deviceId>/video.webm`.
- The walkthrough is driven by `playwright/video.spec.ts` and tagged with `@video`.

## Test architecture

### Unit tests (Vitest)

Location: `tests/unit/` and `src/**/*.{test,spec}.{ts,tsx}`

Run:

```bash
./build --test-unit
```

### E2E tests (Playwright)

Location: `playwright/*.spec.ts`

Key concepts:

- Strict UI monitoring: tests fail on console warnings/errors
- Evidence folders: `test-results/evidence/playwright/<testId>/<deviceId>/`
- Numbered screenshots: `01-step.png`, `02-step.png`, etc.
- Video recording: `video.webm` per test
- Trace files: `trace.zip` for debugging
- Trace opt-ins:
  - `enableTraceAssertions(testInfo)` for in-test semantic trace assertions
  - `enableGoldenTrace(testInfo)` for curated golden trace compare/record flow (registry-gated)
  - They are independent; use both when a test needs assertion coverage plus golden regression coverage

Run:

```bash
./build --test-e2e           # E2E only
./build --test-e2e-ci        # Full CI mirror
./build --test-e2e --validate-evidence  # Validate evidence structure
```

Evidence structure:

```text
test-results/
  evidence/
    playwright/
      <testId>/
        <deviceId>/
          screenshots/
            01-<step>.png
            02-<step>.png
          video.webm
          trace.zip
          error-context.md  (only on failure)
          meta.json
playwright-report/
  index.html
```

Android emulator smoke evidence:

```text
test-results/
  maestro/                 # raw Maestro output (runner-owned)
  evidence/
    maestro/
      <flow-name>/
        <deviceType>/
          screenshots/
            01-<step>.png
            02-<step>.png
          video.mp4         # optional (only if recorded)
          error-context.md
          meta.json
```

Android emulator smoke tests are Maestro flows under `.maestro/` (read `docs/testing/maestro.md` before editing):

```text
.maestro/
  smoke-launch.yaml
  smoke-full-app-local-picker.yaml
  smoke-sid-player-notifications.yaml
  subflows/
    launch-and-wait.yaml
    common-navigation.yaml
```

Each flow is a standalone smoke test; shared steps live in subflows.

### Android JVM + instrumentation tests

Location: `android/app/src/test/java/`

Run:

```bash
./build
./build --android-tests
```

## Evidence validation

Validate that all test evidence folders have correct structure:

```bash
./build --validate-evidence
node scripts/validate-android-emulator-evidence.mjs
```

Checks:

- Every folder has at least one PNG
- All files have valid signatures (PNG/MP4/WEBM/ZIP)
- No zero-byte files

## CI workflow

CI runs on every push with two parallel jobs:

1. **Web tests** (unit + Playwright) producing Playwright evidence + report
2. **Android build** (Gradle tests + APK/AAB)

Artifacts:

- `playwright-test-results` - Evidence folders + raw Playwright outputs
- `playwright-report` - HTML test report
- `c64commander-<version>-debug.apk` - Debug APK (version resolved from tag/env/package.json)
- Release APK/AAB artifacts on tag builds when signing secrets are present (named `c64commander-<version>.apk`)

Tag releases:

A tag push starts the android, ios and manual workflows independently. Each of them first makes sure a draft GitHub release exists for the tag (`scripts/release/ensure-draft-release.mjs`), uploads its assets into that draft, and then runs `scripts/release/publish-when-complete.mjs`. That script publishes the draft only when every required asset is attached: the APK, the Next/Prev APK and, for variants that publish to Google Play, the AAB of each variant in `repo.publish_defaults.release`; the IPA of the default variant; and the manual PDF for tags that match the filter in `manual.yaml`. A workflow that finishes before the others reports what is still missing and leaves the release as a draft, so the last workflow to finish publishes it. Release candidates (`-rc` tags) are created and published as prereleases. Nothing modifies a release after it is published, so the repository can enable GitHub immutable releases. If one workflow fails, the release stays a draft; re-running the failed job attaches the missing asset and publishes.

Performance notes:

- `PLAYWRIGHT_SKIP_BUILD=1` lets Playwright reuse a prebuilt `dist/` (build first).
- `PLAYWRIGHT_WORKERS` overrides Playwright worker count (default caps at 4).
- `GRADLE_MAX_WORKERS` caps Gradle workers (used by `build` and CI).
- The workflow supports a `package_manager` input for `workflow_dispatch` to compare `npm` vs `bun` install speed.

## CI + Coverage

Local reproduction (web coverage):

```bash
npm install
npm run test:coverage
VITE_COVERAGE=true VITE_ENABLE_TEST_PROBES=1 npm run build
VITE_COVERAGE=true npm run test:e2e
npx nyc report --temp-dir .nyc_output --report-dir coverage/e2e --reporter=lcov --reporter=text-summary
npx lcov-result-merger "coverage/{lcov.info,e2e/lcov.info}" coverage/lcov-merged.info
EXPECT_WEB_COVERAGE=1 node scripts/verify-coverage-artifacts.mjs
COVERAGE_MIN=93 COVERAGE_MIN_BRANCH=85 node scripts/check-coverage-threshold.mjs
```

Local reproduction (Android coverage):

```bash
./build --coverage
```

Coverage outputs:

- Unit coverage: `coverage/lcov.info`
- E2E coverage: `coverage/e2e/lcov.info`
- Merged coverage (Codecov): `coverage/lcov-merged.info`
- Android Jacoco XML: `android/app/build/reports/jacoco/jacocoTestReport/jacocoTestReport.xml`

CI guardrails:

- `scripts/verify-coverage-artifacts.mjs` fails if expected coverage files are missing or empty.
- `scripts/check-coverage-threshold.mjs` enforces minimum line/branch coverage (default 91%).
- `scripts/report-coverage.mjs` lists lowest-covered files to target for additional tests.

Download artifacts:

```bash
gh run list --workflow android.yaml --limit 5
gh run download <run-id> --name playwright-evidence --dir /tmp/c64-evidence
gh run download <run-id> --name playwright-report --dir /tmp/c64-report
```

Validate downloaded evidence:

```bash
cd /tmp/c64-evidence
node /path/to/c64commander/scripts/validate-playwright-evidence.mjs
```

## Mock mode (internal testing)

The app includes a developer mode with mocked C64U REST + FTP servers:

1. Open Settings → About section
2. Tap 7 times quickly to unlock developer mode
3. Enable "Mock C64U" toggle
4. App connects to 127.0.0.1 with fixture-backed mock servers

Fixtures:

- REST config: `tests/mocks/mockC64Server.ts`
- FTP files: `playwright/fixtures/ftp-root/`

## FTP bridge overrides (Settings)

When troubleshooting FTP connectivity, the Settings → Connection page includes fields for:

- **FTP port** (default 21)
- **FTP bridge URL** (optional proxy/bridge)

These overrides are stored locally and take effect immediately for FTP listings and transfers.

## Project structure

```text
src/
  components/       # React components (UI, disks, lists, item selection)
  hooks/            # React hooks (TanStack Query + custom hooks)
  lib/              # Core logic modules
    c64api.ts       # C64U REST API client
    config/         # Configuration utilities
    disks/          # Disk management logic
    hvsc/           # HVSC (High Voltage SID Collection) support
    native/         # Capacitor native bridge interfaces
    playback/       # File playback routing
    sid/            # SID music utilities
    sources/        # Song source abstractions
  pages/            # Route pages (Home, Config, Play, Disks, Settings, Docs)
  types/            # TypeScript type definitions

playwright/         # E2E tests (Playwright)
tests/              # Unit tests (Vitest)
android/            # Android/Capacitor project + JVM tests
docs/                # Documentation
scripts/            # Build and test scripts
.maestro/           # Maestro smoke tests (Android emulator)
```

## Architecture diagrams

### Overall app architecture

```mermaid
flowchart TB
  subgraph UI["React UI Layer"]
    Pages["Pages<br/>(Home, Config, Play, Disks, Settings, Docs)"]
    Components["Components<br/>(TabBar, AppBar, QuickActionCard, etc.)"]
  end

  subgraph State["State Management"]
    Query["TanStack Query<br/>(useQuery, useMutation)"]
    LocalStorage["localStorage<br/>(settings, configs)"]
  end

  subgraph Lib["Core Libraries"]
    API["c64api.ts<br/>(REST client)"]
    Playback["playback/<br/>(routing, autostart)"]
    HVSC["hvsc/<br/>(service, ingestion)"]
    Config["config/<br/>(app settings, SID control)"]
    Disks["disks/<br/>(mount, grouping)"]
  end

  subgraph Native["Native Bridges"]
    Capacitor["Capacitor<br/>(web-to-native)"]
    FTP["FtpClient<br/>(FTP operations)"]
    FolderPicker["FolderPicker<br/>(file selection)"]
    FeatureFlags["FeatureFlags<br/>(feature toggles)"]
  end

  subgraph Android["Android Layer"]
    App["C64 Commander<br/>(MainActivity)"]
    Plugins["Native Plugins<br/>(Kotlin/Java)"]
  end

  Pages --> Components
  Components --> Query
  Pages --> Query
  Query --> API
  Query --> Playback
  Query --> HVSC
  Query --> Config
  Query --> Disks
  API --> Capacitor
  Playback --> Capacitor
  HVSC --> Capacitor
  Capacitor --> FTP
  Capacitor --> FolderPicker
  Capacitor --> FeatureFlags
  FTP --> Plugins
  FolderPicker --> Plugins
  FeatureFlags --> Plugins
  Plugins --> App
```

### C64 Ultimate interaction flow

```mermaid
sequenceDiagram
  participant App as "C64 Commander App"
  participant API as "c64api.ts"
  participant HTTP as "CapacitorHttp"
  participant C64U as "C64 Ultimate REST API"
  participant FTP as "C64U FTP Server"

  Note over App, C64U: Connection Discovery
  App->>API: getDefaultBaseUrl() / resolveDeviceHostFromStorage()
  API-->>App: baseUrl (http://c64u)

  Note over App, C64U: Device Info Fetch
  App->>API: getInfo()
  API->>HTTP: GET /?J={"cmd":"info"}
  HTTP->>C64U: HTTP Request
  C64U-->>HTTP: JSON Response
  HTTP-->>API: DeviceInfo
  API-->>App: deviceInfo

  Note over App, C64U: Configuration
  App->>API: getCategories()
  API->>HTTP: GET /?J={"cmd":"config","op":"list"}
  HTTP->>C64U: HTTP Request
  C64U-->>HTTP: JSON Response
  HTTP-->>API: ConfigResponse
  API-->>App: config categories

  App->>API: updateConfig(category, item, value)
  API->>HTTP: POST /?J={"cmd":"config","op":"set",...}
  HTTP->>C64U: HTTP Request
  C64U-->>HTTP: JSON Response
  HTTP-->>API: status
  API-->>App: success/error

  Note over App, C64U: Drive Operations
  App->>API: mountDrive(8, diskImage)
  API->>HTTP: POST /?J={"cmd":"drive","op":"mount",...}
  HTTP->>C64U: HTTP Request
  C64U-->>HTTP: JSON Response
  HTTP-->>API: status
  API-->>App: success/error

  Note over App, C64U: File Upload (FTP)
  App->>FTP: connect(host, port, username, password)
  FTP-->>App: connected
  App->>FTP: uploadFile(remotePath, localContent)
  FTP->>C64U: FTP STOR
  C64U-->>FTP: success
  FTP-->>App: upload complete

  Note over App, C64U: File Playback
  App->>API: playFile(fileType, filePath)
  API->>HTTP: POST /?J={"cmd":"run",...}
  HTTP->>C64U: HTTP Request
  C64U-->>HTTP: JSON Response
  HTTP-->>API: status
  API-->>App: playback started
```

### Testing architecture

```mermaid
flowchart TB
  subgraph Local["Local Development"]
    LBuild["npm run cap:build"]
    LTest["npm run test"]
    LE2E["npm run test:e2e"]
    LSmoke["build --test-smoke"]
  end

  subgraph CI["GitHub Actions CI"]
    CIBuild["Web Build (Vite)"]
    CIUnit["Unit Tests (Vitest)"]
    CIE2E["E2E Tests (Playwright - 8 shards)"]
    CIScreenshots["Screenshot Tests"]
    CIAndroidBuild["Android Build (Gradle)"]
    CIAndroidTest["Android Tests (JUnit)"]
    CICoverage["Coverage Merge & Upload"]
  end

  subgraph TestTypes["Test Types"]
    Unit["Unit Tests<br/>(Vitest)"]
    E2E["E2E Tests<br/>(Playwright)"]
    Screenshots["Screenshot Tests<br/>(Playwright)"]
    Android["Android Tests<br/>(JUnit)"]
    Maestro["Maestro Smoke<br/>(Android Emulator)"]
    Fuzz["Fuzz Test<br/>(Playwright)"]
  end

  subgraph Evidence["Test Evidence"]
    Screenshots["PNG Screenshots"]
    Videos["WebM/MP4 Videos"]
    Traces["Playwright Traces"]
    Coverage["Coverage Reports"]
  end

  LBuild --> Unit
  LBuild --> E2E
  LBuild --> Screenshots
  LBuild --> Maestro

  CIBuild --> CIUnit
  CIBuild --> CIE2E
  CIBuild --> CIScreenshots
  CIBuild --> CIAndroidBuild
  CIAndroidBuild --> CIAndroidTest

  CIUnit --> Unit
  CIE2E --> E2E
  CIScreenshots --> Screenshots
  CIAndroidTest --> Android

  Unit --> Coverage
  E2E --> Screenshots
  E2E --> Videos
  E2E --> Traces
  Screenshots --> Evidence
  Android --> Coverage
```

### Testing interactions with app

```mermaid
flowchart LR
  subgraph TestFrameworks["Testing Frameworks"]
    Vitest["Vitest"]
    Playwright["Playwright"]
    Maestro["Maestro"]
    JUnit["JUnit"]
  end

  subgraph AppComponents["App Components Under Test"]
    Hooks["React Hooks"]
    API["c64api.ts"]
    Pages["Pages"]
    Components["Components"]
  end

  subgraph Mocking["Mock Layer"]
    MockC64U["MockC64U<br/>(REST mock server)"]
    MockFTP["MockFtpServer<br/>(FTP mock server)"]
    MockHVSC["MockHVSCServer<br/>(HVSC mock server)"]
  end

  subgraph Fixtures["Test Fixtures"]
    PlaywrightFixtures["playwright/fixtures/"]
    HVSCFixtures["android/test/fixtures/hvsc/"]
    FTPFixtures["playwright/fixtures/ftp-root/"]
  end

  Vitest --> Hooks
  Vitest --> API
  Vitest --> Components

  Playwright --> Pages
  Playwright --> Components
  Playwright --> MockC64U
  Playwright --> MockFTP
  Playwright --> MockHVSC

  Maestro --> App["Installed App"]
  Maestro --> MockC64U

  JUnit --> Plugins["Android Plugins"]
  JUnit --> Fixtures

  MockC64U --> PlaywrightFixtures
  MockFTP --> FTPFixtures
  MockHVSC --> HVSCFixtures
```

## Code conventions

- **TypeScript** for all app source code, with React hooks rather than class components
- **Naming**:
  - React components and page files use PascalCase
  - Hooks are camelCase and begin with `use`
  - Utility and service modules use camelCase
  - Tests use `*.test.ts` or `*.test.tsx`
- **Imports**:
  - Prefer the `@/` alias for `src/*`
  - Keep external imports before internal alias imports
- **State and UI**:
  - TanStack Query for server state
  - Tailwind CSS plus Radix/shadcn-style components for UI
- **Errors and logging**:
  - Do not swallow caught exceptions
  - Re-throw with context or log through the structured logging path in `src/lib/logging.ts` / `src/lib/diagnostics/logger.ts`
- **Tests**:
  - Vitest for unit/component tests
  - Playwright for web E2E
  - Maestro for Android device/emulator flows where applicable

## Current structural hotspots

These are current implementation risks, not future proposals:

- TypeScript remains intentionally non-strict in `tsconfig.json` (`noImplicitAny: false`, `strictNullChecks: false`)
- Several large files still carry above-average change risk:
  - `src/pages/PlayFilesPage.tsx` (1218 lines)
  - `src/pages/SettingsPage.tsx` (1899 lines)
  - `src/components/disks/HomeDiskManager.tsx` (2055 lines)
- `tests/unit/pages/PlayFilesPage.test.tsx` is still only a harness placeholder, so Play-page regressions rely heavily on lower-level tests plus Playwright/Maestro coverage

## Adding E2E tests

1. Create test file in `playwright/*.spec.ts`
2. Use helper functions from `playwright/testArtifacts.ts`:
   - `startStrictUiMonitoring(page, testInfo)` in beforeEach
   - `attachStepScreenshot(page, testInfo, 'step-name')` for screenshots
   - `assertNoUiIssues(page, testInfo)` in afterEach
   - `finalizeEvidence(page, testInfo)` in afterEach
   - `allowWarnings(testInfo, 'reason')` for expected errors

Example:

```typescript
import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { assertNoUiIssues, attachStepScreenshot, finalizeEvidence, startStrictUiMonitoring } from "./testArtifacts";

test.describe("My feature", () => {
  test.beforeEach(async ({ page }: { page: Page }, testInfo) => {
    await startStrictUiMonitoring(page, testInfo);
  });

  test.afterEach(async ({ page }: { page: Page }, testInfo) => {
    try {
      await assertNoUiIssues(page, testInfo);
    } finally {
      await finalizeEvidence(page, testInfo);
    }
  });

  test("does something", async ({ page }: { page: Page }, testInfo) => {
    await page.goto("/");
    await attachStepScreenshot(page, testInfo, "initial-state");

    await page.click('[data-testid="my-button"]');
    await attachStepScreenshot(page, testInfo, "after-click");

    await expect(page.locator('[data-testid="result"]')).toBeVisible();
    await attachStepScreenshot(page, testInfo, "final-state");
  });
});
```

## Troubleshooting

### Playwright install fails

```bash
npx playwright install
```

### Android build fails with Gradle errors

```bash
cd android
./gradlew clean
cd ..
./build
```

### Tests fail with "Port 4173 already in use"

```bash
lsof -i :4173  # Find process
kill <PID>     # Kill it
```

### Evidence validation fails

Check for missing videos or corrupted files:

```bash
find test-results/evidence/playwright -name "video.webm" | wc -l  # Should match test count
find test-results/evidence/playwright -name "*.png" -size 0       # Should be empty
```

## Contributing

1. Create feature branch
2. Make changes
3. Run full build: `./build --test-e2e-ci`
4. Ensure all tests pass
5. Commit and push
6. Create pull request
7. Wait for CI to pass

## Release process

Releases are created via GitHub Actions on tag push:

```bash
git tag v0.2.0
git push origin v0.2.0
```

CI builds the release assets into a draft release and publishes it once every asset is attached (see "Tag releases" under CI workflow).

Android release checklist notes:

- Keep `server.androidScheme = "http"` in `capacitor.config.ts`.
- Keep `plugins.CapacitorHttp.enabled = true` in `capacitor.config.ts`.
- Treat any rollback of either Android transport setting as a release blocker until real-device connectivity is revalidated against `/v1/info` and `/v1/configs`.
