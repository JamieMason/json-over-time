# Streaming selection benchmarks

## Comparing all versions

Run `pnpm run bench` on a quiet machine with Node 24.9 or later and a full
Git clone. Use `pnpm run bench --list` to see the versions, selections and
chunk sizes. Run `pnpm run bench --verify` to check the outputs without
collecting timings.

The [runner](src/perf/bench.ts) compares 32 numbered versions across ten
workloads. Each gets the same input bytes and delivers the same values
and paths. The original parsers emit every descendant, so their timings
include filtering the events. Selectors request whole array elements or
one property per element. The native reference decodes and parses the
whole document before delivering results.

- v00 to v19 come from the [attempt registry](src/attempts/registry.ts).
  Number 15 was a profiling exercise. The split string workload uses
  65,536 bytes per string, the largest all 19 implementations handle.
- v20 has its own [source file](src/attempts/v20-native-slices.ts).
- The runner builds v21 to v32 from [pinned Git revisions](src/perf/lib/versions.ts)
  in a temporary directory. v21 and v22 share a row, as do v23 and v24.
  Only Web Stream delivery changed between each pair. The current parser
  gets a separate row whenever its source differs from all snapshots.

Each parser and workload runs in a fresh Node process with three warmups
and seven timed runs. Timing includes parser creation, chunk views and
callback delivery. A separate pass checks the values, paths, order and
count against `JSON.parse`. A failed check excludes that parser from the
ranking. Missing revisions and failed checks make the command exit with
a non-zero status.

Each workload column shows median milliseconds per document. The ranking
uses the geometric mean of the ten median throughputs in MB/s, giving
each workload equal weight. The last two columns show the highest median
time to first result and highest process peak RSS across workloads.
The runner records peak RSS after the first warmup. It includes Node and
the input bytes, before the runner builds the reference document.

The runner alternates version order between workloads. Repeat in the
opposite order to see whether the ranking holds. Use an odd number of
runs. The JSON report includes individual timings for each workload.

```sh
pnpm run bench --runs 11
pnpm run bench --runs 11 --reverse
pnpm --silent run bench --json > comparison.json
```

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

## v23 values-only delivery, 20 December 2026

When the consumer can omit paths, `selectValues` skips index-to-string
conversion and path assembly. The corresponding stream adapters skip
allocating event pairs. For a validated batch of whole array elements,
the value batch adapter can take the array directly from `JSON.parse`.
If an earlier match finished in the same window, it combines the arrays
in order. Selecting a property still requires checking each row.

We reran all six modes with the [stream benchmark](src/perf/bench-streams.ts)
on Node v24.22.3 arm64. Each pair below shows **with paths / values only**.
Times are medians over nine timed runs with 64 KiB chunks. Speedups compare
the two batch modes. First-result latency and peak process RSS also refer
to batches, using the same measurement method as v22.

| Selection          |   Callback ms | Individual ms |      Batch ms | Batch speedup |      First ms |  Peak RSS MiB |
| ------------------ | ------------: | ------------: | ------------: | ------------: | ------------: | ------------: |
| string-heavy rows  | 45.63 / 46.20 | 47.52 / 47.47 | 46.57 / 46.77 |         1.00× | 0.163 / 0.172 | 114.1 / 114.3 |
| string-heavy actor | 56.41 / 57.43 | 57.37 / 57.58 | 56.59 / 57.49 |         0.98× | 0.199 / 0.240 | 106.5 / 112.1 |
| number-heavy rows  |   6.80 / 4.81 | 16.80 / 15.89 |   8.65 / 5.26 |         1.64× | 0.210 / 0.146 |   85.1 / 68.8 |
| deeply-nested rows |   3.49 / 3.65 |   4.21 / 3.96 |   3.79 / 3.63 |         1.04× | 0.263 / 0.270 |   65.5 / 65.3 |
| non-ascii rows     |   2.93 / 2.73 |   5.92 / 5.37 |   4.11 / 2.80 |         1.47× | 0.141 / 0.122 |   71.1 / 66.3 |

Numbers and Unicode strings saw the clearest gains. For 200,000 numbers,
both modes delivered 59 batches. The values-only run peaked 16.3 MiB lower
in process RSS. Whole records and actor projections showed overlapping timing
ranges on this busy machine. Their small differences are inconclusive.

