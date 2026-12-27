#!/usr/bin/env node
// The benchmarks of the framework: sets the databases up, runs the suites of suites.js, and writes the medians to
// tools/benchmark/benchmark.json. Linux only (taskset, /proc). See docs/contributing/benchmarks.md.
//
//   node tools/benchmark/run.js --setup
//   node tools/benchmark/run.js --suites cache,features
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { Command } = require('commander');
const { rootDir, loadSample, parseSize } = require('../load/lib/samples');
const { adminEmail, adminPassword, authenticate, createApi } = require('../load/lib/runner');
const { suites, soakScenarios } = require('./suites');
const {
  appDir,
  databases,
  createDatabase,
  removeDatabase,
  useDatabases,
  databaseCpu,
  databaseEnv
} = require('./lib/databases');
const { startServer, ask, processCpu, processRss, machineCpu, sleep } = require('./lib/server');

const port = 5050;
const telemetryPort = 5051;
// In percent, over what the measure of the clock is accurate to
const MAX_CLOCK_LAG = 2;
const resultFile = path.join(__dirname, 'benchmark.json');
const suiteNames = [...Object.keys(suites), 'startup', 'soak'];
const serverDatabases = Object.keys(databases).filter((type) => type !== 'redis');

/** The features a suite turns on by itself, off in every other run. */
const baseEnv = {
  SECURITY_JWT_SECRET: 'benchmark-only-secret-0123456789abcdef',
  SECURITY_BASIC_ENABLED: 'true',
  SYSTEM_ADMIN_INITIAL_EMAIL: adminEmail,
  SYSTEM_ADMIN_INITIAL_PASSWORD: adminPassword,
  MEMORY_REDIS_URL: databases.redis.url(),
  RATE_LIMIT_ENABLED: 'false',
  RATE_LIMIT_MAX: '1000000000',
  AUDIT_ENABLED: 'false',
  TELEMETRY_ENABLED: 'false',
  TELEMETRY_ENDPOINT: `http://127.0.0.1:${telemetryPort}`
};

const program = new Command('benchmark')
  .description('Runs the benchmarks of the framework and writes their medians to tools/benchmark/benchmark.json.')
  .option('--suites <names>', `The suites to run, comma separated: ${suiteNames.join(', ')}.`, suiteNames.join(','))
  .option('--setup', 'Create the databases again and seed them first.')
  .option('--teardown', 'Remove the containers of the databases once done.')
  .option('--rounds <count>', 'The rounds of each suite, the median of which is reported.', '3')
  .option('--duration <seconds>', 'The duration of each measured run, in seconds.', '10')
  .option('--start-warmup <seconds>', 'The load of each started server before its first scenario, in seconds.', '20')
  .option('--warmup <seconds>', 'The warm-up of each scenario before it is measured, in seconds.', '5')
  .option('--soak <seconds>', 'The duration of the soak, in seconds.', '600')
  .option('--app-cores <list>', 'The cores of the server under test.', '0')
  .option('--database-cores <list>', 'The cores of the databases.', '1-2')
  .option('--load-cores <list>', 'The cores of the load generator.', '3')
  .action(main);

program.parseAsync().catch((error) => {
  console.error(error);
  process.exit(1);
});

async function main(options) {
  const selected = options.suites.split(',').map((name) => name.trim());
  const unknown = selected.filter((name) => !suiteNames.includes(name));
  if (unknown.length) {
    throw new Error(`Unknown suites: ${unknown.join(', ')}`);
  }
  if (options.setup) {
    await setup(options);
  }
  // Off the cores of the server and of the load generator
  execFileSync('taskset', ['-cp', options.databaseCores, String(process.pid)]);
  const collector = http.createServer((request, response) => request.resume().on('end', () => response.end('{}')));
  await new Promise((resolve) => collector.listen(telemetryPort, '127.0.0.1', resolve));

  try {
    for (const name of selected) {
      const started = Date.now();
      const suite =
        name === 'startup'
          ? await runStartup(options)
          : name === 'soak'
            ? await runSoak(options)
            : await runSuite(name, options);
      writeSuite(name, suite, options);
      console.log(`${name}: done in ${Math.round((Date.now() - started) / 1000)} s`);
    }
  } finally {
    collector.close();
    useDatabases(Object.keys(databases));
    if (options.teardown) {
      Object.keys(databases).forEach(removeDatabase);
    }
  }
}

