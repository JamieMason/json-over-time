#!/usr/bin/env bash
# Capture CPU profile (--prof) for one attempt × fixture × listener cell.
# Usage: scripts/profile-cpu.sh <fixture> <listener> [outdir] [attemptId]
# Defaults: fixture=string-heavy listener=0arg attemptId=<champion>

set -euo pipefail

FIXTURE="${1:-string-heavy}"
LISTENER="${2:-0arg}"
CHAMPION_ID=$(node -e "import('./dist/attempts/registry.js').then(m => process.stdout.write(m.CHAMPION.id))")
ATTEMPT_ID="${4:-$CHAMPION_ID}"
DATE=$(date -u +%Y-%m-%d)
OUTDIR="${3:-.plans/profiles/${DATE}-${ATTEMPT_ID}}"

mkdir -p "$OUTDIR"
TMPDIR=$(mktemp -d)

pushd "$TMPDIR" >/dev/null
node --prof "$OLDPWD/dist/perf/profile.js" "$FIXTURE" "$LISTENER" 5000 "$ATTEMPT_ID"
LOG=$(ls isolate-*.log | head -n 1)
node --prof-process "$LOG" > "$OLDPWD/$OUTDIR/cpu-${FIXTURE}-${LISTENER}.txt"
popd >/dev/null
rm -rf "$TMPDIR"

echo "→ $OUTDIR/cpu-${FIXTURE}-${LISTENER}.txt"