With 1 KiB chunks and five timed runs, the numeric batch median dropped from
11.63 ms to 8.46 ms, and Unicode from 6.83 ms to 6.08 ms. Whole records were
again similar (97.15 ms and 97.46 ms). Choose paths when you need to identify
a match, especially where some records omit a field.

```sh
pnpm run bench:streams 65536 9
pnpm run bench:streams 1024 5
```

## v24 combining ready input chunks, 20 December 2026

Small chunks leave fewer complete array elements for each call to
`JSON.parse`. With `{ coalesce: true }`, the stream adapters deliver the
first result as usual, then combine up to 128 immediately available chunks
in a reusable 64 KiB buffer. If the next read is still pending after one
microtask, the adapter saves that read and parses the current window.

We compared all four stream modes in fresh Node v24.22.3 arm64 processes
on a busy machine. The table shows **off / on** for values-only batches
with 1 KiB chunks available on demand. Times are medians of seven runs.
Peak process RSS includes Node and the input buffer, measured during the
first untimed pass as in v22.

| Selection          |      Batches |     Median ms | Speedup |      First ms |  Peak RSS MiB |
| ------------------ | -----------: | ------------: | ------: | ------------: | ------------: |
| string-heavy rows  | 10,302 / 502 | 99.19 / 51.94 |   1.91× | 0.110 / 0.102 | 107.0 / 115.8 |
| string-heavy actor | 10,276 / 502 | 75.72 / 64.92 |   1.17× | 0.111 / 0.120 | 104.0 / 111.4 |
| number-heavy rows  |   3,749 / 60 |   8.50 / 5.89 |   1.44× | 0.090 / 0.072 |   74.0 / 69.6 |
| deeply-nested rows |   1,071 / 18 |   6.27 / 4.53 |   1.38× | 0.076 / 0.068 |   72.1 / 66.7 |
| non-ascii rows     |   2,554 / 41 |   5.74 / 3.48 |   1.65× | 0.081 / 0.067 |   72.8 / 68.9 |

Whole string-heavy records reached 631 MB/s, up from 331 MB/s. Peak RSS
rose by 8.8 MiB for that workload. First-result differences were small
enough to treat as noise. In a separate streaming check, the values-only
batch adapter consumed 262,144 generated records (268 MB) with a 16 MiB
V8 old-space limit. That limit covers only part of process memory.

### How much does the source matter?

We repeated the whole-record comparison for five timed runs per case.
`--burst N` schedules each group of N chunks with Node's `setImmediate`
to simulate gaps between groups. These are in-memory streams, so the
timings include event loop scheduling and exclude network transfer.

| Chunk size | Source             | Batches off / on | Median ms off / on |
| ---------- | ------------------ | ---------------: | -----------------: |
| 1 KiB      | 1 chunk per turn   |  10,302 / 10,302 |    534.72 / 544.67 |
| 1 KiB      | 8 chunks per turn  |   10,302 / 3,037 |    161.97 / 141.09 |
| 1 KiB      | 64 chunks per turn |     10,302 / 502 |     106.55 / 61.55 |
| 16 KiB     | ready on demand    |      1,837 / 502 |      67.57 / 51.68 |
| 64 KiB     | ready on demand    |        501 / 501 |      47.18 / 48.38 |

Coalescing helped when small chunks arrived together. With gaps between
every chunk, the extra read yielded no larger batches. A 64 KiB input
already fills a window. We kept coalescing opt-in because it can raise
peak memory and leave one source read outstanding while the consumer pauses.

```sh
pnpm run bench:streams 1024 7 --coalesce
pnpm run bench:streams 1024 5 --coalesce --burst 8
```

## v25 property selection, 20 December 2026

CPU profiles of `[EACH, 'actor']` and `[EACH, 'payload']` showed substantial
time spent verifying that `JSON.parse` preserved all matching keys. The
previous check counted quoted names even in string values. A nested key
or an extra occurrence could disable batching for the rest of the document.

The selector now checks for a quoted literal key followed by optional
whitespace and a colon. Native parsing still validates the input first.
Unicode escapes in a candidate batch still trigger incremental parsing.
If the count differs from the number of rows with that own property, the
parser scans the window before emitting any matches from that batch. It
retries after 1, 5, 21, 85 and then 128 eligible windows, resetting the
delay after a successful batch or completed document. This limits repeated
work when names like `id` appear throughout nested data. The incremental
scanner also consumes runs of spaces in one step.