/** Creates and seeds every database: 100k products in each, and 10k and 1m more in PostgreSQL for the dataset sizes. */
async function setup(options) {
  fs.rmSync(path.join(appDir, 'dist'), { recursive: true, force: true });
  await Promise.all(Object.keys(databases).map((type) => createDatabase(type, options.databaseCores)));
  for (const type of serverDatabases) {
    console.log(`Generating the schema of ${type}`);
    fs.rmSync(path.join(appDir, 'database', type), { recursive: true, force: true });
    // The audit log adds its tables to the schema only when it is enabled
    const env = { ...databaseEnv(type, databaseName('100k')), AUDIT_ENABLED: 'true' };
    await weaver(['generate'], env);
    await weaver(['migration', 'new', 'init'], env);
  }
  await weaver(['build'], databaseEnv('postgresql', databaseName('100k')));

  const seeds = [...serverDatabases.map((type) => [type, '100k']), ['postgresql', '10k'], ['postgresql', '1m']];
  await Promise.all(
    seeds.map(async ([type, size]) => {
      const env = { ...databaseEnv(type, databaseName(size)), NODE_ENV: 'prod' };
      await weaver(['migrate'], env);
      await weaver(['seed'], env);
      await weaver(['run', path.join(rootDir, 'tools', 'load', 'seed-task.js'), String(parseSize(size))], env);
      await cleanup(type, size);
      console.log(`Seeded ${size} products in ${type}`);
    })
  );
}

const databaseName = (size) => `benchmark_${size}`;

const cleanup = (type, size) =>
  weaver(['run', path.join(__dirname, 'cleanup-task.js')], {
    ...databaseEnv(type, databaseName(size)),
    NODE_ENV: 'prod'
  });

/** Runs a `weaver` command in the application. */
function weaver(args, env) {
  const cli = path.join(rootDir, 'node_modules', '@appweaver', 'cli', 'weaver.js');
  const bin = path.join(rootDir, 'node_modules', '.bin');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: appDir,
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...baseEnv, ...env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) =>
      code === 0 ? resolve(output) : reject(new Error(`weaver ${args.join(' ')} failed:\n${output.slice(-3_000)}`))
    );
  });
}

/** The full configuration of an entry of a suite. */
function withDefaults(config) {
  return { target: 'appweaver', runtime: 'node', variant: 'default', database: 'postgresql', size: '100k', ...config };
}

/** Starts the server of a configuration, with the credentials and the context of its scenarios. */
async function start(config, options) {
  const { target, runtime, database, size, auth, services = [] } = config;
  useDatabases([database, ...services]);
  const server = await startServer({
    target,
    runtime,
    port,
    cores: options.appCores,
    logFile: path.join(os.tmpdir(), 'appweaver-benchmark.log'),
    env: {
      ...baseEnv,
      ...databaseEnv(database, databaseName(size)),
      ...(auth ? { BENCHMARK_PUBLIC_READS: 'false' } : {}),
      ...config.env
    }
  });
  try {
    if (target !== 'appweaver') {
      return { ...server, headers: {}, context: { ids: productIds, size: parseSize(size) } };
    }
    const sample = loadSample(appDir);
    const login = await authenticate({ auth: 'login' }, server.baseUrl);
    const context = { size: parseSize(size), ...(await sample.prepare(createApi(server.baseUrl, login))) };
    const headers = { ...(await credentials(auth, login, server.baseUrl)), ...config.headers };
    return { ...server, headers, login, context };
  } catch (error) {
    await server.stop();
    throw error;
  }
}

