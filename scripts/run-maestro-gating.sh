#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_ID="uk.gleissner.c64commander"
APP_MAIN_ACTIVITY="$APP_ID/.MainActivity"
DEFAULT_APK="$ROOT_DIR/android/app/build/outputs/apk/debug/app-debug.apk"
RAW_OUTPUT_DIR="$ROOT_DIR/test-results/maestro"
EVIDENCE_DIR="$ROOT_DIR/test-results/evidence/maestro"
C64U_TARGET="${C64U_TARGET:-mock}"
C64U_HOST="${C64U_HOST:-C64U}"

APK_PATH="$DEFAULT_APK"
AVD_NAME="${ANDROID_AVD_NAME:-c64-ci}"
API_LEVEL="${ANDROID_API_LEVEL:-34}"
SYSTEM_IMAGE="${ANDROID_SYSTEM_IMAGE:-system-images;android-34;google_apis;x86_64}"
DEVICE_PROFILE="${ANDROID_DEVICE_PROFILE:-pixel_6}"
AVD_RAM_MB="${ANDROID_AVD_RAM_MB:-3072}"
AVD_HEAP_MB="${ANDROID_AVD_HEAP_MB:-512}"
AVD_CPU_CORES="${ANDROID_AVD_CPU_CORES:-4}"
AVD_CPU_FREQ_MHZ="${ANDROID_AVD_CPU_FREQ_MHZ:-2000}"
AVD_LOW_RAM="${ANDROID_AVD_LOW_RAM:-no}"
ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
EMULATOR_HEADLESS="${EMULATOR_HEADLESS:-1}"
EMULATOR_PORT="${EMULATOR_PORT:-5556}"
SKIP_BUILD=0
SKIP_EMULATOR_START=0
DEVICE_ID=""

BOOT_TIMEOUT_SECS=${BOOT_TIMEOUT_SECS:-180}
BOOT_POLL_SECS=${BOOT_POLL_SECS:-3}
INSTALL_TIMEOUT_SECS=${INSTALL_TIMEOUT_SECS:-90}
MAESTRO_TIMEOUT_SECS=${MAESTRO_TIMEOUT_SECS:-300}
AUTOMATION_READY_TIMEOUT_SECS=${AUTOMATION_READY_TIMEOUT_SECS:-20}
POWER_STAYON_ENABLED=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --apk-path <path>           Path to debug APK
  --avd-name <name>           AVD name (default: $AVD_NAME)
  --api-level <level>         Android API level (default: $API_LEVEL)
  --system-image <id>         SDK system image (default: $SYSTEM_IMAGE)
  --device-profile <name>     AVD device profile (default: $DEVICE_PROFILE)
  --device-id <serial>        Use existing device/emulator ID (skip AVD start)
  --skip-build                Skip cap:build and android:apk
  --skip-emulator-start       Assume emulator is already running
  --headful                   Launch emulator with UI window
  -h, --help                  Show this help
EOF
}

log() {
  echo "[$(date -u +"%Y-%m-%dT%H:%M:%SZ")] $*" >&2
}

cleanup_maestro_processes() {
  local port="7001"
  local deadline
  local pids
  pids=$(ps -eo pid=,cmd= | awk '/\.maestro\// {print $1}')
  if [[ -n "$pids" ]]; then
    log "Stopping stale Maestro process(es): $pids"
    for pid in $pids; do
      kill "$pid" >/dev/null 2>&1 || true
    done
  fi
  if command -v ss >/dev/null 2>&1; then
    pids=$(ss -ltnp 2>/dev/null | awk -v port=":${port}" '$4 ~ port {print $NF}' | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | sort -u)
    if [[ -n "$pids" ]]; then
      log "Stopping process(es) holding port ${port}: $pids"
      for pid in $pids; do
        kill "$pid" >/dev/null 2>&1 || true
      done
    fi
  fi
  deadline=$((SECONDS + 5))
  if command -v ss >/dev/null 2>&1; then
    while [[ $SECONDS -lt $deadline ]]; do
      if ! ss -ltnp 2>/dev/null | grep -q ":${port} "; then
        break
      fi
      sleep 1
    done
  else
    sleep 1
  fi
}

