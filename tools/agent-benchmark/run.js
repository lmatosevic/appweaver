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
// (`claude -p --output-format json`), whose result carries `num_turns` and `usage`; another agent is given with
// `--agent-command`, its JSON read for the same keys when present.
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
  .option('--skill-dir <dir>', 'A skill directory replacing the one of the project, i.e. the skill/ of a git ref.')
  .option('--agent <agent>', 'The agent the skill files are written for.', 'claude')
  .option('--agent-command <command>', 'The headless command of the agent.', 'claude -p --output-format json')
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
  run(`npx -y @appweaver/create@${options.createVersion} app --agent ${options.agent}`, dir);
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
    inputTokens: result.usage?.input_tokens ?? null,
    outputTokens: result.usage?.output_tokens ?? null,
    agentError: result.is_error ?? null,
    failedChecks
  };
}

function agent(prompt, cwd, options) {
  const result = spawnSync(options.agentCommand, { cwd, shell: true, input: prompt, encoding: 'utf8' });
  try {
    return JSON.parse(result.stdout);
  } catch {
    return { is_error: true };
  }
}

function run(command, cwd, throwOnError = true) {
  const result = spawnSync(command, { cwd, shell: true, stdio: 'ignore' });
  if (throwOnError && result.status !== 0) {
    throw new Error(`${command} failed in ${cwd}`);
  }
  return result.status;
}