### Callback results

We ran the same property benchmark against the selectors from `ebae29d`
and `117190d` on Node v24.22.3 arm64. Each case used its own process,
64 KiB chunks and nine timed runs. The table shows median elapsed time.
These are exploratory results on a busy machine.

| Input          | Selection     | Matches | v24 ms | v25 ms |
| -------------- | ------------- | ------: | -----: | -----: |
| string-heavy   | whole records |  11,351 |  44.77 |  49.83 |
| string-heavy   | actor         |  11,351 |  55.49 |  49.39 |
| string-heavy   | payload       |  11,351 |  57.06 |  52.25 |
| string-heavy   | id            |  11,351 |  59.43 |  56.58 |
| nested-once    | payload       |  11,353 |  79.50 |  53.06 |
| short-key      | x             | 100,000 |  12.47 |  13.03 |
| matching-value | x             | 100,000 |  22.39 |  13.33 |

The largest gains came from avoiding unnecessary fallback. The
`nested-once` fixture prepends two records, with a nested `payload` in
the second. The two compact fixtures differ only in whether a sibling
string equals the selected key. All cases check the emitted count.

Whole-record timings varied. Two follow-up runs in alternating order
gave v24 medians of 45.06 and 46.36 ms and v25 medians of 45.91 and
45.22 ms. Treat the whole-record difference as inconclusive. The
short-key case showed a small regression. A separate single-character
search helped `x` but lost time on letters common in the rest of the
input, so we kept one property check. At 1 KiB, few large records fit
in each chunk and the benefit from batching is less predictable.

The property suite runs the current synchronous selector with paths.
The standard selection suite now labels the public parser `current`
instead of using the historical v21 label.

```sh
pnpm run bench:select 65536 9 --properties
pnpm run bench:select 1024 7 --properties
```

## v26 picking several fields, 20 December 2026

`[EACH, pick('id', 'actor')]` returns one object per input record.
Complete records in a window can share a native parse. For a record
spanning windows, the incremental parser keeps only the requested values
and checks the rest of the JSON as it arrives. A picked record uses the
last occurrence of each key, so native batches need no duplicate-key scan.

The [selection benchmark](src/perf/bench-select.ts) compares three ways
to produce the same objects and paths through synchronous callbacks.

- **Separate** feeds one parser per field and joins matches by array index.
- **Manual** selects whole records and copies the fields in a handwritten callback.
- **Pick** names the fields in one selector.

Both fixtures have every requested field exactly once per row. The event
fixture has 11,351 records. The compact fixture has 100,000 small records
with four fields each. Each case runs in a fresh Node v24.22.3 arm64
process. After timing, the harness compares every result and path with
a projection of the original document parsed by `JSON.parse`.

| Input   | Fields             | Chunk  | Separate ms | Manual ms | Pick ms |
| ------- | ------------------ | ------ | ----------: | --------: | ------: |
| Events  | id, actor          | 64 KiB |      163.45 |     47.99 |   44.18 |
| Events  | id, actor, payload | 64 KiB |      171.69 |     48.78 |   48.64 |
| Compact | id, actor          | 64 KiB |       36.19 |      9.59 |   12.46 |
| Compact | id, actor, payload | 64 KiB |       52.91 |     10.16 |   17.27 |
| Events  | id, actor          | 1 KiB  |      144.18 |    102.50 |   73.92 |
| Events  | id, actor, payload | 1 KiB  |      244.28 |    102.13 |  102.84 |
| Compact | id, actor          | 1 KiB  |       47.37 |     13.66 |   17.35 |
| Compact | id, actor, payload | 1 KiB  |       68.90 |     13.27 |   18.93 |

These are medians of nine runs at 64 KiB and seven at 1 KiB from a repeat
of the full comparison. The machine was busy. In the first run the
64 KiB two-field event case varied from 57.81 to 186.66 ms for pick.
Treat small differences as inconclusive until repeated on a quiet machine.

Picking two fields can avoid building a large payload when records span
chunks. Including the payload brought event timings close to manual
projection. On compact records the handwritten callback consistently won.
Specializing object construction for two fields helped that compact case
but did little for events, and the three-field variant slowed down.
The implementation uses a single set of field names for all record shapes.