cleanup_device_state() {
  if [[ "$POWER_STAYON_ENABLED" == "1" && -n "$DEVICE_ID" ]]; then
    adb -s "$DEVICE_ID" shell "svc power stayon false" >/dev/null 2>&1 || true
  fi
}

get_current_focus_window() {
  local focus
  focus=$(adb -s "$1" shell "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'" 2>/dev/null | tr -d '\r' || true)
  printf '%s' "$focus"
}

is_keyguard_showing() {
  local status
  status=$(adb -s "$1" shell "dumpsys window policy | grep -E 'isStatusBarKeyguard|mShowingLockscreen|mDreamingLockscreen'" 2>/dev/null | tr -d '\r' || true)
  [[ "${status,,}" == *"=true"* ]]
}

unlock_device() {
  local serial="$1"
  adb -s "$serial" shell "svc power stayon usb" >/dev/null 2>&1 || true
  POWER_STAYON_ENABLED=1
  adb -s "$serial" shell input keyevent 224 >/dev/null 2>&1 || true
  adb -s "$serial" shell wm dismiss-keyguard >/dev/null 2>&1 || true
  adb -s "$serial" shell input keyevent 82 >/dev/null 2>&1 || true
  adb -s "$serial" shell input keyevent 4 >/dev/null 2>&1 || true
}

ensure_device_ready_for_automation() {
  local serial="$1"
  local deadline=$(( $(date +%s) + AUTOMATION_READY_TIMEOUT_SECS ))
  local focus=""
  while [[ $(date +%s) -lt $deadline ]]; do
    unlock_device "$serial"
    adb -s "$serial" shell am start -W -n "$APP_MAIN_ACTIVITY" >/dev/null 2>&1 || true
    sleep 1
    focus=$(get_current_focus_window "$serial")
    if ! is_keyguard_showing "$serial" && [[ "$focus" == *"$APP_ID"* ]]; then
      return 0
    fi
  done
  echo "Device preflight failed: app not focused or keyguard still active (focus=${focus:-unknown})" >&2
  return 1
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing command: $1" >&2
    exit 1
  fi
}

write_timing() {
  local key="$1"
  local value="$2"
  mkdir -p "$RAW_OUTPUT_DIR"
  echo "${key}=${value}" >> "$RAW_OUTPUT_DIR/timings.txt"
}

run_with_timeout() {
  local timeout_secs="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$timeout_secs" "$@"
    return $?
  fi
  "$@"
}

sed_inplace() {
  local expr="$1"
  local file="$2"
  local tmp
  tmp="$(mktemp)" || return 1
  if sed "$expr" "$file" > "$tmp"; then
    mv "$tmp" "$file"
  else
    rm -f "$tmp"
    return 1
  fi
}

resolve_sdk_dir() {
  if [[ -n "${ANDROID_SDK_ROOT:-}" ]]; then
    echo "$ANDROID_SDK_ROOT"
    return
  fi
  if [[ -n "${ANDROID_HOME:-}" ]]; then
    echo "$ANDROID_HOME"
    return
  fi
  if [[ -d "$HOME/Android/Sdk" ]]; then
    echo "$HOME/Android/Sdk"
    return
  fi
  local props="$ROOT_DIR/android/local.properties"
  if [[ -f "$props" ]]; then
    local sdk_dir
    sdk_dir=$(grep -E '^sdk.dir=' "$props" | head -n 1 | cut -d= -f2-)
    if [[ -n "$sdk_dir" ]]; then
      sdk_dir="${sdk_dir//\\/:}"
      echo "$sdk_dir"
      return
    fi
  fi
  echo "$HOME/Android/Sdk"
}

configure_sdk_env() {
  local sdk_dir="$1"
  export ANDROID_SDK_ROOT="$sdk_dir"
  export ANDROID_HOME="$sdk_dir"
  export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
}

