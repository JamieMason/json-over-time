#!/usr/bin/env bash
# Isolated benchmark: one fresh `node` subprocess per attempt × fixture ×
# listener cell, repeated $RUNS times, aggregates median + min/max.
#
# Usage: scripts/bench-isolated.sh [attempts] [fixtures] [listeners] [ms] [runs]
#   attempts:  comma-list of ids ("v10,v13") or "all" (default: champion + last)
#   fixtures:  comma-list ("string-heavy,number-heavy,deeply-nested,non-ascii") or "all"
#   listeners: 0arg,2arg or "all"
#   ms:        targetMs per run (default 5000)
#   runs:      runs per cell (default 3, drop run 1 for warm-up)
#
# Output: a single TSV table with median ops/sec per cell.

set -euo pipefail

ATTEMPTS_ARG="${1:-default}"
FIXTURES_ARG="${2:-all}"
LISTENERS_ARG="${3:-all}"
MS="${4:-5000}"
RUNS="${5:-3}"

if [[ "$ATTEMPTS_ARG" == "default" ]]; then
  CHAMP=$(node -e "import('./dist/attempts/registry.js').then(m => process.stdout.write(m.CHAMPION.id))")
  LAST=$(node -e "import('./dist/attempts/registry.js').then(m => { const a=m.ATTEMPTS; process.stdout.write(a[a.length-1].id); })")
  if [[ "$CHAMP" == "$LAST" ]]; then
    ATTEMPTS=("$CHAMP")
  else
    ATTEMPTS=("$CHAMP" "$LAST")
  fi
elif [[ "$ATTEMPTS_ARG" == "all" ]]; then
  ATTEMPTS=($(node -e "import('./dist/attempts/registry.js').then(m => process.stdout.write(m.ATTEMPTS.map(a=>a.id).join(' ')))"))
else
  IFS=',' read -ra ATTEMPTS <<< "$ATTEMPTS_ARG"
fi

if [[ "$FIXTURES_ARG" == "all" ]]; then
  FIXTURES=("string-heavy" "number-heavy" "deeply-nested" "non-ascii")
else
  IFS=',' read -ra FIXTURES <<< "$FIXTURES_ARG"
fi

if [[ "$LISTENERS_ARG" == "all" ]]; then
  LISTENERS=("0arg" "2arg")
else
  IFS=',' read -ra LISTENERS <<< "$LISTENERS_ARG"
fi

# Print header.
printf "attempt\tfixture\tlistener\tmedian_ops\tmin_ops\tmax_ops\tmedian_MB/s\truns\n"

for a in "${ATTEMPTS[@]}"; do
  for f in "${FIXTURES[@]}"; do
    for l in "${LISTENERS[@]}"; do
      OPS=()
      MBS=()
      for ((r=1; r<=RUNS+1; r++)); do
        # First run is warm-up — discarded.
        LINE=$(node --expose-gc dist/perf/bench-cell.js "$a" "$f" "$l" "$MS" 2>/dev/null)
        if [[ "$r" -eq 1 ]]; then continue; fi
        OPS_RAW=$(echo "$LINE" | awk -F'\t' '{print $4}')
        MB_RAW=$(echo "$LINE" | awk -F'\t' '{print $5}')
        OPS+=("$OPS_RAW")
        MBS+=("$MB_RAW")
      done
      # Sort & take median.
      MEDIAN_OPS=$(printf '%s\n' "${OPS[@]}" | sort -n | awk -v n="$RUNS" 'NR==int((n+1)/2){print; exit}')
      MIN_OPS=$(printf '%s\n' "${OPS[@]}" | sort -n | head -n1)
      MAX_OPS=$(printf '%s\n' "${OPS[@]}" | sort -n | tail -n1)
      MEDIAN_MB=$(printf '%s\n' "${MBS[@]}" | sort -n | awk -v n="$RUNS" 'NR==int((n+1)/2){print; exit}')
      printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n" "$a" "$f" "$l" "$MEDIAN_OPS" "$MIN_OPS" "$MAX_OPS" "$MEDIAN_MB" "$RUNS"
    done
  done
done