In a separate memory check, a record with a 128 MiB unselected string
between two small fields was fed in 16 KiB chunks. Both fields were
returned with `maxChars` set to 5 and a 16 MiB V8 old-space limit. That
limit covers only part of process memory. Picked values still occupy
memory together until their record closes.

```sh
pnpm run bench:select 65536 9 --pick
pnpm run bench:select 1024 7 --pick
```

## v27 split records and small picks, 20 December 2026

These runs used the same harness and fixtures with the selectors from
`c7d27f5` and `ecfe387`. Each case ran in a fresh process on a busy arm64
machine with Node v24.22.3. All times below are medians in milliseconds.

### Whole records

The parser now locates quotes in selected containers with `indexOf` and
checks the preceding backslashes to distinguish escaped quotes. The native
parser validates the contents before delivery. An escape error inside a
selected container can surface at its closing delimiter. Skipped strings
still go through incremental validation.

When an array element spans windows, the parser can combine its buffered
prefix with the next group of complete elements. The previous separator
is only a hint. A failed parse leaves all incremental state intact.
The prefix must fit within the length of the current input, and the
combined source is capped at 65,536 UTF-16 code units or the configured
match limit, whichever is smaller. No additional source read is needed.

The callback benchmark selected `[EACH]` with paths over 11,351 events
(32,789,031 bytes) for eleven timed runs per case.

| Chunk  | v26 ms | v27 ms | Time saved | v27 MB/s |
| ------ | -----: | -----: | ---------: | -------: |
| 1 KiB  |  91.03 |  65.43 |      28.1% |    501.1 |
| 4 KiB  |  79.41 |  56.33 |      29.1% |    582.1 |
| 16 KiB |  64.29 |  46.40 |      27.8% |    706.7 |
| 64 KiB |  46.29 |  41.91 |       9.5% |    782.3 |

With nine timed runs through `valueBatchesFromFetch` and coalescing off,
the 1 KiB median fell from 98.77 to 71.65 ms and the 16 KiB median from
65.57 to 48.84 ms. Batch counts were unchanged at 10,302 and 1,837.
First delivery stayed near 0.1 ms in these in-memory streams. Peak
process RSS, including the input buffer, was 104–106 MiB across the four
processes. Small memory differences need a quieter machine to interpret.

At 1 KiB, deeply nested rows improved from 5.30 to 4.47 ms. Numbers took
8.11 and 8.43 ms, and Unicode strings took 4.42 and 4.31 ms. The timing
ranges overlapped for both scalar cases. Neither uses the container scanner.

### Small picks

For up to three distinct fields, each name now has its own property access
in the projection loop. Each access still checks for an own property.
Larger picks and those containing `__proto__` keep the general path.
The table covers 100,000 compact records with paths and fifteen timed runs.

| Fields             | Chunk  | v26 ms | v27 ms |
| ------------------ | ------ | -----: | -----: |
| id, actor          | 1 KiB  |  15.89 |  13.94 |
| id, actor, payload | 1 KiB  |  17.32 |  15.32 |
| id, actor          | 64 KiB |  11.95 |  10.55 |
| id, actor, payload | 64 KiB |  13.57 |  11.65 |

```sh
pnpm run bench:select 16384 11
pnpm run bench:streams 1024 9
pnpm run bench:select 65536 15 --pick
```

## v28 adaptive stream windows, 20 December 2026

We tested on Node v24.22.3 arm64 while another project ran mutation tests.
Treat the timings as exploratory. Each delivery mode ran in a fresh
process with an in-memory response, an initial pass for peak process RSS,
two more warmups and nine timed runs. RSS includes Node and the input.
First delivery and total time are medians. No coalescing was used.

### Choosing a ceiling

With 1 MiB input chunks, the stream can use the full range of window
sizes. Each row below selects whole records from the 32,789,031-byte
event fixture with `valueBatchesFromFetch`. The pairs show **fixed /
adaptive** at the same byte ceiling.

