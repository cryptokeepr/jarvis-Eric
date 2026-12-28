#!/bin/bash
# macOS: puts the on-device speech engine at binaries/hear/, which tauri.macos.conf.json ships as Resources/hear/:
# jarvis-hear (hear/main.swift), transcribe.cpp's prebuilt libraries (MIT, pinned and checked by SHA-256) and their
# licenses. No speech model: that's downloaded only by someone who picks it (sidecar/hearing.mjs).
# Signed here with APPLE_SIGNING_IDENTITY (ad-hoc without one): Tauri signs the programs in Contents/MacOS, not these.
# ./build-hear.sh [target-triple]   (default: this machine's)
set -euo pipefail
cd "$(dirname "$0")"
VERSION="0.6.0"
TRIPLE="${1:-$(rustc -vV | sed -n 's/^host: //p')}"
case "$TRIPLE" in
  x86_64-apple-darwin) ARCH=x86_64; PKG="macos-x86_64-cpu"; WANT=0b5382a82b973c6d2bed58a6fb309af0eb863fc3296a220d5f548dc2c7c3967f ;;
  aarch64-apple-darwin) ARCH=arm64; PKG="macos-arm64-metal"; WANT=fd0449374270bf29e38669dbb503d9ab646b0ee6f04a6fff208f2e76c41bde2a ;;
  *) echo "build-hear: nothing to build for $TRIPLE" >&2; exit 0 ;;
esac
OUT="binaries/hear"; STAMP="binaries/hear.version"
if [ "$(cat "$STAMP" 2>/dev/null)" != "$VERSION $PKG" ] || [ ! -f "$OUT/libtranscribe.dylib" ]; then
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
  echo "build-hear: transcribe.cpp $VERSION ($PKG)" >&2
  curl -fsSL --retry 3 -o "$TMP/engine.tar.gz" "https://github.com/handy-computer/transcribe.cpp/releases/download/v$VERSION/transcribe-native-$VERSION-$PKG.tar.gz"
  GOT="$(shasum -a 256 "$TMP/engine.tar.gz" | cut -d' ' -f1)"
  [ "$WANT" = "$GOT" ] || { echo "build-hear: checksum mismatch for the $PKG libraries" >&2; exit 1; }
  tar -xzf "$TMP/engine.tar.gz" -C "$TMP"
  rm -rf "$OUT"; mkdir -p "$OUT"
  cp "$TMP/transcribe-native-$PKG"/*.dylib "$OUT/"
  cp -R "$TMP/transcribe-native-$PKG/licenses" "$OUT/licenses"
  echo "$VERSION $PKG" > "$STAMP"
fi
swiftc -O -swift-version 5 -target "$ARCH-apple-macos11.0" -o "$OUT/jarvis-hear" hear/main.swift
ID="${APPLE_SIGNING_IDENTITY:--}"
# Notarizing needs a secure timestamp, which only a Developer ID signature can have here.
case "$ID" in "Developer ID"*) TS=--timestamp ;; *) TS=--timestamp=none ;; esac
codesign --force --sign "$ID" --options runtime "$TS" "$OUT"/*.dylib
codesign --force --sign "$ID" --options runtime "$TS" --identifier jarvis-hear --entitlements Hear.entitlements "$OUT/jarvis-hear"
