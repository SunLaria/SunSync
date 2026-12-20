#!/usr/bin/env bash
# SunSync macOS packager (run on a Mac, or on a GitHub Actions macos runner).
# Produces release-mac/SunSync-macOS-universal.dmg (+ .app.zip) and checksums.sha256.
# The build is ad-hoc signed (no Apple Developer ID): users open it once via right-click -> Open.
set -euo pipefail

cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")

command -v cargo >/dev/null || { echo "Rust is not installed: https://rustup.rs"; exit 1; }
rustup target add aarch64-apple-darwin x86_64-apple-darwin

echo "[1/3] Installing dependencies & building frontends (v$VERSION)..."
npm ci
npm run build:all

echo "[2/3] Building universal macOS app + DMG..."
npx tauri build --target universal-apple-darwin --bundles app,dmg

BUNDLE=src-tauri/target/universal-apple-darwin/release/bundle
OUT=release-mac
rm -rf "$OUT" && mkdir -p "$OUT"

echo "[3/3] Collecting artifacts & checksums..."
cp "$BUNDLE"/dmg/*.dmg "$OUT/SunSync-macOS-universal.dmg"
ditto -c -k --keepParent "$BUNDLE/macos/SunSync.app" "$OUT/SunSync-macOS-universal.app.zip"
(cd "$OUT" && shasum -a 256 *.dmg *.zip > checksums.sha256)

echo
echo "Done: $OUT"
ls -lh "$OUT"
