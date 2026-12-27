#!/usr/bin/env bash
# Sourced by the native build scripts.

# copy_pinned_source <submodule-dir> <revision> <destination>
# Copies a pinned submodule, so that patches and build output never touch the checkout. A source tree
# without .git, such as a source tarball, is copied as it is.
copy_pinned_source() {
  local source="$1" revision="$2" destination="$3"
  if [[ -z "$(ls -A "$source" 2>/dev/null)" ]]; then
    echo "$source is empty; run: git submodule update --init $source" >&2
    return 1
  fi
  if [[ -e "$source/.git" ]]; then
    local head changes
    head="$(git -C "$source" rev-parse HEAD)"
    if [[ "$head" != "$revision" ]]; then
      echo "$source is at $head, expected $revision; run: git submodule update --init $source" >&2
      return 1
    fi
    changes="$(git -C "$source" status --porcelain)"
    if [[ -n "$changes" ]]; then
      echo "$source has local changes:" >&2
      echo "$changes" >&2
      return 1
    fi
  fi
  rm -rf "$destination"
  mkdir -p "$destination"
  cp -R "$source/." "$destination/"
  rm -rf "$destination/.git"
}