| Ceiling |      Total ms |      First ms |  Peak RSS MiB |
| ------- | ------------: | ------------: | ------------: |
| 64 KiB  | 43.73 / 43.39 | 0.178 / 0.111 | 114.8 / 113.2 |
| 128 KiB | 49.54 / 49.38 | 0.282 / 0.113 | 117.3 / 118.2 |
| 256 KiB | 61.62 / 62.10 | 0.558 / 0.130 | 119.0 / 120.1 |
| 512 KiB | 58.27 / 57.28 | 0.878 / 0.152 | 133.3 / 132.7 |
| 1 MiB   | 50.61 / 51.62 | 1.973 / 0.163 | 169.0 / 166.7 |

Some earlier trials favored 1 MiB for total time. They also used over
40 MiB more process memory than 64 KiB. We kept the 64 KiB ceiling and
made it configurable. Larger input windows alone gave no consistent
throughput gain.

### First results and dense input

The stream adapters start with a 1 KiB window, or less if the ceiling
or input chunk is smaller. They estimate the next window's match count
from the last substantial window. When the estimate exceeds 4,096,
they halve the size until it fits the target or reaches 4 KiB, always
respecting the configured ceiling. This is a heuristic. A sudden change
in density can still produce a larger batch. Synchronous callbacks have
no stream queue and use fixed windows.

We repeated the comparison with 64 KiB chunks and a 64 KiB ceiling,
reversing delivery order on the second pass. Each pair below is **fixed /
adaptive**. Events include paths. Value batches omit paths.

| Input and delivery             | First ms, forward | First ms, reverse | Total ms, forward | Total ms, reverse |
| ------------------------------ | ----------------: | ----------------: | ----------------: | ----------------: |
| Whole records, value batches   |     0.216 / 0.136 |     0.226 / 0.149 |     53.12 / 51.30 |     54.01 / 54.37 |
| Actor, value batches           |     0.287 / 0.126 |     0.267 / 0.135 |     65.82 / 65.13 |     64.82 / 64.31 |
| Floating-point numbers, events |     0.275 / 0.142 |     0.275 / 0.134 |     22.25 / 22.94 |     20.82 / 21.25 |
| Unicode strings, events        |     0.190 / 0.128 |     0.197 / 0.131 |       6.88 / 7.46 |       6.81 / 7.75 |
| Single digits, events          |     1.210 / 0.149 |     1.250 / 0.141 |     24.45 / 22.99 |     25.15 / 23.81 |

For 300,000 single digits delivered individually, peak RSS fell from
110.0 to 84.3 MiB and from 108.0 to 84.3 MiB in reverse order. With
value batches, the same input went from 10 deliveries to 75. Applications
with expensive work per batch may prefer fixed windows. The first record
must still finish before delivery. For 90,000-character fields, first
batch latency in the forward run rose from 0.173 to 0.204 ms.

Total times varied. Unicode events took longer in both passes above,
but a separate 25-run check in both orders gave mixed results. Recheck
throughput on an idle machine before drawing conclusions.

```sh
pnpm run bench:streams 65536 9 --windows 65536
pnpm run bench:streams 65536 9 --windows 65536 --reverse
pnpm run bench:streams 1048576 9 --windows 262144
```

## v29 UTF-8 decoding for short chunks, 20 December 2026

For very small chunks, calling `TextDecoder` can cost more than decoding
the bytes directly. The selector now decodes up to 10 bytes inline, or
up to 32 when a multibyte character touches a boundary. It keeps only
the state of an unfinished character between calls. Larger chunks still
use the native decoder. Both paths reject malformed and truncated UTF-8,
including in skipped fields. There is no new option or buffering delay.

We measured `selectJson([EACH], listener)` on three 236,459-byte arrays
of 4,096 records. Each text field occupies 36 bytes. The mixed case
uses multibyte text every eighth record. Timings include making chunk
views, parsing, path creation and callback delivery. A separate pass
checks each value and path against the full document.

Each pair is **v28 / v29** in median milliseconds for nine timed runs
per process after three warmups, on a busy arm64 machine with Node
v24.22.3. The reverse pass ran v29 first and went from large to small
chunks.