configure_java_env() {
  if [[ -n "${JAVA_HOME:-}" && -x "${JAVA_HOME}/bin/java" ]]; then
    local current_version
    current_version=$("${JAVA_HOME}/bin/java" -version 2>&1 | awk -F'"' '/version/{print $2}')
    local major=${current_version%%.*}
    if [[ "$major" =~ ^[0-9]+$ && "$major" -le 17 ]]; then
      export PATH="$JAVA_HOME/bin:$PATH"
      return
    fi
  fi
  local candidates=(
    "/usr/lib/jvm/java-17-openjdk-amd64"
    "/usr/lib/jvm/java-1.17.0-openjdk-amd64"
    "/usr/lib/jvm/openjdk-17"
  )
  for candidate in "${candidates[@]}"; do
    if [[ -x "${candidate}/bin/java" ]]; then
      export JAVA_HOME="$candidate"
      export PATH="$JAVA_HOME/bin:$PATH"
      return
    fi
  done
}

wait_for_boot() {
  local serial="$1"
  local deadline=$(( $(date +%s) + BOOT_TIMEOUT_SECS ))
  log "Waiting for emulator to boot (timeout ${BOOT_TIMEOUT_SECS}s)..."
  while [[ $(date +%s) -lt $deadline ]]; do
    if adb -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' | grep -q "1"; then
      if adb -s "$serial" shell getprop init.svc.bootanim 2>/dev/null | tr -d '\r' | grep -q "stopped"; then
        return 0
      fi
    fi
    sleep "$BOOT_POLL_SECS"
  done
  return 1
}

wait_for_device() {
  local target_serial="${1:-}"
  local deadline=$(( $(date +%s) + BOOT_TIMEOUT_SECS ))
  log "Waiting for adb device to become available..."
  while [[ $(date +%s) -lt $deadline ]]; do
    local serial
    if [[ -n "$target_serial" ]]; then
      serial=$(adb devices | awk -v target="$target_serial" 'NR>1 && $1==target && $2=="device" {print $1; exit}')
    else
      serial=$(adb devices | awk 'NR>1 && $2=="device" {print $1; exit}')
    fi
    if [[ -n "$serial" ]]; then
      log "adb device detected: $serial"
      return 0
    fi
    sleep 2
  done
  return 1
}

ensure_avd() {
  if avdmanager list avd | grep -q "Name: $AVD_NAME"; then
    local config_path="$ANDROID_AVD_HOME/${AVD_NAME}.avd/config.ini"
    if [[ -f "$config_path" ]]; then
      sed_inplace "s/^hw.ramSize=.*/hw.ramSize=${AVD_RAM_MB}/" "$config_path" || true
      sed_inplace "s/^vm.heapSize=.*/vm.heapSize=${AVD_HEAP_MB}/" "$config_path" || true
      sed_inplace "s/^hw.cpu.ncore=.*/hw.cpu.ncore=${AVD_CPU_CORES}/" "$config_path" || true
      sed_inplace "s/^hw.cpu.speed=.*/hw.cpu.speed=${AVD_CPU_FREQ_MHZ}/" "$config_path" || true
      sed_inplace "s/^hw.device.lowram=.*/hw.device.lowram=${AVD_LOW_RAM}/" "$config_path" || true
      grep -q '^hw.ramSize=' "$config_path" || echo "hw.ramSize=${AVD_RAM_MB}" >> "$config_path"
      grep -q '^vm.heapSize=' "$config_path" || echo "vm.heapSize=${AVD_HEAP_MB}" >> "$config_path"
      grep -q '^hw.cpu.ncore=' "$config_path" || echo "hw.cpu.ncore=${AVD_CPU_CORES}" >> "$config_path"
      grep -q '^hw.cpu.speed=' "$config_path" || echo "hw.cpu.speed=${AVD_CPU_FREQ_MHZ}" >> "$config_path"
      grep -q '^hw.device.lowram=' "$config_path" || echo "hw.device.lowram=${AVD_LOW_RAM}" >> "$config_path"
    fi
    return 0
  fi
  log "Creating AVD $AVD_NAME"
  sdkmanager "platform-tools" "emulator" "platforms;android-${API_LEVEL}" "$SYSTEM_IMAGE"
  echo "no" | avdmanager create avd -n "$AVD_NAME" -k "$SYSTEM_IMAGE" -d "$DEVICE_PROFILE"
  local config_path="$ANDROID_AVD_HOME/${AVD_NAME}.avd/config.ini"
  if [[ -f "$config_path" ]]; then
    echo "hw.ramSize=${AVD_RAM_MB}" >> "$config_path"
    echo "vm.heapSize=${AVD_HEAP_MB}" >> "$config_path"
    echo "hw.cpu.ncore=${AVD_CPU_CORES}" >> "$config_path"
    echo "hw.cpu.speed=${AVD_CPU_FREQ_MHZ}" >> "$config_path"
    echo "hw.device.lowram=${AVD_LOW_RAM}" >> "$config_path"
  fi
}

