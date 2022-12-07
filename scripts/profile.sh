#!/usr/bin/env bash

rm -f ./*.log profile.v8log.json
node --prof ./dist/perf/profile.js
node --prof-process --preprocess -j isolate*.log > profile.v8log.json
deoptigate

