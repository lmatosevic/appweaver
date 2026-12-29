const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { hasLoadDefinition } = require('./load/lib/samples');

// Runs an operation in every sample project it applies to, or only in the
// samples named after its parameters, one after another stopping at the first
// failure, or with --parallel all at once, reporting every failure at the end.
//
//   node tools/manage-samples.js regenerate-db
//   node tools/manage-samples.js regenerate-db cms-api hr-api
//   node tools/manage-samples.js run generate
//   node tools/manage-samples.js run seed webshop-api
//   node tools/manage-samples.js run e2e --parallel
//   node tools/manage-samples.js exec "docker compose up -d" cms-api hr-api
//   node tools/manage-samples.js exec -p -- docker compose down -v
//   node tools/manage-samples.js load cms-api -- --setup --size 100k
//   node tools/manage-samples.js probe -- --idle 60 --soak 60
//   node tools/manage-samples.js load-summary
//
// The words after `--` are the last parameter, so they may hold options of
// their own, and the arguments before it are the samples. The operations with
// `options` take them as options of their command instead, optional.

const samplesDir = 'samples';

// Removes a file or directory of a sample, run in its directory
const clean = `node "${path.join(__dirname, 'clean.js')}"`;

const operations = {
  'regenerate-db': {
    params: [],
    description:
      'Recreates the database with a single init migration from the current schema.',
    command: () =>
      [
        `${clean} database/migrations`,
        'weaver migration reset -y',
        // The schema declares the generated columns the dropped database had, which the init migration cannot
        // create: written again without the schema and with an empty database, it leaves them to the SQL migrations
        `${clean} database/schema.prisma`,
        'weaver generate',
        'weaver migration new init',
        // The SQL migrations need the tables of the init migration and the Prisma client of the build
        'weaver build',
        'weaver migrate',
        // Declares the generated columns again, then records them in a Prisma migration of their own
        'weaver generate',
        'weaver migration new generated_columns'
      ].join(' && '),
    appliesTo: (sampleDir) =>
      fs.existsSync(path.join(sampleDir, 'prisma.config.ts'))
  },
  run: {
    params: ['script'],
    description:
      'Runs a package.json script of every sample having it, with Bun in a Bun sample.',
    command: (sampleDir, [script]) => `${runner(sampleDir)} run ${script}`,
    appliesTo: (sampleDir, [script]) => Boolean(readScripts(sampleDir)[script])
  },
  exec: {
    params: ['command'],
    description: 'Executes a shell command in every sample.',
    command: (sampleDir, [command]) => command,
    appliesTo: () => true
  },
  // The load tests of tools/load (docs/contributing/load-tests.md), of the samples with a test/load/load.js
  load: {
    params: [],
    options: true,
    description:
      'Seeds and load-tests the sample with its test/load/load.js, writing a report to reports/load.',
    command: (sampleDir, [options]) => loadCommand('run-load.js', options),
    appliesTo: hasLoadDefinition
  },
  probe: {
    params: [],
    options: true,
    description:
      'Measures the idle timer wake-ups and the memory of the sample, and the heap growth of a soak.',
    command: (sampleDir, [options]) => loadCommand('probe.js', options),
    appliesTo: hasLoadDefinition
  },
  'load-summary': {
    params: [],
    options: true,
    description:
      'Prints the latest load and probe reports of the sample as Markdown tables.',
    command: (sampleDir, [options]) => loadCommand('summarize.js', options),
    appliesTo: hasLoadDefinition
  }
};

const flags = ['-p', '--parallel'];
const argv = process.argv.slice(2);
const separator = argv.indexOf('--');
const args = separator === -1 ? argv : argv.slice(0, separator);
const lastParam =
  separator === -1
    ? []
    : [
        argv
          .slice(separator + 1)
          .map(quote)
          .join(' ')
      ];
const unknownFlags = args.filter(
  (arg) => arg.startsWith('-') && !flags.includes(arg)
);
if (unknownFlags.length) {
  console.error(`Unknown options: ${unknownFlags.join(', ')}\n`);
  printUsage();
  process.exit(1);
}
const parallel = args.includes('-p') || args.includes('--parallel');

const [operationName, ...cliArgs] = args.filter((arg) => !flags.includes(arg));
const operation = operations[operationName];
if (!operation) {
  if (operationName) {
    console.error(`Unknown operation: ${operationName}\n`);
  }
  printUsage();
  process.exit(operationName ? 1 : 0);
}

if (lastParam.length && !operation.params.length && !operation.options) {
  console.error(`${operationName} takes no parameter after --\n`);
  printUsage();
  process.exit(1);
}
const positionalParams = operation.options
  ? operation.params.length
  : operation.params.length - lastParam.length;
const params = operation.options
  ? [...cliArgs.slice(0, positionalParams), lastParam[0] ?? '']
  : [...cliArgs.slice(0, positionalParams), ...lastParam];
const sampleNames = cliArgs.slice(positionalParams);
if (
  params.length < operation.params.length ||
  !params.slice(0, operation.params.length).every(Boolean)
) {
  const missing = operation.params.filter((_, i) => !params[i]);
  console.error(`Missing ${missing.map((p) => `<${p}>`).join(' ')}\n`);
  printUsage();
  process.exit(1);
}

const allSamples = fs
  .readdirSync(samplesDir)
  .filter((name) => fs.existsSync(path.join(samplesDir, name, 'package.json')));
