#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
QT6_PLUGINS_DIR="$(qtpaths6 --query QT_INSTALL_PLUGINS 2>/dev/null || echo /usr/lib/qt6/plugins)"
DEST_DIR="${2:-${QT6_PLUGINS_DIR}/wayland-decoration-client}"

BUILD_DIR="$(mktemp -d /tmp/mms-qt6-decoration.XXXXXX)"
trap 'rm -rf "$BUILD_DIR"' EXIT

cmake -S "$SRC_DIR" -B "$BUILD_DIR" -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build "$BUILD_DIR"

install -Dm755 "$BUILD_DIR/libmms-autohide.so" "$DEST_DIR/libmms-autohide.so"
echo "Installed $DEST_DIR/libmms-autohide.so"