/** The records the baselines read, the first ones of the table. */
const productIds = Array.from({ length: 1_000 }, (_, i) => i + 1);

/** The credentials the reads of a variant send: none, or those of its authentication method. */
async function credentials(auth, login, baseUrl) {
  if (auth === 'api-key') {
    const { key } = await createApi(baseUrl, login).post('/api/api-keys', { name: 'benchmark' });
    return { 'x-api-key': key };
  }
  return auth === 'basic' ? authenticate({ auth }, baseUrl) : auth === 'login' ? login : {};
}

/** Runs one scenario, with the CPU, the memory and the event loop of the server during it. */
async function measure(server, config, { scenario, connections, rate }, options) {
  const definition = loadSample(appDir).scenarios.find(({ name }) => name === scenario);
  const { pid } = server.child;
  const readDatabaseCpu = databaseCpu(config.database);
  const worker = spawn(
    'taskset',
    ['-c', options.loadCores, process.execPath, path.join(__dirname, 'lib', 'load-worker.js')],
    { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] }
  );
  let before;
  let sampler;
  let peakRss = 0;
  const usage = () => ({
    time: performance.now(),
    app: processCpu(pid),
    database: readDatabaseCpu(),
    machine: machineCpu()
  });

  const measured = new Promise((resolve, reject) => {
    worker.on('exit', (code) => code && reject(new Error(`The load generator failed on ${scenario}`)));
    worker.on('message', ({ type, result }) => {
      if (type === 'start') {
        before = usage();
        ask(server.child, 'start');
        sampler = setInterval(() => (peakRss = Math.max(peakRss, processRss(pid))), 250);
        return;
      }
      clearInterval(sampler);
      const after = usage();
      const seconds = (after.time - before.time) / 1000;
      const cpu = (key) => (after[key] === undefined ? undefined : (after[key] - before[key]) / seconds);
      resolve({
        ...result,
        cpu: { app: cpu('app'), database: cpu('database'), load: result.loadCpu },
        stealPercent:
          (100 * (after.machine.steal - before.machine.steal)) / (after.machine.total - before.machine.total),
        peakRss
      });
    });
  });
  worker.send({
    baseUrl: server.baseUrl,
    scenario,
    context: server.context,
    headers: { ...server.headers, ...(definition.auth ? server.login : {}) },
    connections: connections ?? 64,
    rate,
    duration: Number(options.duration),
    warmup: Number(options.warmup)
  });
  const result = await measured;
  return { ...result, eventLoopDelayP99: (await ask(server.child, 'stop'))?.eventLoopDelayP99 };
}

/**
 * Runs the configurations of a suite in rounds, each starting every server again, so a change of the machine over time
 * reaches all of them alike instead of the last ones only.
 */
async function runSuite(name, options) {
  const { title, description, configs } = suites[name];
  const runs = new Map();
  for (let round = 1; round <= Number(options.rounds); round++) {
    for (const config of configs.map(withDefaults)) {
      const server = await start(config, options);
      try {
        // The JIT of a server started on one core settles only after thousands of requests
        const warmup = { scenario: config.scenarios[0], connections: 16 };
        await measure(server, config, warmup, { ...options, duration: 1, warmup: options.startWarmup });
        for (const connections of config.connections ?? [undefined]) {
          for (const [index, scenario] of config.scenarios.entries()) {
            const rate = config.rates?.[index];
            const run = { scenario, connections, rate };
            const result = await measure(server, config, run, options);
            const { target, runtime, variant, database, size } = config;
            const key = { target, runtime, variant, database, size, ...run };
            const id = JSON.stringify(key);
            runs.set(id, { key, results: [...(runs.get(id)?.results ?? []), result] });
            console.log(
              `${name} ${round}/${options.rounds} ${target} ${runtime} ${variant} ${database} ${size} ${scenario} ` +
                `${rate ? `${rate}/s` : `c${connections}`}: ${Math.round(result.requestsPerSecond)} req/s, ` +
                `p50 ${result.latency.p50.toFixed(2)} ms, p99 ${result.latency.p99.toFixed(2)} ms, ` +
                `cpu ${result.cpu.app.toFixed(2)}/${result.cpu.database?.toFixed(2) ?? '-'}/${result.cpu.load.toFixed(2)}, ` +
                `failed ${result.failed}`
            );
            if (result.clockLag > MAX_CLOCK_LAG) {
              console.warn(`The clock runs ${result.clockLag.toFixed(1)}% slow, so this result is not reliable`);
            }
          }
        }
      } finally {
        await server.stop();
      }
      if (config.scenarios.some((scenario) => scenario.includes('create'))) {
        await cleanup(config.database, config.size);
      }
    }
  }
  return {
    title,
    description,
    results: [...runs.values()].map(({ key, results }) => ({ ...key, ...summarize(results) }))
  };
}

