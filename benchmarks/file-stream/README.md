# Time to the first event and the whole file

Run `pnpm run bench:files` from the repository root. It compares two ways
to read the same JSON array from disk.

- `response.json()` reads and parses the entire response before returning
  the array. This is the whole-document baseline for a fetch consumer.
- `valueBatchesFromStream(response.body, [EACH])` delivers complete events
  as the bytes arrive. The table calls this method `json-over-time`.

Both methods start reading immediately. The same consumer checks every
event ID in order and verifies the final count. It keeps no output array.
The benchmark uses a local `Response` and needs no HTTP server.

## Running a comparison

The default command reads 10 MB and 100 MB files in 65,536-byte chunks.
It tries each file at full speed and at 25 MB/s. Each case runs three times.

Use `pnpm run bench:suite` to repeat the [published measurements](../../BENCHMARKS.md#file-streaming)
for files up to 1 GB. This also measures parser throughput in memory.

```sh
pnpm run bench:files
pnpm run bench:files --sizes 100,500,1000 --rates unlimited,10,100
pnpm run bench:files --sizes 100 --rates 25 --chunk-size 16384 --runs 5 --reverse
pnpm --silent run bench:files --json > file-stream.json
```

Use positive integers and an odd number of runs. Sizes and rates use
decimal MB. At 10 MB/s, a 100 MB file takes at least ten seconds per
run. The JSON report includes every sample and the medians.

## Reading the results

The clock starts just before opening the file. Each column shows the
median of that measurement across runs.

| Column       | Measurement                                                                   |
| ------------ | ----------------------------------------------------------------------------- |
| First ms     | Time until the consumer receives its first complete event                     |
| Last byte ms | Time until the source hands the final chunk to the reader                     |
| Total ms     | Time until the consumer has checked every event and reached the end           |
| Tail ms      | Time from the final chunk to completion, calculated within each run           |
| Peak MiB     | Peak resident memory of the Node process, including startup and input buffers |

Compare **First ms** to see how soon an application can start work.
Compare **Total ms** to see when it can finish. A shorter tail alone
doesn't guarantee an earlier finish. A busy consumer can slow the source
down, especially on unrestricted reads.

## How it works

The parent process writes one temporary file at a time. It repeats
compact records from [the GitHub events fixture](../../fixtures/large-file.json)
and pads the last few bytes with JSON whitespace. It removes the files
after the run. The operating system may cache the file.

Each measurement uses a fresh Node process. It warms up both consumers
with a tiny response before opening the test file. The runner alternates
which method goes first. Add `--reverse` to start in the opposite order.

The paced reader schedules each chunk from the start time and cumulative
byte count. Time spent reading and parsing counts towards the next
deadline. A slow reader can fall behind. The rate models bandwidth only.
It excludes network latency and HTTP overhead.

Large whole-document runs can use several GB of memory. The runner
skips `response.json()` when the file's decoded length exceeds Node's
`MAX_STRING_LENGTH`. It reports the reason and still measures streaming.
The limit counts UTF-16 code units, so the file size alone cannot tell
you whether it fits.
