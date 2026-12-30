#!/usr/bin/env bash
# Usage: pnpm run profile:heap [workload] [milliseconds] [output directory]
set -euo pipefail

directory="${3:-logs/profiles}"
mkdir -p "$directory"
run=$(mktemp -d "$directory/heap.XXXXXX")
node --heap-prof --heap-prof-name=allocations.heapprofile --heap-prof-dir="$run" --heap-prof-interval=4096 \
  build/scripts/profile.js "${1:-events}" "${2:-5000}"
echo "$run/allocations.heapprofile"
