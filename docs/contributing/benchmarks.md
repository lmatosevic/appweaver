# Benchmarks

The benchmarks of the framework (`tools/benchmark`), the numbers published on the documentation page. They differ from
the [load tests](./load-tests.md), which compare a change with the state before it on the samples: here one
application, the product catalog of `tools/benchmark/app`, runs on every database, beside baselines written by hand.
They are run by hand, never by the CI.

It needs Linux (`taskset`, `/proc`), Node.js 24.7 or newer, Docker, and Bun for the `runtimes` suite. On Windows it runs
in WSL2, with the Docker Engine installed in the distribution: the containers of Docker Desktop run in another one, out
of reach of the host network and of the CPU counters the benchmarks read.

```bash
npm run build                                               # the application runs on the built packages
node tools/benchmark/run.js --setup                         # create and seed the databases, then every suite
node tools/benchmark/run.js --suites cache,features         # some suites again, the others kept in the result
node tools/benchmark/run.js --setup --teardown --app-cores 0 --database-cores 1-4 --load-cores 5  # on 8 cores
```

A full run takes about two hours, so leave the machine idle meanwhile, and on a laptop or a desktop set the `performance`
CPU governor. `--suites` runs a part of it, each suite being written once it ends.

The cores are logical CPUs. With SMT (a Ryzen, most Intel CPUs) two of them share a physical core, so list them with
`lscpu -e=CPU,CORE` and give the server, the databases and the load generator different values of `CORE`.

The result is `tools/benchmark/benchmark.json`, committed, which holds the machine, the method and the measures of every
suite. Each suite carries the date, the framework version and the last commit of `packages` it ran on. Run every suite
on one machine: the file holds one `environment`, the one of the last run.

## The suites

`tools/benchmark/suites.js`, on PostgreSQL with 100k products unless said otherwise:

| Suite       | What it compares                                                                                   |
|-------------|----------------------------------------------------------------------------------------------------|
| `overhead`  | A bare Fastify with static JSON, Fastify with Prisma by hand (`baseline/`), and Appweaver           |
| `reads`     | Every kind of read, and 1, 16 and 64 connections                                                   |
| `writes`    | Create, update and bulk create, authenticated                                                      |
| `latency`   | The latency at a fixed rate, below saturation                                                      |
| `scaling`   | 10k, 100k and 1m products                                                                          |
| `cache`     | The response cache off, in memory and in Redis, compressed or not, and the cost of a miss          |
| `databases` | PostgreSQL, MySQL, SQL Server and SQLite                                                           |
| `features`  | Authentication, rate limit, compression, audit log and telemetry, one turned on at a time          |
| `runtimes`  | Node.js and Bun                                                                                    |
| `startup`   | The time to readiness, and the memory and CPU of an idle server, of ten starts                     |
| `soak`      | The memory after a garbage collection over `--soak` seconds of load                                |

Every feature a suite measures is off in the others (`baseEnv` of `run.js`): the response cache of the routes, the rate
limit, the audit log and the telemetry. A read so always reaches the database. The rest keeps the defaults of the
framework, the cache of the authenticated users included. Basic authentication still checks the password of every
request with Argon2id, slow on purpose, so its result is the cost of that hash and not of the framework.

## The method

- The server, the databases and the load generator are pinned to cores of their own, so none takes the CPU of another.
  The server has one core by default, like one instance of a deployment. The containers a run does not use are paused.
- A suite runs in rounds (`--rounds`), each starting every server again, so the noise of the machine reaches all of its
  configurations alike. The median of the rounds is reported, with the range of the throughput.
- A started server is loaded for `--start-warmup` seconds first: on one core the JIT takes 15 to 20 seconds to settle,
  and the throughput doubles meanwhile. Each scenario then warms up (`--warmup`) before it is measured (`--duration`).
- The load is a closed loop with autocannon, each connection waiting for its answer. The `latency` suite sends its
  requests on a fixed schedule instead, and counts the latency from the scheduled time, so a stall is never left out.
- Everything is timed with the monotonic clock, since the system clock jumps when it is synchronized. In WSL2 the
  monotonic clock may run slow too, by 6% in one run, which nothing can correct: each run compares it with the CPU time
  of a busy thread, and warns when they differ.
- The writes wait for the disk to flush every commit, so their result is the one of the disk as much as of the
  framework. A virtual disk may be slow to flush (WSL2), or skip it (a filesystem mounted with `nobarrier`).
- `fastify-prisma` runs the same SQL statements as the application, with the schemas of the requests and responses, but
  none of the authentication, policies, events or security headers the framework adds.

## Reading the result

| Key                      | Content                                                                                           |
|--------------------------|---------------------------------------------------------------------------------------------------|
| `requestsPerSecondRange` | The slowest and the fastest round: two results whose ranges overlap are not different             |
| `latencyMs`              | `mean`, `p50`, `p90`, `p99`, `p99_9` and `max`, in milliseconds                                   |
| `failed`                 | The requests failed or not answered with a 2xx over all rounds, 0 in a valid run                  |
| `cpuCores`               | The CPU of each part, in cores. A `loadGenerator` near 1 means that it was the limit, not the server |
| `requestsPerCpuSecond`   | The requests a second of CPU of the server answers, comparable when the server was not saturated  |
| `eventLoopDelayP99Ms`    | The delay of the event loop, missing on Bun                                                       |
| `cpuStealPercent`        | The CPU the host gave to other virtual machines, the noise of a shared machine                    |
| `clockLagPercent`        | How slow the clock ran in the worst round. Over 2 the result is unreliable, so run its suite again |