start_emulator() {
  log "Starting emulator $AVD_NAME"
  local args=("-avd" "$AVD_NAME" "-no-snapshot" "-no-snapshot-load" "-no-snapshot-save" "-no-boot-anim" "-no-audio" "-no-metrics" "-gpu" "swiftshader_indirect" "-netdelay" "none" "-netspeed" "full" "-memory" "$AVD_RAM_MB" "-cores" "$AVD_CPU_CORES")
  args+=("-port" "$EMULATOR_PORT")
  if [[ "$EMULATOR_HEADLESS" == "1" ]]; then
    args+=("-no-window")
  fi
  nohup emulator "${args[@]}" > "$RAW_OUTPUT_DIR/emulator.log" 2>&1 &
  echo $!
}

stop_existing_emulators() {
  local serials
  serials=$(adb devices | awk '/emulator-/{print $1}')
  if [[ -z "$serials" ]]; then
    return 0
  fi
  log "Stopping existing emulators: $serials"
  for serial in $serials; do
    adb -s "$serial" emu kill >/dev/null 2>&1 || true
  done
}

prepare_diagnostics() {
  local serial="$1"
  mkdir -p "$RAW_OUTPUT_DIR" "$EVIDENCE_DIR"
  adb devices -l > "$RAW_OUTPUT_DIR/adb-devices.txt" 2>&1 || true
  adb -s "$serial" shell getprop > "$RAW_OUTPUT_DIR/device-props.txt" 2>&1 || true
  adb -s "$serial" shell settings get global window_animation_scale > "$RAW_OUTPUT_DIR/anim-window.txt" 2>&1 || true
  adb -s "$serial" shell settings get global transition_animation_scale > "$RAW_OUTPUT_DIR/anim-transition.txt" 2>&1 || true
  adb -s "$serial" shell settings get global animator_duration_scale > "$RAW_OUTPUT_DIR/anim-duration.txt" 2>&1 || true
}

capture_failure_artifacts() {
  local serial="$1"
  adb -s "$serial" logcat -d > "$RAW_OUTPUT_DIR/logcat.txt" 2>&1 || true
  adb -s "$serial" exec-out screencap -p > "$RAW_OUTPUT_DIR/last-screen.png" 2>/dev/null || true
}