const unknownSamples = sampleNames.filter((name) => !allSamples.includes(name));
if (unknownSamples.length) {
  console.error(`Unknown samples: ${unknownSamples.join(', ')}`);
  process.exit(1);
}

const title = [operationName, ...params].filter(Boolean).join(' ');
const samples = (sampleNames.length ? sampleNames : allSamples).filter(
  (name) => {
    const applies = operation.appliesTo(path.join(samplesDir, name), params);
    if (!applies) {
      console.log(`Skipping ${name}, ${title} does not apply to it`);
    }
    return applies;
  }
);

if (parallel) {
  runInParallel().then((failed) => {
    if (failed.length) {
      console.error(`\n${title} failed in ${failed.join(', ')}`);
      process.exit(1);
    }
    printDone();
  });
} else {
  for (const name of samples) {
    const { sampleDir, command } = sampleCommand(name);
    console.log(`\n> ${name}: ${command}`);
    const result = spawnSync(command, {
      cwd: sampleDir,
      env: withBinPath(sampleDir),
      shell: true,
      stdio: 'inherit'
    });
    if (result.status !== 0) {
      console.error(`\n${title} failed in ${name}`);
      process.exit(result.status ?? 1);
    }
  }
  printDone();
}

/** Runs the command in every sample at once, each output line prefixed with the sample, resolving the failed ones. */
async function runInParallel() {
  const width = Math.max(...samples.map((name) => name.length));
  const results = await Promise.all(
    samples.map(
      (name) =>
        new Promise((resolve) => {
          const { sampleDir, command } = sampleCommand(name);
          const prefix = `[${name.padEnd(width)}] `;
          console.log(`${prefix}> ${command}`);
          const child = spawn(command, {
            cwd: sampleDir,
            env: withBinPath(sampleDir),
            shell: true,
            stdio: ['ignore', 'pipe', 'pipe']
          });
          const stdout = prefixLines(prefix, process.stdout);
          const stderr = prefixLines(prefix, process.stderr);
          child.stdout.on('data', stdout);
          child.stderr.on('data', stderr);
          child.on('error', () => resolve(name));
          child.on('close', (code) => {
            stdout.flush();
            stderr.flush();
            resolve(code === 0 ? undefined : name);
          });
        })
    )
  );
  return results.filter(Boolean);
}

/** Writes the chunks of an output with the prefix before every line, keeping an unfinished line until it ends. */
function prefixLines(prefix, stream) {
  let rest = '';
  const write = (chunk) => {
    const lines = (rest + chunk.toString()).split(/\r?\n/);
    rest = lines.pop();
    for (const line of lines) {
      stream.write(`${prefix}${line}\n`);
    }
  };
  write.flush = () => {
    if (rest) {
      stream.write(`${prefix}${rest}\n`);
      rest = '';
    }
  };
  return write;
}

/** The command of a script of the load tests, run in the directory of a sample. */
function loadCommand(script, options) {
  const file = path.join(__dirname, 'load', script);
  return [quote(process.execPath), quote(file), options].filter(Boolean).join(' ');
}

function sampleCommand(name) {
  const sampleDir = path.join(samplesDir, name);
  return { sampleDir, command: operation.command(sampleDir, params) };
}

function printDone() {
  console.log(
    samples.length
      ? `\n${title} done in ${samples.join(', ')}`
      : `\n${title} applies to none of the samples`
  );
}

function printUsage() {
  console.log(
    'Usage: node tools/manage-samples.js <operation> [params...] [samples...] [-p|--parallel] [-- <last-param...>]\n'
  );
  console.log('Operations:');
  for (const [name, { params, options, description }] of Object.entries(
    operations
  )) {
    const usage = [name, ...params.map((p) => `<${p}>`)].join(' ');
    const withOptions = options ? `${usage} [-- <options>]` : usage;
    console.log(`  ${withOptions.padEnd(28)}${description}`);
  }
  console.log('\nOptions:');
  console.log(
    '  -p, --parallel    Runs the operation in the samples at once, reporting every failure at the end.'
  );
  console.log(
    '  -- <words...>     The last parameter, the samples coming before it (exec -- docker compose down -v).'
  );
}

// Quotes a word after `--` the shell would split or expand, the way cmd.exe or sh reads it
function quote(word) {
  const windows = process.platform === 'win32';
  // A backslash is a path separator for cmd.exe, an escape for sh
  if ((windows ? /^[\w@%+=:,./\\-]+$/ : /^[\w@%+=:,./-]+$/).test(word)) {
    return word;
  }
  const escaped = windows
    ? word.replace(/"/g, '\\"')
    : word.replace(/["\\$`]/g, '\\$&');
  return `"${escaped}"`;
}

function readScripts(sampleDir) {
  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(sampleDir, 'package.json'), 'utf8')
  );
  return pkgJson.scripts ?? {};
}

// A Bun sample is configured by its bunfig.toml and runs its scripts with Bun
function runner(sampleDir) {
  return fs.existsSync(path.join(sampleDir, 'bunfig.toml')) ? 'bun' : 'npm';
}

// Puts the binaries of the sample and of the root on the PATH, like `npm run`
function withBinPath(sampleDir) {
  const env = { ...process.env };
  const key =
    Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const binDirs = [sampleDir, '.'].map((dir) =>
    path.resolve(dir, 'node_modules', '.bin')
  );
  env[key] = [...binDirs, env[key]].filter(Boolean).join(path.delimiter);
  return env;
}
