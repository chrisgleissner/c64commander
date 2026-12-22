#!/usr/bin/env bash
# Prints the first candidate directory that holds exactly the required Android NDK version.
# Build machines export ANDROID_NDK_ROOT for whichever NDK they prefer, and a different NDK compiles
# different bytes, so a candidate counts only when its own source.properties names the required version.
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "usage: $0 <required-version> <candidate-ndk-dir> [<candidate-ndk-dir>...]" >&2
  exit 1
fi

REQUIRED="$1"
shift

rejected=()
for candidate in "$@"; do
  revision=""
  if [[ -f "$candidate/source.properties" ]]; then
    revision="$(sed -n 's/^Pkg\.Revision[[:space:]]*=[[:space:]]*\([^[:space:]]*\).*$/\1/p' "$candidate/source.properties")"
  fi
  if [[ "$revision" == "$REQUIRED" ]]; then
    printf '%s\n' "$candidate"
    exit 0
  fi
  rejected+=("$candidate: ${revision:-no NDK found}")
done

{
  echo "Android NDK $REQUIRED is required, because another version compiles different native libraries."
  printf '  %s\n' "${rejected[@]}"
  echo "Install it with: scripts/install-android-ndk.sh"
} >&2
exit 1