| Chunk  | Order   |         ASCII |         Mixed |    Multibyte |
| ------ | ------- | ------------: | ------------: | -----------: |
| 1 B    | Forward | 26.48 / 11.37 | 31.21 / 11.04 | 39.67 / 9.76 |
| 1 B    | Reverse | 26.04 / 11.07 | 28.25 / 10.76 | 37.70 / 9.44 |
| 4 B    | Forward |   8.06 / 5.01 |   9.30 / 4.71 | 15.53 / 4.77 |
| 4 B    | Reverse |   7.84 / 4.19 |   8.99 / 4.38 | 14.72 / 4.33 |
| 16 B   | Forward |   2.96 / 2.57 |   3.58 / 2.84 |  5.81 / 3.48 |
| 16 B   | Reverse |   2.99 / 2.64 |   3.54 / 2.76 |  5.44 / 3.36 |
| 32 B   | Forward |   2.06 / 1.90 |   2.44 / 2.07 |  3.55 / 3.13 |
| 32 B   | Reverse |   2.08 / 1.86 |   2.47 / 2.00 |  3.58 / 3.09 |
| 128 B  | Forward |   1.40 / 1.34 |   1.50 / 1.56 |  1.73 / 1.88 |
| 128 B  | Reverse |   1.33 / 1.33 |   1.44 / 1.44 |  1.64 / 1.75 |
| 1 KiB  | Forward |   0.70 / 0.64 |   0.77 / 0.78 |  0.88 / 0.91 |
| 1 KiB  | Reverse |   0.67 / 0.67 |   0.70 / 0.81 |  0.86 / 0.85 |
| 64 KiB | Forward |   0.43 / 0.43 |   0.50 / 0.51 |  0.52 / 0.50 |
| 64 KiB | Reverse |   0.42 / 0.44 |   0.50 / 0.50 |  0.52 / 0.50 |

All three inputs improved through 32 bytes in both orders. At 128 bytes
the multibyte case slowed in both passes. A 31-run follow-up gave mixed
results, so this case deserves another look on an idle machine.
The larger string-heavy fixture showed little change. At 1 KiB the
pairs were 66.52 / 65.60 and 65.98 / 65.04 ms. At 64 KiB they were
41.67 / 41.85 and 42.74 / 43.37 ms.

To repeat the three inputs with the current selector, vary the first
argument in bytes.

```sh
pnpm run bench:select 4 9 --utf8
```

## v30 values spanning chunks, 20 December 2026

The selector concatenates the first 32 pieces of a key or value directly.
Longer spans switch to an array and compact every 1,024 entries. The last
piece participates in the final join. Selected strings now share the
container scanner's quote search. Native parsing validates the whole
string at its closing quote. For keys and skipped strings that continue
into a new window, the parser searches for the first quote, backslash or
control character and resumes incremental validation there.

### Time to parse and deliver all matches

Each pair is **v29 / v30** in median milliseconds on a busy arm64 machine
with Node v24.22.3. We ran the same harness against `911b31d` and
`bda66f7`, with three warmups and nine timed runs per process. The reverse
pass swapped version order and went from large to small chunks. Both
passes checked each value and path after timing.

Short records have a 95-byte text field and an ID. Long records have
90,000 bytes between the JSON quotes, including any escapes. The ID
case reads the ID and skips the long text. There are 65,536 short or
90 long records per document.

| Selection     | Chunk  |       Forward |       Reverse |
| ------------- | ------ | ------------: | ------------: |
| Short records | 128 B  | 49.78 / 29.16 | 30.60 / 22.46 |
| Short records | 1 KiB  | 11.43 / 10.97 |   9.34 / 9.10 |
| Short records | 64 KiB |   6.63 / 8.06 |   6.66 / 7.86 |
| Long records  | 128 B  | 21.48 / 12.76 |  10.24 / 8.75 |
| Long records  | 1 KiB  |   3.78 / 4.18 |   3.77 / 3.47 |
| Long records  | 64 KiB |   5.12 / 4.95 |   4.56 / 5.15 |
| Plain text    | 128 B  |  31.11 / 9.43 |  17.58 / 9.29 |
| Plain text    | 1 KiB  |  10.43 / 4.20 |   9.99 / 3.44 |
| Plain text    | 64 KiB |  11.32 / 4.04 |  10.58 / 4.30 |
| Escaped text  | 128 B  | 20.09 / 10.89 | 19.31 / 12.42 |
| Escaped text  | 1 KiB  |  14.53 / 5.76 |  13.66 / 5.60 |
| Escaped text  | 64 KiB |  14.79 / 6.66 |  13.40 / 6.36 |
| ID            | 128 B  | 14.15 / 11.14 | 13.78 / 11.18 |
| ID            | 1 KiB  |   7.74 / 5.40 |   8.06 / 5.20 |
| ID            | 64 KiB |   9.70 / 7.55 |   9.27 / 7.30 |

