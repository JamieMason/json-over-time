# Benchmarks

[Run the suite](#run-the-suite) · [File streaming](#file-streaming) · [Parser throughput](#parser-throughput) · [Investigate a change](#investigate-a-change)

## Summary

The current parser (v32) processed 11,351 GitHub events in 41.34 ms
with the input in memory. On a 100 MB stream at 25 MB/s, the consumer
received its first event in 3.48 ms. With `response.json()`, it waited
4,179.08 ms for the array.

We recorded these results on 30 December 2026 with Node 26.13.1 on an
Apple M5 Pro (arm64). Other work was running on the machine. Use the
figures as a baseline. Check small differences again on a quiet machine.

## Run the suite

From the repository root, run `pnpm install` and then `pnpm run bench:suite`.
Use Node 26 to match these results. Allow about 20 minutes, 1 GB of
temporary disk space and several GB of free memory.

Each command runs `pnpm run build:tools` first. It compiles the tools and
the current library source into `build/`, leaving `dist/` for the npm package.

| Command                        | What it measures                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| `pnpm run bench:suite`         | Three passes over the ten parser workloads and the full file comparison                   |
| `pnpm run bench:suite --quick` | One pass with three timings per workload and one read per method and rate on a 10 MB file |
| `pnpm run bench`               | One pass over the parser workloads, with 11 timings each                                  |
| `pnpm run bench:files`         | 10 MB and 100 MB files at full speed and 25 MB/s                                          |

The [suite script](benchmarks/suite.ts) runs the two benchmarks in sequence.
On the second pass it reverses the workload order and starts with the
other file reader. Each invocation creates a directory under `logs/` with
the raw JSON for each pass, `summary.json` and `summary.md`.

GitHub Actions runs the quick suite on pushes and pull requests to `dev`.
To run the full suite, choose **Actions → Benchmark → Run workflow**.
Both runs use Node 26. The job summary shows the results, and the
`benchmark-results` artefact includes the raw data.

## File streaming

Both readers start with the same local `Response`. `response.json()`
reads the entire body before returning the array. `json-over-time` uses
`valueBatchesFromStream(response.body, ['*'])`. Both consumers check
every event ID in order and verify the final count.

At 25 MB/s, transferring 100 MB takes four seconds. Streaming lets
the consumer work during that time. After the last chunk, the consumer
needed another 0.30 ms with `json-over-time` and 181.46 ms with
`response.json()`.

Each row shows medians from nine reads, three per pass. Each read runs in
a fresh Node process. The clock starts just before opening the file.

- **First** measures when the consumer receives its first complete event.
- **Last byte** measures when the source delivers the last chunk.
- **Total** includes reading, parsing and checking every event.
- **Tail** measures the time from the last chunk to completion within each read.
- **Peak** shows the highest resident memory (RSS) for the process, including Node and input buffers.

|   MB | Rate MB/s | Method            | First ms | Last byte ms | Total ms | Tail ms | Peak MiB |
| ---: | --------: | ----------------- | -------: | -----------: | -------: | ------: | -------: |
|   10 | unlimited | `response.json()` |    22.87 |         5.08 |    23.39 |   18.30 |   131.66 |
|   10 | unlimited | `json-over-time`  |     1.04 |        21.17 |    21.51 |    0.34 |    80.42 |
|   10 |        25 | `response.json()` |   425.32 |       400.85 |   425.92 |   25.46 |   131.73 |
|   10 |        25 | `json-over-time`  |     3.52 |       400.71 |   400.97 |    0.25 |    80.58 |
|   10 |       100 | `response.json()` |   121.71 |       100.74 |   122.31 |   21.34 |   131.59 |
|   10 |       100 | `json-over-time`  |     1.06 |       100.48 |   100.94 |    0.36 |    80.58 |
|  100 | unlimited | `response.json()` |   199.38 |        30.48 |   202.06 |  171.51 |   614.23 |
|  100 | unlimited | `json-over-time`  |     1.11 |       168.49 |   168.91 |    0.43 |   113.75 |
|  100 |        25 | `response.json()` |  4179.08 |      4001.23 |  4181.63 |  181.46 |   614.97 |
|  100 |        25 | `json-over-time`  |     3.48 |      4000.76 |  4001.07 |    0.30 |   108.44 |
|  100 |       100 | `response.json()` |  1179.78 |      1000.40 |  1182.32 |  181.86 |   612.89 |
|  100 |       100 | `json-over-time`  |     1.03 |      1000.80 |  1001.36 |    0.51 |   110.03 |
|  500 | unlimited | `response.json()` |   971.32 |       139.46 |   984.31 |  839.76 |  2671.27 |
|  500 | unlimited | `json-over-time`  |     1.05 |       782.36 |   782.75 |    0.41 |   151.42 |
|  500 |        25 | `response.json()` | 20838.15 |     20000.65 | 20853.40 |  852.43 |  2669.66 |
|  500 |        25 | `json-over-time`  |     3.47 |     20000.31 | 20000.86 |    0.55 |   147.34 |
|  500 |       100 | `response.json()` |  5839.78 |      5000.60 |  5855.13 |  854.52 |  2669.88 |
|  500 |       100 | `json-over-time`  |     1.06 |      5001.11 |  5001.58 |    0.49 |   148.89 |
| 1000 | unlimited | `response.json()` |  Skipped |              |          |         |          |
| 1000 | unlimited | `json-over-time`  |     1.03 |      1503.38 |  1503.79 |    0.42 |   152.03 |
| 1000 |        25 | `response.json()` |  Skipped |              |          |         |          |
| 1000 |        25 | `json-over-time`  |     3.49 |     40000.92 | 40001.27 |    0.36 |   149.70 |
| 1000 |       100 | `response.json()` |  Skipped |              |          |         |          |
| 1000 |       100 | `json-over-time`  |     1.10 |     10000.47 | 10001.23 |    0.56 |   150.38 |

The 1 GB file held 434,459 events. Its decoded text contained 998,380,077
UTF-16 code units. Node allowed 536,870,888 in a single string, so the
runner skipped `response.json()` at all three rates.

The [file benchmark](benchmarks/file-stream/README.md) repeats records
from the [GitHub events fixture](fixtures/large-file.json). It delivers
65,536-byte chunks at the target rate or as fast as the reader allows.
The operating system can cache the file. Pacing simulates bandwidth
without network latency or HTTP overhead. MB means 1,000,000 bytes.
MiB means 1,048,576 bytes.

## Parser throughput

Across ten workloads, median throughput was **457.6 MB/s**.
The three passes measured 457.6, 459.9 and 455.5 MB/s. Each pass uses
the geometric mean to give every workload equal weight.

| Workload | Fixture       | Select | Chunk bytes |   MB/s | Total ms | First ms | Peak MiB |
| -------- | ------------- | ------ | ----------: | -----: | -------: | -------: | -------: |
| events   | string-heavy  | item   |       65536 |  793.1 |    41.34 |    0.044 |    115.2 |
| actor    | string-heavy  | actor  |        1024 |  551.2 |    59.48 |    0.036 |    110.0 |
| id       | string-heavy  | id     |       65536 |  621.1 |    52.80 |    0.049 |    110.7 |
| floats   | number-heavy  | item   |         256 |  356.2 |    10.78 |    0.026 |     77.6 |
| nested   | deeply-nested | item   |       65536 |  388.8 |     2.82 |    0.017 |     65.6 |
| unicode  | non-ascii     | item   |        1024 |  564.7 |     4.63 |    0.018 |     74.4 |
| tiny     | utf8-mixed    | item   |           4 |   59.4 |     3.98 |    0.015 |     74.0 |
| text     | split-64k     | text   |         128 | 1010.6 |     8.30 |    0.096 |     82.6 |
| skip     | scan-floats   | id     |       65536 | 1778.2 |     2.21 |    0.120 |     68.5 |
| arrays   | scan-arrays   | item   |        1024 |  181.3 |     5.74 |    0.018 |     69.8 |

`item` selects each complete array element with `['*']`. A field name
uses `['*', field]`. The first three workloads share a 32,789,031-byte
file. The others exercise numbers, nested objects, Unicode, four-byte
chunks, long strings, skipped data and nested arrays. Throughput counts
all input bytes, including skipped fields.

Each workload runs in a fresh process with the input already in memory.
The timer covers creating the parser, feeding chunks, calling the
listener and finishing with `onDone()`. **First** measures time to the
first callback. **Peak** records the highest process RSS through the first
warmup, before loading the reference document.

After three warmups, each pass takes the median of 11 timings per
workload. The table shows the median of the three pass results for each
column. A separate check compares every selected value, path and position
with the expected output from `JSON.parse()`.

## Investigate a change

Use `pnpm run bench --list` to see the workloads and
`pnpm run bench --verify` to check output without timing. Both
`bench` and `bench:files` accept `--runs` with a positive odd number,
`--reverse` and `--json`. Use `pnpm --silent run bench --json` for
machine-readable output.

| Command                                              | Focus                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------- |
| `pnpm run bench:select 65536 9 --properties`         | Whole records, individual fields and repeated key names       |
| `pnpm run bench:select 65536 9 --pick`               | Picking two or three fields per record                        |
| `pnpm run bench:select 4 9 --utf8`                   | ASCII, mixed and multibyte text in small chunks               |
| `pnpm run bench:select 128 9 --split`                | Selected and skipped strings across chunk boundaries          |
| `pnpm run bench:select 1024 9 --scan`                | Large arrays, repeated keys and primitive values              |
| `pnpm run bench:streams 65536 9`                     | Callbacks, single results and batches, with and without paths |
| `pnpm run bench:streams 1024 9 --coalesce --burst 8` | Combining chunks delivered in bursts                          |
| `pnpm run bench:streams 65536 9 --windows 65536`     | Fixed and adaptive input windows                              |

The two numbers set chunk size in bytes and timed runs. `bench:select`
also samples the change in live JavaScript heap just before the final
chunk. This excludes external buffers and can fluctuate around zero.

To profile one workload, pass its name and a duration in milliseconds.
`pnpm run profile events 5000` opens the report in Deoptigate.
`pnpm run profile:cpu events 5000` and
`pnpm run profile:heap events 5000` write profiles under `logs/profiles/`.
