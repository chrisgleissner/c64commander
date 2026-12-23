#!/usr/bin/env bash
# Runs scripts/ci/ios-maestro-run-flow.sh itself against stubbed simulator, Maestro and clock
# commands, and checks when the first Maestro flow starts.

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
PASS=0
FAIL=0

# The runner derives its artifacts directory from its own location, so it runs from a copy.
mkdir -p "$WORK_DIR/repo/scripts/ci" "$WORK_DIR/bin" "$WORK_DIR/home/.maestro/bin"
cp "$ROOT_DIR/scripts/ci/ios-maestro-run-flow.sh" "$WORK_DIR/repo/scripts/ci/"

cat > "$WORK_DIR/bin/xcrun" <<'STUB'
#!/usr/bin/env bash
shift
case "$1" in
  launch)
    echo launch >> "$EVENTS"
    launch_number=$(grep -c '^launch$' "$EVENTS")
    delay=$(cut -d, -f"$launch_number" <<< "$PAGE_LOAD_DELAYS")
    # The real command returns only when the app's process exists.
    [[ "$delay" == stuck ]] && exec /bin/sleep 60
    [[ "$delay" == late ]] && /bin/sleep 5 && delay=0
    echo "2026-12-22 23:58:44.355 Db App[50459:20656] [com.apple.Previews.StubExecutor]" >> "$STREAM_FILE"
    if [[ "$delay" != never ]]; then
      ( /bin/sleep "$delay"
        echo "WebPageProxy::didFinishLoadForFrame: frameID=1, isMainFrame=1" >> "$STREAM_FILE" ) > /dev/null 2>&1 &
    fi
    ;;
  spawn)
    # The real stream names its filter at once and prints the column header with the first event.
    # Only the warm-up streams, which run before the uninstall, need events here.
    if [[ "$*" == *"log stream"* ]] && ! grep -q '^uninstall$' "$EVENTS"; then
      echo "Timestamp               Ty Process[PID:TID]" > "$STREAM_FILE"
      echo 'Filtering the log data using "process == "App""'
      until grep -q '^launch$' "$EVENTS"; do /bin/sleep 0.1; done
      exec tail -n +1 -f "$STREAM_FILE"
    fi
    [[ "$*" == *curl* ]] && exit 7
    exit 0
    ;;
  install | uninstall | shutdown | bootstatus) echo "$1" >> "$EVENTS" ;;
esac
exit 0
STUB

cat > "$WORK_DIR/home/.maestro/bin/maestro" <<'STUB'
#!/usr/bin/env bash
[[ "$*" == *test* ]] && echo maestro >> "$EVENTS"
exit 0
STUB
chmod +x "$WORK_DIR/bin/xcrun" "$WORK_DIR/home/.maestro/bin/maestro"

check() {
  local label="$1" delays="$2" expected="$3"
  local events="$WORK_DIR/events"
  : > "$events"
  env PATH="$WORK_DIR/bin:$PATH" HOME="$WORK_DIR/home" EVENTS="$events" STREAM_FILE="$WORK_DIR/stream" \
    PAGE_LOAD_DELAYS="$delays" IOS_WEB_VIEW_WARM_UP_TIMEOUT_SECONDS=20 IOS_WEB_VIEW_WARM_LAUNCH_MAX_SECONDS=2 \
    IOS_APP_START_TIMEOUT_SECONDS=3 \
    bash "$WORK_DIR/repo/scripts/ci/ios-maestro-run-flow.sh" \
    --flows ios-ci-smoke --group core --udid stub-udid --app-path App.app > "$WORK_DIR/output" 2>&1
  local actual
  actual="$(paste -sd' ' "$events")"
  if [[ "$actual" == "$expected" ]]; then
    PASS=$((PASS + 1))
    echo "ok - $label"
  else
    FAIL=$((FAIL + 1))
    echo "not ok - $label (expected '$expected', got '$actual')"
    tail -15 "$WORK_DIR/output"
  fi
}

check "a page that loads at normal speed needs one launch before the flow" 0 \
  "install launch uninstall install maestro"
check "a slow first page load is followed by another launch before the flow" 5,0 \
  "install launch launch uninstall install maestro"
check "a page that never loads starts no flow" never \
  "install launch"
check "a launch that starts no process restarts the simulator before the flow" stuck,0 \
  "install launch shutdown bootstatus launch uninstall install maestro"
check "a launch after the restart may take longer than the first one to start the process" stuck,late,0 \
  "install launch shutdown bootstatus launch launch uninstall install maestro"
check "a simulator that starts no process after a restart starts no flow" stuck \
  "install launch shutdown bootstatus launch"

echo "Passed: $PASS"
echo "Failed: $FAIL"
[[ "$FAIL" -eq 0 ]]