The clearest gains came from selecting long strings. Whole records gave
mixed results. The first 128-byte pass was especially noisy. We repeated
the short records with 21 timed runs. At 128 bytes the pairs were
28.17 / 25.58 and 28.24 / 25.00 ms. At 64 KiB the earlier slowdown
did not repeat, with 7.69 / 7.78 and 7.67 / 7.57 ms. Recheck these on
an idle machine.

### Allocation and retained memory

For short records we summed V8's `allocated` counters from
`--trace-gc-nvp` between forced collections around nine parses and
divided by nine. These are approximate cumulative JS allocations per
document, including chunk views and callback delivery. Peak memory and
live heap are separate measurements.

| Chunk  | v29 MiB | v30 MiB |
| ------ | ------: | ------: |
| 128 B  |   48.48 |   38.53 |
| 1 KiB  |   30.28 |   29.05 |
| 64 KiB |   29.59 |   29.56 |

We also fed a single string of 1,048,544 ASCII characters one byte at a
time. After GC just before its closing quote, both versions retained about
1.06 MiB above the initial heap. A prototype that concatenated every piece
retained about 32 MiB. This is why compaction remains important.

To repeat the timing and output checks on the current version, run

```sh
pnpm run bench:select 128 9 --split
pnpm run bench:select 1024 9 --split
pnpm run bench:select 65536 9 --split
```

## v31 skipped arrays, numbers and keys, 21 December 2026

In an array outside the selector path, a sticky regular expression
validates up to 128 comma-terminated primitive items at a time. The cap
limits the engine's stack use. A partial number, string escape, container
or unexpected character returns control to the incremental scanner.
We also tried grouping object fields. That slowed down the event fixture,
so objects still use the ordinary key and value checks.

The scanner now consumes digit runs and compares unescaped literal keys
in place. After checking the JSON syntax it can convert individual numbers
with `Number` and emit booleans and `null` directly.

### Callback timings

Each pair is **v30 / v31** in median milliseconds for nine timed parses
per process on Node v24.22.3 arm64. The same harness ran with selectors
from `0946210` and `e53ab03` in both orders on a busy machine. Timings
include chunk views, path construction and callback delivery.

| Selection                 | Order   |         128 B |         1 KiB |        64 KiB |
| ------------------------- | ------- | ------------: | ------------: | ------------: |
| ID after floats           | Forward |  14.74 / 6.64 |  11.71 / 2.67 |  11.61 / 2.16 |
| ID after floats           | Reverse |  15.23 / 6.93 |  12.43 / 2.77 |  12.13 / 2.32 |
| ID after mixed primitives | Forward |  13.21 / 4.27 |  11.13 / 2.18 |  11.62 / 2.18 |
| ID after mixed primitives | Reverse |  13.74 / 4.56 |  12.63 / 2.31 |  12.46 / 2.31 |
| ID repeated at two depths | Forward | 19.64 / 17.50 | 16.55 / 15.48 | 16.98 / 15.35 |
| ID repeated at two depths | Reverse | 20.40 / 18.84 | 18.14 / 16.43 | 18.36 / 17.18 |
| Boolean and null elements | Forward |  13.90 / 9.29 |   3.71 / 3.54 |   3.19 / 3.12 |
| Boolean and null elements | Reverse |  14.03 / 9.90 |   3.91 / 4.20 |   3.31 / 3.53 |
| Floating-point elements   | Forward | 23.88 / 17.97 |   7.87 / 7.45 |   6.64 / 6.49 |
| Floating-point elements   | Reverse | 25.66 / 19.73 |   8.59 / 8.24 |   8.01 / 7.08 |
| Event fixture ID          | Forward | 74.80 / 69.82 | 55.20 / 53.20 | 57.20 / 54.91 |
| Event fixture ID          | Reverse | 79.50 / 77.18 | 63.21 / 60.40 | 61.26 / 58.09 |

The largest improvement was for 20 records with an ID following an array
of 10,000 floats or 24,000 mixed primitives. Each array is larger than
the default window. Reading every element benefited most at 128 bytes,
where v31 still parsed elements individually. The smaller differences
on the event fixture need a quiet-machine check.

