#!/usr/bin/env bash
# Capture heap allocation profile (--heap-prof) for one cell.
# Usage: scripts/profile-heap.sh <fixture> <listener> [outdir] [attemptId]

set -euo pipefail

FIXTURE="${1:-string-heavy}"
LISTENER="${2:-0arg}"
CHAMPION_ID=$(node -e "import('./dist/attempts/registry.js').then(m => process.stdout.write(m.CHAMPION.id))")
ATTEMPT_ID="${4:-$CHAMPION_ID}"
DATE=$(date -u +%Y-%m-%d)
OUTDIR="${3:-.plans/profiles/${DATE}-${ATTEMPT_ID}}"

mkdir -p "$OUTDIR"

NAME="heap-${FIXTURE}-${LISTENER}.heapprofile"
node --heap-prof \
  --heap-prof-name="$NAME" \
  --heap-prof-dir="$OUTDIR" \
  --heap-prof-interval=4096 \
  dist/perf/profile.js "$FIXTURE" "$LISTENER" 5000 "$ATTEMPT_ID"

echo "→ $OUTDIR/$NAME"
