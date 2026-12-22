#!/usr/bin/env bash
# Installs the Android NDK version that android/app/build.gradle pins into the Android SDK.
set -eu

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:?ANDROID_SDK_ROOT or ANDROID_HOME must name the Android SDK}}"
VERSION="$(sed -n 's/^def pinnedNdkVersion = "\(.*\)"$/\1/p' "$ROOT/android/app/build.gradle")"
: "${VERSION:?android/app/build.gradle does not define pinnedNdkVersion}"

if ! bash "$ROOT/android/scripts/select-ndk.sh" "$VERSION" "$SDK/ndk/$VERSION" 2>/dev/null; then
  yes | sdkmanager "ndk;$VERSION"
  bash "$ROOT/android/scripts/select-ndk.sh" "$VERSION" "$SDK/ndk/$VERSION"
fi