/** The median of the rounds of every measure, and the spread of the throughput over them. */
function summarize(results) {
  const pick = (read, digits) => round(median(results.map(read)), digits);
  const throughput = results.map((result) => result.requestsPerSecond);
  return {
    requestsPerSecond: pick((r) => r.requestsPerSecond, 1),
    requestsPerSecondRange: [round(Math.min(...throughput), 1), round(Math.max(...throughput), 1)],
    latencyMs: Object.fromEntries(
      Object.keys(results[0].latency).map((name) => [name, pick((r) => r.latency[name], 3)])
    ),
    megabytesPerSecond: pick((r) => r.bytesPerSecond / 1e6, 2),
    failed: results.reduce((sum, r) => sum + r.failed, 0),
    // In cores, 1 being one core fully used
    cpuCores: {
      app: pick((r) => r.cpu.app, 2),
      database: pick((r) => r.cpu.database, 2),
      loadGenerator: pick((r) => r.cpu.load, 2)
    },
    requestsPerCpuSecond: pick((r) => r.requestsPerSecond / r.cpu.app, 1),
    peakRssMb: pick((r) => r.peakRss / 1024 ** 2, 0),
    eventLoopDelayP99Ms: pick((r) => r.eventLoopDelayP99, 2),
    cpuStealPercent: round(Math.max(...results.map((r) => r.stealPercent)), 2),
    clockLagPercent: round(Math.max(...results.map((r) => r.clockLag)), 1)
  };
}

/** The time to readiness and the memory of an idle server, of ten starts. */
async function runStartup(options) {
  const results = [];
  for (const target of ['fastify-prisma', 'appweaver']) {
    const starts = [];
    for (let i = 0; i < 10; i++) {
      const config = withDefaults({ target });
      useDatabases([config.database]);
      const server = await startServer({
        target,
        runtime: 'node',
        port,
        cores: options.appCores,
        logFile: path.join(os.tmpdir(), 'appweaver-benchmark.log'),
        env: { ...baseEnv, ...databaseEnv(config.database, databaseName(config.size)) }
      });
      await sleep(3_000);
      const before = processCpu(server.child.pid);
      await sleep(5_000);
      starts.push({
        readyMs: server.readyMs,
        idleCpu: (processCpu(server.child.pid) - before) / 5,
        rss: processRss(server.child.pid),
        heapUsed: (await ask(server.child, 'memory')).heapUsed
      });
      await server.stop();
    }
    const pick = (read, digits) => round(median(starts.map(read)), digits);
    results.push({
      target,
      readyMs: pick((s) => s.readyMs, 0),
      readyMsRange: [
        Math.round(Math.min(...starts.map((s) => s.readyMs))),
        Math.round(Math.max(...starts.map((s) => s.readyMs)))
      ],
      idleRssMb: pick((s) => s.rss / 1024 ** 2, 0),
      idleHeapMb: pick((s) => s.heapUsed / 1024 ** 2, 1),
      idleCpuPercent: pick((s) => s.idleCpu * 100, 2)
    });
    console.log(`startup ${JSON.stringify(results.at(-1))}`);
  }
  return {
    title: 'Startup and idle',
    description:
      'From the start of the process to the first answer of its readiness route, then idle, the median of ten starts on one core.',
    results
  };
}

