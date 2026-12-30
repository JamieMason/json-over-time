#!/usr/bin/env bash
# Usage: pnpm run profile:cpu [workload] [milliseconds] [output directory]
set -euo pipefail

directory="${3:-logs/profiles}"
mkdir -p "$directory"
run=$(mktemp -d "$directory/cpu.XXXXXX")
node --prof --no-logfile-per-isolate --logfile="$run/v8.log" build/scripts/profile.js "${1:-events}" "${2:-5000}"
node --prof-process "$run/v8.log" > "$run/cpu.txt"
echo "$run/cpu.txt"
