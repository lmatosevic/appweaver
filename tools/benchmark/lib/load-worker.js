// The load generator, a process of its own pinned to its cores: runs one scenario of the application as told over the
// IPC channel, and answers with the throughput, the latency in microseconds and its own CPU time.
//
// Without a rate, every connection sends its next request once the previous one is answered (closed loop, autocannon).
// With a rate, the requests start on a fixed schedule whatever the answers (open loop), and the latency is counted from
// the scheduled time, so a stall of the server is never left out (coordinated omission).
const http = require('http');
const path = require('path');
const { createHistogram } = require('perf_hooks');
const autocannon = require('autocannon');
const { loadSample } = require('../../load/lib/samples');
const { createRandom } = require('../../load/lib/seed-helpers');

process.once('message', async (job) => {
  const { scenarios } = loadSample(path.join(__dirname, '..', 'app'));
  const scenario = scenarios.find(({ name }) => name === job.scenario);
  const context = { ...job.context, random: createRandom(Date.now() & 0xffff) };
  const run = job.rate ? runOpenLoop : runClosedLoop;

  await run({ ...job, scenario, context, duration: job.warmup });
  const clockLag = measureClockLag();
  process.send({ type: 'start' });
  const cpu = process.cpuUsage();
  const started = process.hrtime.bigint();
  const result = await run({ ...job, scenario, context });
  const seconds = Number(process.hrtime.bigint() - started) / 1e9;
  const { user, system } = process.cpuUsage(cpu);
  const loadCpu = (user + system) / 1e6 / seconds;
  process.send({ type: 'end', result: { ...result, clockLag, loadCpu } }, () => process.exit(0));
});

/**
 * How far the clock runs behind the CPU time of a busy thread, in percent. A thread never uses more CPU time than
 * passes, so anything over the 2% this is accurate to means a clock running slow, as seen in WSL2.
 */
function measureClockLag() {
  const cpu = process.threadCpuUsage();
  const started = performance.now();
  while (performance.now() - started < 500);
  const elapsed = performance.now() - started;
  const { user, system } = process.threadCpuUsage(cpu);
  return Math.max(0, ((user + system) / 1000 / elapsed - 1) * 100);
}

/** The method, path, headers and body of the next request of a scenario. */
function nextRequest({ scenario, context, headers }) {
  const resolve = (value) => (typeof value === 'function' ? value(context) : value);
  return {
    method: scenario.method ?? 'GET',
    path: resolve(scenario.path),
    headers: {
      ...(scenario.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
      ...scenario.headers
    },
    body: scenario.body === undefined ? undefined : JSON.stringify(resolve(scenario.body))
  };
}

async function runClosedLoop(job) {
  const histogram = createHistogram();
  const started = performance.now();
  const instance = autocannon({
    url: job.baseUrl,
    connections: job.connections,
    duration: job.duration,
    requests: [
      {
        method: job.scenario.method ?? 'GET',
        setupRequest: (request) => {
          const next = nextRequest(job);
          return { ...request, ...next, headers: { ...request.headers, ...next.headers } };
        }
      }
    ]
  });
  instance.on('response', (_client, _status, _bytes, milliseconds) => record(histogram, milliseconds * 1000));
  const result = await instance;
  // Not the duration of autocannon, taken from the system clock, which jumps when it is synchronized
  const seconds = (performance.now() - started) / 1000;
  return {
    requests: result.requests.total,
    requestsPerSecond: result.requests.total / seconds,
    bytesPerSecond: result.throughput.total / seconds,
    failed: result.errors + result.non2xx,
    latency: percentiles(histogram)
  };
}

async function runOpenLoop(job) {
  const histogram = createHistogram();
  const agent = new http.Agent({ keepAlive: true, maxSockets: job.connections });
  const { hostname, port } = new URL(job.baseUrl);
  const total = job.rate * job.duration;
  const interval = 1000 / job.rate;
  const start = performance.now();
  let failed = 0;
  let bytes = 0;

  const send = (scheduled) =>
    new Promise((resolve) => {
      const { body, ...options } = nextRequest(job);
      const fail = () => {
        failed++;
        resolve();
      };
      const headers =
        body === undefined ? options.headers : { ...options.headers, 'content-length': Buffer.byteLength(body) };
      const request = http.request({ ...options, headers, hostname, port, agent }, (response) => {
        response.on('data', (chunk) => (bytes += chunk.length));
        response.on('error', fail);
        response.on('end', () => {
          record(histogram, (performance.now() - scheduled) * 1000);
          if (response.statusCode >= 300) {
            failed++;
          }
          resolve();
        });
      });
      request.on('error', fail);
      request.end(body);
    });

  const pending = [];
  await new Promise((resolve) => {
    // Spins on its own core: a timer would be up to a millisecond late, more than the latency measured
    const tick = () => {
      while (pending.length < total && performance.now() >= start + pending.length * interval) {
        pending.push(send(start + pending.length * interval));
      }
      if (pending.length < total) {
        setImmediate(tick);
      } else {
        resolve();
      }
    };
    tick();
  });
  await Promise.all(pending);
  const seconds = (performance.now() - start) / 1000;
  agent.destroy();
  return {
    requests: total,
    requestsPerSecond: total / seconds,
    bytesPerSecond: bytes / seconds,
    failed,
    latency: percentiles(histogram)
  };
}

function record(histogram, microseconds) {
  histogram.record(Math.max(1, Math.round(microseconds)));
}

/** The latency of a run, in milliseconds. */
function percentiles(histogram) {
  return {
    mean: histogram.mean / 1000,
    p50: histogram.percentile(50) / 1000,
    p90: histogram.percentile(90) / 1000,
    p99: histogram.percentile(99) / 1000,
    p99_9: histogram.percentile(99.9) / 1000,
    max: histogram.max / 1000
  };
}