/** The memory of a server over a long load, after a garbage collection every tenth of it. */
async function runSoak(options) {
  const config = withDefaults({});
  const server = await start(config, options);
  const samples = [];
  let requests = 0;
  let failed = 0;
  const sample = async (seconds) => {
    const { heapUsed } = await ask(server.child, 'memory');
    samples.push({
      seconds,
      heapUsedMb: round(heapUsed / 1024 ** 2, 1),
      rssMb: round(processRss(server.child.pid) / 1024 ** 2, 0),
      requests
    });
    console.log(`soak ${JSON.stringify(samples.at(-1))}`);
  };
  try {
    await sample(0);
    const started = performance.now();
    const step = Number(options.soak) / 10;
    const duration = step / soakScenarios.length;
    for (let i = 1; i <= 10; i++) {
      for (const scenario of soakScenarios) {
        const result = await measure(
          server,
          config,
          { scenario, connections: 16 },
          { ...options, duration, warmup: 1 }
        );
        requests += result.requests;
        failed += result.failed;
      }
      await sample(Math.round((performance.now() - started) / 1000));
    }
  } finally {
    await server.stop();
    await cleanup(config.database, config.size);
  }
  return {
    title: 'Soak',
    description: `The memory of the application under a constant load of ${soakScenarios.join(', ')} in turn, 16 connections, after a garbage collection.`,
    results: [{ requests, failed, samples }]
  };
}

/** Writes a suite into the result file, keeping the other ones of it. */
function writeSuite(name, suite, options) {
  const report = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : { suites: {} };
  const measured = {
    date: new Date().toISOString(),
    framework: JSON.parse(fs.readFileSync(path.join(rootDir, 'node_modules/@appweaver/core/package.json'), 'utf8'))
      .version,
    commit: execFileSync('git', ['log', '-1', '--format=%h', '--', 'packages'], {
      cwd: rootDir,
      encoding: 'utf8'
    }).trim()
  };
  const content = {
    environment: environment(options),
    method: {
      rounds: Number(options.rounds),
      durationSeconds: Number(options.duration),
      startWarmupSeconds: Number(options.startWarmup),
      warmupSeconds: Number(options.warmup),
      reported:
        'The median of the rounds, every server started again in each. The load generator, the databases and the server share one machine, on cores of their own.',
      units:
        'latencyMs in milliseconds, cpuCores in cores (1 is one core fully used), requestsPerCpuSecond in requests per second of CPU of the server, clockLagPercent how slow the clock ran at worst, over 2 making the result unreliable.'
    },
    suites: Object.fromEntries(
      suiteNames
        .map((key) => [key, key === name ? { ...suite, measured } : report.suites[key]])
        .filter(([, value]) => value)
    )
  };
  fs.writeFileSync(resultFile, `${JSON.stringify(content, null, 2)}\n`);
}

function environment(options) {
  const [cpu] = os.cpus();
  return {
    cpu: cpu.model,
    cpus: os.cpus().length,
    memoryGb: Math.round(os.totalmem() / 1024 ** 3),
    virtualMachine: /^flags.*\bhypervisor\b/m.test(fs.readFileSync('/proc/cpuinfo', 'utf8')),
    os: `${os.type()} ${os.release()}`,
    node: process.version,
    bun: version('bun', ['--version']),
    cores: { app: options.appCores, database: options.databaseCores, loadGenerator: options.loadCores },
    images: Object.fromEntries(
      Object.entries(databases)
        .filter(([, { image }]) => image)
        .map(([type, { image }]) => [type, image])
    )
  };
}

function version(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8' }).trim();
  } catch {
    return undefined;
  }
}

function median(values) {
  const sorted = values.filter((value) => value !== undefined).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Rounds a measure, `undefined` for one the server does not have. */
function round(value, digits) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : undefined;
}
