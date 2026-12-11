#!/bin/sh
# Seed first-run config into $CLAUDE_CONFIG_DIR, then run zgent.
# Files already in the config volume are never overwritten, so user changes
# persist. Seeding happens at start rather than at build time because k8s
# PVCs and bind mounts do not inherit the image's /config contents.
set -e
CONFIG_DIR="${CLAUDE_CONFIG_DIR:-/config}"
SEED_DIR=/etc/zgent/config-seed
mkdir -p "$CONFIG_DIR"
for f in settings.json .claude.json; do
  [ -e "$CONFIG_DIR/$f" ] || cp "$SEED_DIR/$f" "$CONFIG_DIR/$f"
done
exec zgent "$@"
