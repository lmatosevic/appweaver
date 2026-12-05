#!/usr/bin/env node
// The agent benchmark of PLAN-v3.md (V3-DOC-04): runs every task of tasks.js in a fresh project scaffolded with
// `@appweaver/create` (with the skill files of the agent), through the headless CLI of the agent, and records the turns,
// the tokens, the duration and the failed checks of each one in a JSON report, so a run before a documentation change
// compares with a run after it.
//
//   node tools/agent-benchmark/run.js --skill-dir ../before/skill --label before
//   node tools/agent-benchmark/run.js --skill-dir skill --label after --tasks view,mcp-tool
//
// The agent command receives the prompt on its standard input and prints a JSON result. The default is Claude Code
// (`claude -p --output-format json`, allowed to edit the files and run commands), whose result carries `num_turns`,
// `usage` and `total_cost_usd`; another agent is given with `--agent-command`, its JSON read for the same keys.
//
// To benchmark unreleased packages, `--packages-dir` takes the `npm pack` tarballs of the `@appweaver/*` packages and
// `--create-command` the local scaffolding CLI; the projects then install the tarballs. A task adding a module with
// `weaver module add` still installs the published release of the module, so run only the others.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Command } = require('commander');
const tasks = require('./tasks');

const program = new Command('agent-benchmark')
  .description('Runs the tasks of the agent benchmark in scaffolded projects and writes a JSON report.')
  .option('--tasks <names>', 'The tasks to run, comma separated (default: every one).')
  .option('--create-version <version>', 'The version of @appweaver/create scaffolding the projects.', 'latest')
  .option('--create-command <command>', 'The command scaffolding a project (default: npx of --create-version).')
  .option('--packages-dir <dir>', 'The tarballs of the @appweaver/* packages the projects install instead.')
  .option('--skill-dir <dir>', 'A skill directory replacing the one of the project, i.e. the skill/ of a git ref.')
  .option('--agent <agent>', 'The agent the skill files are written for.', 'claude')
  .option(
    '--agent-command <command>',
    'The headless command of the agent.',
    'claude -p --output-format json --permission-mode acceptEdits --allowedTools "Bash Read Edit Write Glob Grep"'
  )
  .option('--label <label>', 'The label of the run in the report, i.e. before or after.', 'run')
  .option('--output-dir <dir>', 'The directory of the JSON reports.', path.join('reports', 'agent-benchmark'))
  .action(main);

program.parseAsync().catch((error) => {
  console.error(error.message);
  process.exit(1);
});

function main(options) {
  const selected = options.tasks ? options.tasks.split(',') : tasks.map((task) => task.name);
  const results = [];
  for (const name of selected) {
    const task = tasks.find((candidate) => candidate.name === name);
    if (!task) {
      throw new Error(`Unknown task ${name}, one of ${tasks.map((candidate) => candidate.name).join(', ')}`);
    }
    results.push(runTask(task, options));
    console.log(JSON.stringify(results[results.length - 1]));
  }
  const outputDir = path.resolve(options.outputDir);
  fs.mkdirSync(outputDir, { recursive: true });
  const file = path.join(outputDir, `${options.label}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify({ label: options.label, createVersion: options.createVersion, results }, null, 2));
  console.log(`Report written to ${file}`);
}

function runTask(task, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `agent-benchmark-${task.name}-`));
  const project = path.join(dir, 'app');
  const create = options.createCommand ?? `npx -y @appweaver/create@${options.createVersion}`;
  run(`${create} app --agent ${options.agent}${options.packagesDir ? ' --no-install' : ''}`, dir);
  if (options.packagesDir) {
    installTarballs(project, path.resolve(options.packagesDir));
  }
  if (options.skillDir) {
    // The skill under test, in the skills directory of every agent directory the project has
    for (const agentDir of ['.claude', '.junie', '.kiro', '.pi', '.github', '.opencode', '.agents']) {
      const target = path.join(project, agentDir, 'skills', 'appweaver');
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        fs.cpSync(path.resolve(options.skillDir), target, { recursive: true });
      }
    }
  }
  if (task.setup) {
    // The task the benchmark starts from, made by the agent too, its cost left out of the result
    agent(tasks.find((candidate) => candidate.name === task.setup).prompt, project, options);
  }

  const started = Date.now();
  const result = agent(task.prompt, project, options);
  const failedChecks = task.check.filter((command) => run(command, project, false) !== 0);
  return {
    task: task.name,
    durationMs: Date.now() - started,
    turns: result.num_turns ?? null,
    // Every input token the model read, the cached ones included
    inputTokens: result.usage
      ? (result.usage.input_tokens ?? 0) +
        (result.usage.cache_creation_input_tokens ?? 0) +
        (result.usage.cache_read_input_tokens ?? 0)
      : null,
    outputTokens: result.usage?.output_tokens ?? null,
    costUsd: result.total_cost_usd ?? null,
    agentError: result.is_error ?? null,
    failedChecks
  };
}

function agent(prompt, cwd, options) {
  // The agent reads the instructions of the project alone, never those of a directory added to the parent session
  const env = { ...process.env };
  delete env.CLAUDE_ADDITIONAL_DIRECTORIES;
  delete env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD;
  const result = spawnSync(options.agentCommand, {
    cwd,
    env,
    shell: true,
    input: prompt,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { is_error: true };
  }
}

/** Points the `@appweaver/*` packages of a scaffolded project at the tarballs of a directory, then installs it. */
function installTarballs(project, packagesDir) {
  const file = path.join(project, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.overrides = {};
  for (const tarball of fs.readdirSync(packagesDir).filter((name) => name.endsWith('.tgz'))) {
    const name = `@appweaver/${tarball.replace(/^appweaver-/, '').replace(/-\d+\.\d+\.\d+(-[\w.]+)?\.tgz$/, '')}`;
    manifest.overrides[name] = `file:${path.join(packagesDir, tarball)}`;
  }
  for (const key of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(manifest[key] ?? {}).filter((name) => manifest.overrides[name])) {
      manifest[key][name] = manifest.overrides[name];
    }
  }
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  run('npm install --no-audit --no-fund', project);
}

function run(command, cwd, throwOnError = true) {
  const result = spawnSync(command, { cwd, shell: true, stdio: 'ignore' });
  if (throwOnError && result.status !== 0) {
    throw new Error(`${command} failed in ${cwd}`);
  }
  return result.status;
}