resolve_apk_path() {
  if [[ -f "$APK_PATH" ]]; then
    return 0
  fi
  local debug_dir="$ROOT_DIR/android/app/build/outputs/apk/debug"
  if [[ -d "$debug_dir" ]]; then
    local candidate
    candidate=$(ls -1 "$debug_dir"/*.apk 2>/dev/null | sort | head -n 1)
    if [[ -n "$candidate" ]]; then
      APK_PATH="$candidate"
      return 0
    fi
  fi
  return 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apk-path)
      APK_PATH="$2"
      shift 2
      ;;
    --avd-name)
      AVD_NAME="$2"
      shift 2
      ;;
    --api-level)
      API_LEVEL="$2"
      shift 2
      ;;
    --system-image)
      SYSTEM_IMAGE="$2"
      shift 2
      ;;
    --device-profile)
      DEVICE_PROFILE="$2"
      shift 2
      ;;
    --device-id)
      DEVICE_ID="$2"
      SKIP_EMULATOR_START=1
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --skip-emulator-start)
      SKIP_EMULATOR_START=1
      shift
      ;;
    --headful)
      EMULATOR_HEADLESS=0
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
 done

require_cmd adb
require_cmd maestro
require_cmd node

cleanup_maestro_processes
trap cleanup_device_state EXIT

sdk_dir=$(resolve_sdk_dir)
configure_sdk_env "$sdk_dir"
configure_java_env

if [[ "$SKIP_BUILD" == "0" ]]; then
  log "Building web + Android debug APK"
  (
    cd "$ROOT_DIR"
    VITE_ENABLE_TEST_PROBES=1 npm run cap:build
  )
  (
    cd "$ROOT_DIR"
    VITE_ENABLE_TEST_PROBES=1 npm run android:apk
  )
fi

mkdir -p "$RAW_OUTPUT_DIR" "$EVIDENCE_DIR"
export MAESTRO_CLI_NO_ANALYTICS="${MAESTRO_CLI_NO_ANALYTICS:-1}"

EMULATOR_PID=""
if [[ "$SKIP_EMULATOR_START" == "0" ]]; then
  require_cmd sdkmanager
  require_cmd avdmanager
  require_cmd emulator
  adb kill-server >/dev/null 2>&1 || true
  adb start-server >/dev/null 2>&1 || true
  stop_existing_emulators
  ensure_avd
  boot_start_time=$(date +%s)
  EMULATOR_PID=$(start_emulator)
  DEVICE_ID="emulator-$EMULATOR_PORT"
fi

if [[ -z "$DEVICE_ID" ]]; then
  if ! wait_for_device; then
    log "No adb devices available within ${BOOT_TIMEOUT_SECS}s"
    exit 1
  fi
  DEVICE_ID=$(adb devices | awk 'NR>1 && $2=="device" {print $1; exit}')
else
  if ! wait_for_device "$DEVICE_ID"; then
    log "Device $DEVICE_ID did not become available within ${BOOT_TIMEOUT_SECS}s"
    exit 1
  fi
fi

if [[ -z "$DEVICE_ID" ]]; then
  log "No emulator/device detected via adb"
  exit 1
fi

log "Ensuring device $DEVICE_ID is ready"
if command -v adb >/dev/null 2>&1; then
  if command -v timeout >/dev/null 2>&1; then
    timeout "$BOOT_TIMEOUT_SECS" adb -s "$DEVICE_ID" wait-for-device || {
      log "Device $DEVICE_ID did not become ready"
      exit 1
    }
  else
    adb -s "$DEVICE_ID" wait-for-device || {
      log "Device $DEVICE_ID did not become ready"
      exit 1
    }
  fi
fi

if ! wait_for_boot "$DEVICE_ID"; then
  log "Emulator failed to boot within ${BOOT_TIMEOUT_SECS}s"
  capture_failure_artifacts "$DEVICE_ID"
  exit 1
fi
if [[ -n "${boot_start_time:-}" ]]; then
  boot_end_time=$(date +%s)
  boot_duration=$((boot_end_time - boot_start_time))
  log "Emulator boot duration: ${boot_duration}s"
  write_timing "emulator_boot_seconds" "$boot_duration"
fi

if [[ "${CI:-false}" == "true" ]]; then
  CPU_COUNT=$(adb -s "$DEVICE_ID" shell "grep -c '^processor' /proc/cpuinfo" | tr -d '\r' || true)
  MEM_TOTAL_KB=$(adb -s "$DEVICE_ID" shell "awk '/MemTotal/ {print \$2; exit}' /proc/meminfo" | tr -d '\r' || true)
  DALVIK_HEAP_PROP=$(adb -s "$DEVICE_ID" shell getprop dalvik.vm.heapsize | tr -d '\r' || true)
  {
    echo "cpu_count=${CPU_COUNT}"
    echo "mem_total_kb=${MEM_TOTAL_KB}"
    echo "dalvik.vm.heapsize=${DALVIK_HEAP_PROP}"
    echo "assumed_cpu_freq_mhz=${AVD_CPU_FREQ_MHZ}"
  } | tee "$RAW_OUTPUT_DIR/emulator-profile-props.txt"

  if [[ ! "$CPU_COUNT" =~ ^[0-9]+$ || "$CPU_COUNT" -lt 2 ]]; then
    log "GATE VIOLATION: CPU cores below required profile (expected >=2, got '${CPU_COUNT}')"
    capture_failure_artifacts "$DEVICE_ID"
    exit 1
  fi

  if [[ -z "$MEM_TOTAL_KB" || "$MEM_TOTAL_KB" -lt 2500000 ]]; then
    log "GATE VIOLATION: MemTotal below required ~3GB profile (got '${MEM_TOTAL_KB}')"
    capture_failure_artifacts "$DEVICE_ID"
    exit 1
  fi
fi

adb -s "$DEVICE_ID" shell settings put global window_animation_scale 0 || true
adb -s "$DEVICE_ID" shell settings put global transition_animation_scale 0 || true
adb -s "$DEVICE_ID" shell settings put global animator_duration_scale 0 || true

prepare_diagnostics "$DEVICE_ID"
adb -s "$DEVICE_ID" forward --remove-all >/dev/null 2>&1 || true
ensure_device_ready_for_automation "$DEVICE_ID"

if ! resolve_apk_path; then
  log "Unable to locate APK at $APK_PATH"
  exit 1
fi
log "Installing APK: $APK_PATH"
INSTALL_LOG="$RAW_OUTPUT_DIR/adb-install.log"
install_start_time=$(date +%s)
if ! run_with_timeout "$INSTALL_TIMEOUT_SECS" adb -s "$DEVICE_ID" install -r -t -d "$APK_PATH" >"$INSTALL_LOG" 2>&1; then
  if grep -q "INSTALL_FAILED_UPDATE_INCOMPATIBLE" "$INSTALL_LOG"; then
    log "APK signature mismatch; uninstalling existing package $APP_ID"
    adb -s "$DEVICE_ID" uninstall "$APP_ID" >/dev/null 2>&1 || true
    if ! run_with_timeout "$INSTALL_TIMEOUT_SECS" adb -s "$DEVICE_ID" install -t -d "$APK_PATH" >>"$INSTALL_LOG" 2>&1; then
      log "APK install failed after uninstall"
      capture_failure_artifacts "$DEVICE_ID"
      exit 1
    fi
  else
    log "APK install failed"
    capture_failure_artifacts "$DEVICE_ID"
    exit 1
  fi
fi
install_end_time=$(date +%s)
install_duration=$((install_end_time - install_start_time))
log "APK install duration: ${install_duration}s"
write_timing "apk_install_seconds" "$install_duration"

if ! timeout 30 bash -c "until adb -s '$DEVICE_ID' shell pm list packages '$APP_ID' | tr -d '\r' | grep -q '$APP_ID'; do sleep 1; done"; then
  log "Installed package $APP_ID not discoverable via pm list packages"
  capture_failure_artifacts "$DEVICE_ID"
  exit 1
fi

adb -s "$DEVICE_ID" shell am force-stop "$APP_ID" >/dev/null 2>&1 || true
adb -s "$DEVICE_ID" shell pm clear "$APP_ID" >/dev/null 2>&1 || true

log "Configuring app smoke mode (${C64U_TARGET})"
BUILD_PAYLOAD=$(node -e "const target=process.argv[1];const host=process.argv[2];const payload={target,readOnly:target==='real',debugLogging:true,featureFlags:{hvsc_enabled:true}};if(target==='real'&&host){payload.host=host;}process.stdout.write(JSON.stringify(payload));" "$C64U_TARGET" "$C64U_HOST")
adb -s "$DEVICE_ID" shell "run-as $APP_ID sh -c 'mkdir -p files && cat > files/c64u-smoke.json'" <<<"$BUILD_PAYLOAD" || true

log "Running Maestro gating flows"
maestro_start_time=$(date +%s)
set +e
MAESTRO_EXIT_CODE=0
# Local default: run device-tagged flows.
# CI: run required critical flow files explicitly to avoid config-level excludeTags
# (e.g., probe/slow/hvsc) from silently filtering required gates.
if [[ "${CI:-false}" == "true" ]]; then
  # smoke-background-execution excluded: Android WebView suspends setInterval
  # during screen-off, making the heartbeat assertion unreliable on emulators.
  CI_FLOW_FILES=(
    "$ROOT_DIR/.maestro/smoke-launch.yaml"
    "$ROOT_DIR/.maestro/smoke-hvsc.yaml"
  )
  if [[ "${CI_RUN_LOWRAM_FLOW:-false}" == "true" ]]; then
    CI_FLOW_FILES+=("$ROOT_DIR/.maestro/smoke-hvsc-lowram.yaml")
  fi
  # Run last because the SID Player flow clears app data to enter through first-run welcome.
  CI_FLOW_FILES+=("$ROOT_DIR/.maestro/smoke-sid-player-local-picker.yaml")
  CI_MAESTRO_ENV_ARGS=(
    -e "HVSC_INGEST_TIMEOUT=1500000"
    -e "LONG_TIMEOUT=30000"
    -e "TIMEOUT=20000"
    -e "SHORT_TIMEOUT=7000"
  )
  if ! run_with_timeout "$MAESTRO_TIMEOUT_SECS" maestro test "${CI_FLOW_FILES[@]}" "${CI_MAESTRO_ENV_ARGS[@]}" --udid "$DEVICE_ID" --format JUNIT --output "$RAW_OUTPUT_DIR/maestro-report.xml" --test-output-dir "$RAW_OUTPUT_DIR" --debug-output "$RAW_OUTPUT_DIR/debug"; then
    MAESTRO_EXIT_CODE=$?
  fi
else
  if ! run_with_timeout "$MAESTRO_TIMEOUT_SECS" maestro test "$ROOT_DIR/.maestro" --include-tags="device" --udid "$DEVICE_ID" --format JUNIT --output "$RAW_OUTPUT_DIR/maestro-report.xml" --test-output-dir "$RAW_OUTPUT_DIR" --debug-output "$RAW_OUTPUT_DIR/debug"; then
    MAESTRO_EXIT_CODE=$?
  fi
fi
set -e
maestro_end_time=$(date +%s)
maestro_duration=$((maestro_end_time - maestro_start_time))
log "Maestro execution duration: ${maestro_duration}s"
write_timing "maestro_seconds" "$maestro_duration"

# Every required flow name has siblings that start with it - smoke-launch has
# smoke-launch-resume and smoke-launch-sequence, smoke-hvsc has smoke-hvsc-lowram and
# smoke-hvsc-mounted. A bare substring search is therefore satisfied by a sibling, so the
# check could report that smoke-launch ran when only smoke-launch-resume did. The flow name
# has to be followed by something that cannot continue it: the closing quote of a
# name="..." attribute, a file extension, or whitespace.
assert_required_flows_present() {
  local report="$1"
  shift
  local missing=0
  local flow
  for flow in "$@"; do
    if ! grep -Eq "${flow}([^-A-Za-z0-9_]|\$)" "$report"; then
      log "GATE VIOLATION: Required flow '$flow' missing from Maestro report"
      missing=1
    fi
  done
  return "$missing"
}

if [[ -f "$RAW_OUTPUT_DIR/maestro-report.xml" ]]; then
  if grep -q "<failure" "$RAW_OUTPUT_DIR/maestro-report.xml" || grep -q "<error" "$RAW_OUTPUT_DIR/maestro-report.xml"; then
    log "Maestro report contains failures"
    MAESTRO_EXIT_CODE=1
  fi

  # Assert critical flows actually executed (ci-critical gate integrity)
  REQUIRED_FLOWS=("smoke-hvsc" "smoke-launch" "smoke-sid-player-local-picker")
  if [[ "${CI_RUN_LOWRAM_FLOW:-false}" == "true" ]]; then
    REQUIRED_FLOWS+=("smoke-hvsc-lowram")
  fi
  if [[ "${CI:-false}" == "true" ]]; then
    if ! assert_required_flows_present "$RAW_OUTPUT_DIR/maestro-report.xml" "${REQUIRED_FLOWS[@]}"; then
      MAESTRO_EXIT_CODE=1
    fi
  fi
else
  log "Maestro report missing at $RAW_OUTPUT_DIR/maestro-report.xml"
  MAESTRO_EXIT_CODE=1
fi

export MAESTRO_EXIT_CODE
node "$ROOT_DIR/scripts/build-maestro-evidence.mjs" || true

if [[ "$MAESTRO_EXIT_CODE" -ne 0 ]]; then
  log "Maestro gating failed with exit code $MAESTRO_EXIT_CODE"
  capture_failure_artifacts "$DEVICE_ID"
fi

if [[ -n "$EMULATOR_PID" ]]; then
  log "Stopping emulator"
  kill "$EMULATOR_PID" >/dev/null 2>&1 || true
fi

exit "$MAESTRO_EXIT_CODE"
