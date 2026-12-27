#!/usr/bin/env bash
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/copy-pinned-source.sh"

if [[ $# -lt 7 ]]; then
  echo "usage: $0 <ndk-dir> <work-dir> <output-dir> <source-dir> <revision> <api-level> <abi> [<abi>...]" >&2
  exit 1
fi

NDK_DIR="$1"
WORK_DIR="$2"
OUTPUT_DIR="$3"
SOURCE_DIR="$4"
REVISION="$5"
API_LEVEL="$6"
shift 6
ABIS=("$@")

TOOLCHAIN="$NDK_DIR/toolchains/llvm/prebuilt/linux-x86_64/bin"
SRC_ROOT="$WORK_DIR/src"
EXTRACT_DIR="$SRC_ROOT/7zip"

mkdir -p "$SRC_ROOT" "$OUTPUT_DIR"

BUILD_DIR="$EXTRACT_DIR/CPP/7zip/Bundles/Alone2"
COMMON_WARN_FLAGS="-Wno-sign-conversion -Wno-implicit-int-conversion -Wno-shorten-64-to-32"
# Passed through LIB2, which 7-Zip's makefile uses only when it links. In CC or CXX they would reach
# every compile step too, where clang reports each one as unused.
LINK_FLAGS="-static-libstdc++ -Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384"
# Keeps the build directory out of the binary, so two builds in different checkouts are identical
# (reproducible builds: the release APK can be verified by rebuilding it).
REPRODUCIBLE_FLAGS="-ffile-prefix-map=$EXTRACT_DIR=7zip"
BUILD_CONFIG_STAMP_CONTENT=$(printf '%s\n%s\n%s\n%s\n%s\n' "$REVISION" "$API_LEVEL" "$COMMON_WARN_FLAGS" "$LINK_FLAGS" "$REPRODUCIBLE_FLAGS" | sha256sum | awk '{print $1}')

# Skip everything if all compiled outputs already exist for the current build config.
OUTPUT_STAMP="$OUTPUT_DIR/.upstream-7zip-build-config-sha256"
all_outputs_exist=true
for ABI in "${ABIS[@]}"; do
  if [[ ! -f "$OUTPUT_DIR/$ABI/lib7zz.so" ]]; then
    all_outputs_exist=false
    break
  fi
done
if [[ "$all_outputs_exist" == "true" && -f "$OUTPUT_STAMP" && "$(cat "$OUTPUT_STAMP")" == "$BUILD_CONFIG_STAMP_CONTENT" ]]; then
  echo "All upstream 7-Zip outputs already exist for current build config, skipping build."
  exit 0
fi

copy_pinned_source "$SOURCE_DIR" "$REVISION" "$EXTRACT_DIR"

# The app packages copies of 7-Zip's license texts (android/app/src/main/nativeLicenses). They must
# be the texts of the version built here, so a version bump that changes them fails the build.
LICENSE_COPIES="$(cd "$(dirname "${BASH_SOURCE[0]}")/../app/src/main/nativeLicenses/public/licenses/7-zip" && pwd)"
for license in License.txt copying.txt; do
  if ! diff -q --strip-trailing-cr "$EXTRACT_DIR/DOC/$license" "$LICENSE_COPIES/$license" >/dev/null; then
    echo "7-Zip's DOC/$license differs from the packaged copy in $LICENSE_COPIES; update the copy" >&2
    exit 1
  fi
done

sed -i -e 's/-Werror//' "$EXTRACT_DIR/CPP/7zip/7zip_gcc.mak"

resolve_compiler_prefix() {
  case "$1" in
    arm64-v8a) echo "aarch64-linux-android${API_LEVEL}" ;;
    armeabi-v7a) echo "armv7a-linux-androideabi${API_LEVEL}" ;;
    x86) echo "i686-linux-android${API_LEVEL}" ;;
    x86_64) echo "x86_64-linux-android${API_LEVEL}" ;;
    *)
      echo "Unsupported ABI: $1" >&2
      exit 1
      ;;
  esac
}

for ABI in "${ABIS[@]}"; do
  PREFIX="$(resolve_compiler_prefix "$ABI")"
  CC="$TOOLCHAIN/${PREFIX}-clang"
  CXX="$TOOLCHAIN/${PREFIX}-clang++"
  OUT_DIR="b/${ABI//-/_}_android"
  rm -rf "$BUILD_DIR/$OUT_DIR"
  mkdir -p "$BUILD_DIR/$OUT_DIR"
  make -C "$BUILD_DIR" \
    O="$OUT_DIR" \
    CC="$CC -fPIC -D_GNU_SOURCE $COMMON_WARN_FLAGS $REPRODUCIBLE_FLAGS" \
    CXX="$CXX -fPIC -D_GNU_SOURCE $COMMON_WARN_FLAGS $REPRODUCIBLE_FLAGS" \
    LIB2="-ldl $LINK_FLAGS" \
    DISABLE_RAR=1 \
    --file ../../cmpl_clang.mak \
    --jobs "$(nproc)"

  mkdir -p "$OUTPUT_DIR/$ABI"
  cp "$BUILD_DIR/$OUT_DIR/7zz" "$OUTPUT_DIR/$ABI/lib7zz.so"
  chmod 755 "$OUTPUT_DIR/$ABI/lib7zz.so"
done

printf '%s' "$BUILD_CONFIG_STAMP_CONTENT" > "$OUTPUT_STAMP"
