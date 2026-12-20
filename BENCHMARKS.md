# Streaming selection benchmarks

## 20 December 2026

Exploratory results on a busy arm64 machine running Node v24.22.3. The
[selection benchmark](src/perf/bench-select.ts) ran each combination in
a fresh process with 64 KiB chunks and seven timed runs. Times are medians
in milliseconds. Speedups compare v21 with each earlier implementation.

| Fixture       | Selection | v19 ms | v20 ms | v21 ms | vs v19 | vs v20 | v21 first ms | v21 live Δ MiB |
| ------------- | --------- | -----: | -----: | -----: | -----: | -----: | -----------: | -------------: |
| string-heavy  | rows      | 157.37 |  85.00 |  45.53 |  3.46× |  1.87× |        0.050 |           0.14 |
| string-heavy  | actor     | 157.89 |  61.08 |  55.99 |  2.82× |  1.09× |        0.042 |           0.02 |
| string-heavy  | payload   | 158.54 |  80.34 |  56.42 |  2.81× |  1.42× |        0.045 |           0.15 |
| number-heavy  | rows      |  28.58 |  20.93 |   6.65 |  4.30× |  3.15× |        0.030 |           0.01 |
| deeply-nested | rows      |  14.10 |   5.41 |   3.34 |  4.22× |  1.62× |        0.019 |           0.08 |
| non-ascii     | rows      |  12.19 |   6.09 |   2.91 |  4.19× |  2.09× |        0.040 |           0.01 |

The 32,789,031-byte fixture contains 11,351 events. Parsing whole events
with v21 took 44.33–47.41 ms (median 720 MB/s). Decoding the entire input
and passing it to one `JSON.parse` took 32.64 ms at the median. The first
streamed event arrived after 0.050 ms. This measures elapsed time from the start
of feeding in-memory bytes and excludes network and disk latency.

The live JS heap delta for whole events was 59.21 MiB for v19, 0.13 MiB
for v20 and 0.14 MiB for v21 just before the last chunk. The native result
held 31.44 MiB. These measurements force GC and exclude the fixture. They
do not capture temporary allocations or peak memory.

## What changed

- v19 emits every descendant and retains the root. The benchmark filters
  these events down to the requested outputs.
- v20 scans and parses one matching slice at a time.
- v21 emits the first element immediately, then tries one native batch per
  window. It guesses a boundary using the surrounding whitespace and key
  layout. Only a successful parse from a known element start can advance
  the scanner. Ambiguous duplicate keys or a bad boundary trigger the
  incremental path. A batch may temporarily materialize unselected fields.
- Field selection can cost more than selecting entire records. The parser
  checks that native parsing preserved each requested key occurrence.
- At 1 KiB per chunk, whole events took about 89 ms in v21 and 85 ms in
  v20. Large records span many of these small chunks, leaving few complete
  elements to batch. Number-heavy input still improved from about 21 ms to
  8 ms. Use the chunk sizes your application actually receives.

## Repeating the comparison

Run these on an idle machine. Compare repeated medians and their ranges,
especially for small differences. Each command takes chunk size in bytes
and an odd number of timed runs.

```sh
pnpm run bench:select 65536 15
pnpm run bench:select 16384 15
pnpm run bench:select 1024 15
```

## v22 delivery experiment, 20 December 2026

Use batches when many small values finish in each input chunk. The strongest
result was the numeric array. Batching reduced 200,000 asynchronous deliveries
to 59 and cut median elapsed time from 18.17 ms to 8.45 ms. Large records
and actor selections showed little change relative to run-to-run variation.

The [stream benchmark](src/perf/bench-streams.ts) compares the same selector
with a synchronous callback, `fromFetch` events and `batchesFromFetch` batches.
Each stream consumes a fresh in-memory response using async iteration. The
consumer counts every match, including those inside batches. These times
exclude network and application work.

Node v24.22.3 on arm64, 64 KiB input chunks, three warmups and seven timed
runs per process. Times are medians. Speedup compares batches with individual
events. The last two columns list individual events first and batches second.

| Selection          | Matches | Batches | Callback ms | Events ms | Batches ms | Speedup |      First ms |  Peak RSS MiB |
| ------------------ | ------: | ------: | ----------: | --------: | ---------: | ------: | ------------: | ------------: |
| string-heavy rows  |   11351 |     501 |       49.62 |     49.35 |      46.92 |   1.05× | 0.178 / 0.177 | 114.4 / 114.0 |
| string-heavy actor |   11351 |     501 |       56.97 |     58.26 |      58.08 |   1.00× | 0.190 / 0.213 | 108.3 / 108.1 |
| number-heavy rows  |  200000 |      59 |        7.27 |     18.17 |       8.45 |   2.15× | 0.255 / 0.210 |   87.0 / 84.5 |
| deeply-nested rows |    2000 |      17 |        3.77 |      4.18 |       3.80 |   1.10× | 0.281 / 0.294 |   66.0 / 65.2 |
| non-ascii rows     |   50000 |      40 |        3.21 |      6.55 |       4.04 |   1.62× | 0.178 / 0.145 |   75.5 / 70.9 |

First-result timing ends when the consumer sees its first match. Peak RSS
is the process high-water mark through the first complete pass in a fresh
child process. It includes Node and a preloaded input buffer. Starting RSS
was about 93 MiB for the large fixture and 62–65 MiB for the others. These
values help spot large memory regressions. Small differences on a busy
machine are inconclusive.

A second comparison with 1 KiB chunks and five timed runs still favored
batches for numbers (20.53 ms to 11.47 ms). The large fixture needed
10,302 batches for 11,351 records, with similar times (99.22 ms to 98.28 ms).
Batch delivery is opt-in and preserves the original value and path tuples.

```sh
pnpm run bench:streams 65536 15
pnpm run bench:streams 1024 15
```
