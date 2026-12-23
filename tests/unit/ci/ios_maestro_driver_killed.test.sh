#!/usr/bin/env bash
# Runs scripts/ci/ios-maestro-run-flow.sh itself against stubbed simulator and Maestro commands,
# and checks how often a flow is run when iOS stops the Maestro driver.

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
if [[ "$*" == *"log stream"* ]]; then
  echo 'Filtering the log data using "process == "App""'
  echo "2026-12-22 23:58:44.355 Db App[50459:20656] [com.apple.Previews.StubExecutor]"
  echo "WebPageProxy::didFinishLoadForFrame: frameID=1, isMainFrame=1"
  # Bash starts background commands with SIGINT ignored, and the runner stops the stream with it.
  exec python3 -c 'import os, signal, sys
signal.signal(signal.SIGINT, signal.SIG_DFL)
os.execvp("tail", ["tail", "-n", "0", "-f", sys.argv[1]])' "$STREAM_FILE"
fi
[[ "$*" == *curl* ]] && exit 7
exit 0
STUB

# The two exit lines are copied from the simulator logs of runs 51155780199 and 51155433880.
cat > "$WORK_DIR/home/.maestro/bin/maestro" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == test ]] || exit 0
echo test >> "$TESTS"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output) junit="$2"; shift ;;
    --debug-output) debug="$2"; shift ;;
  esac
  shift
done
[[ -n "${debug:-}" ]] && mkdir -p "$debug" && echo "maestro log" > "$debug/maestro.log"
outcome=$(cut -d, -f"$(wc -l < "$TESTS")" <<< "$OUTCOMES")
prefix='2026-12-22 20:24:46.032 Df SpringBoard[5464:5d37] [com.apple.FrontBoard:Process] [app<dev.mobile.maestro-driver-iosUITests.xctrunner>:24193] Process exited:'
if [[ "$outcome" == killed ]]; then
  echo "$prefix <RBSProcessExitContext| specific, status:<RBSProcessExitStatus| domain:runningboard(15) code:0x2182baad>>." >> "$STREAM_FILE"
else
  echo "$prefix <RBSProcessExitContext| voluntary>." >> "$STREAM_FILE"
fi
/bin/sleep 1.5
failures=1
[[ "$outcome" == passed ]] && failures=0
echo "<testsuites><testsuite tests=\"1\" failures=\"$failures\"/></testsuites>" > "$junit"
exit "$failures"
STUB
chmod +x "$WORK_DIR/bin/xcrun" "$WORK_DIR/home/.maestro/bin/maestro"

check() {
  local label="$1" outcomes="$2" expected_attempts="$3" expected_status="$4"
  local status=0 attempts logs
  rm -rf "$WORK_DIR/repo/artifacts"
  : > "$WORK_DIR/tests"
  : > "$WORK_DIR/stream"
  env PATH="$WORK_DIR/bin:$PATH" HOME="$WORK_DIR/home" TESTS="$WORK_DIR/tests" STREAM_FILE="$WORK_DIR/stream" \
    OUTCOMES="$outcomes" MAESTRO_MAX_ATTEMPTS=3 \
    bash "$WORK_DIR/repo/scripts/ci/ios-maestro-run-flow.sh" \
    --flows ios-ci-smoke --group core --udid stub-udid --app-path App.app > "$WORK_DIR/output" 2>&1 || status=$?
  attempts=$(wc -l < "$WORK_DIR/tests")
  logs=$(find "$WORK_DIR/repo/artifacts/ios/ios-ci-smoke" -path '*/maestro-debug/attempt-*/maestro.log' | wc -l)
  if (( attempts == expected_attempts && status == expected_status && logs == expected_attempts )); then
    PASS=$((PASS + 1))
    echo "ok - $label"
  else
    FAIL=$((FAIL + 1))
    echo "not ok - $label (expected $expected_attempts attempts, each with a Maestro log, and exit $expected_status;" \
      "got $attempts attempts, $logs logs and exit $status)"
    tail -15 "$WORK_DIR/output"
  fi
}

check "a flow whose driver iOS stopped is run again" killed,passed 2 0
check "a flow that fails with a working driver is not run again" failed,passed 1 1
check "a failure after a driver kill is not run again" killed,failed,passed 2 1
check "a driver that iOS stops on every attempt fails the flow" killed,killed,killed 3 1

echo "Passed: $PASS"
echo "Failed: $FAIL"
[[ "$FAIL" -eq 0 ]]