As a separate stress test, we streamed 64 MiB of repeated `0,` pairs
before a final number and a selected ID, with a 24 MiB V8 old-space limit.
With 64 KiB windows, time fell from 402 to 81 ms and peak RSS rose from
54 to 59 MiB. At 1 MiB windows, time fell from 439 to 84 ms and peak RSS
rose from 68 to 72 MiB. These are single runs. RSS includes the runtime,
buffers and other memory outside old space.

```sh
pnpm run bench:select 128 9 --scan
pnpm run bench:select 1024 9 --scan
pnpm run bench:select 65536 9 --scan
```

## v32 short batches and nested arrays, 21 December 2026

### Short batches

Windows of 64–511 decoded UTF-16 code units now qualify for a native
batch of whole primitive items when the selector ends in `EACH`. The
first item still goes to the listener immediately. Lowering the threshold
for all selectors cost time when a guess ended inside a nested value.
For these short windows we use the final comma only if the window has
no quotes or brackets. Otherwise we reuse the primitive scanner to find
a complete run. Property selection and container batching still use the
512-unit threshold.

Each pair is **v31 / short batches** (`afe4fe6` / `5094a05`). These are
median callback times in milliseconds for nine timed runs in fresh
processes on a busy arm64 machine with Node v24.22.3. We used the same
harness in both orders, with 240,001 booleans and nulls, 200,000 short
strings containing commas or 200,000 floating-point numbers.

| Chunk  | Order   | Booleans and nulls |       Strings |        Floats |
| ------ | ------- | -----------------: | ------------: | ------------: |
| 64 B   | Forward |        9.51 / 6.78 | 19.42 / 16.41 | 20.07 / 20.78 |
| 64 B   | Reverse |       9.53 / 10.23 | 22.46 / 16.37 | 21.12 / 22.43 |
| 128 B  | Forward |        9.13 / 5.16 | 18.36 / 12.57 | 17.59 / 13.98 |
| 128 B  | Reverse |        8.98 / 5.17 | 17.89 / 12.77 | 17.38 / 13.84 |
| 256 B  | Forward |        8.83 / 4.27 | 17.52 / 11.34 |  16.10 / 9.98 |
| 256 B  | Reverse |        9.52 / 4.57 | 17.72 / 12.96 | 15.73 / 10.96 |
| 64 KiB | Forward |        3.25 / 3.35 |   7.79 / 7.78 |   6.58 / 6.52 |
| 64 KiB | Reverse |        3.28 / 3.19 |   7.91 / 7.97 |   6.41 / 6.59 |

All three cases improved in both orders at 128 and 256 bytes. At 64 bytes
the float array was slightly slower in both passes. Few complete floats
fit in a window that small. Large windows showed little change.

### Nested array boundaries

For larger windows the separator hint now includes up to eight consecutive
opening brackets. For example, `,[[` can distinguish a row from its
children starting with `,[`. The parser still validates the entire batch
and falls back to incremental scanning on a failed guess.

We ran `scan-arrays` on 40,000 rows of three inner arrays and a final
empty array. Each pair is **short batches / longer hint**
(`5094a05` / `58f2684`) in median milliseconds for 11 timed runs.

| Chunk  |      Forward |      Reverse |
| ------ | -----------: | -----------: |
| 512 B  | 12.44 / 5.68 | 12.90 / 5.86 |
| 1 KiB  | 11.02 / 5.40 | 11.31 / 5.51 |
| 64 KiB |  9.52 / 5.15 |  9.31 / 4.97 |

These gains depend on repeated nesting. Arrays of flat records do not
share that pattern. To rerun both workloads with the current selector,
use the scan suite.

```sh
pnpm run bench:select 128 9 --scan
pnpm run bench:select 256 9 --scan
pnpm run bench:select 1024 11 --scan
```

### Skipped strings

We also tried switching from character checks to a regular expression
partway through a skipped string within a window. On 64 KiB chunks,
switching after 64 characters reduced one synthetic run with long fields
from 7.89 to 5.94 ms. In the same sweep, selecting the event ID went
from 56.32 to 58.11 ms. Other cutoffs and smaller chunks gave mixed
results. We kept the existing search at window boundaries.
