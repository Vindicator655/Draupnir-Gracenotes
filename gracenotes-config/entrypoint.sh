#!/bin/sh

# Copyright 2026 Gracenotes
#
# SPDX-License-Identifier: Apache-2.0

# Draupnir reads one YAML file given with --draupnir-config and has no
# environment mapping of its own. This writes that file: the baked
# production.yaml plus the two values the deploy tool supplies, then starts the
# bot. The values are never printed. GN_RENDER_ONLY=1 stops after writing (tests).
set -eu
umask 077

base="${GN_BASE_CONFIG:-/gracenotes-config/production.yaml}"
out="${GN_CONFIG_OUT:-/tmp/draupnir-config.yaml}"

if [ "${1:-bot}" != "bot" ]; then
  exec "$@"
fi

: "${DRAUPNIR_ACCESS_TOKEN:?DRAUPNIR_ACCESS_TOKEN is not set}"
: "${DRAUPNIR_MANAGEMENT_ROOM:?DRAUPNIR_MANAGEMENT_ROOM is not set}"

for value in "$DRAUPNIR_ACCESS_TOKEN" "$DRAUPNIR_MANAGEMENT_ROOM"; do
  case "$value" in
    '' | *[!A-Za-z0-9_:.!#-]*)
      echo "A required setting is empty or holds a character that is not allowed." >&2
      exit 1
      ;;
  esac
done

{
  cat "$base"
  printf 'accessToken: "%s"\n' "$DRAUPNIR_ACCESS_TOKEN"
  printf 'managementRoom: "%s"\n' "$DRAUPNIR_MANAGEMENT_ROOM"
} > "$out"

if [ -n "${GN_RENDER_ONLY:-}" ]; then
  exit 0
fi
exec /draupnir-entrypoint.sh bot --draupnir-config "$out"
