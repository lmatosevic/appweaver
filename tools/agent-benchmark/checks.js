#!/usr/bin/env node
// The checks of the agent benchmark reading the result of a task, run in its project (`node checks.js <check>`) and
// exiting with 1 and the reason when it fails.
const { spawnSync } = require('child_process');

// The maintenance jobs of the framework, besides the one the agent adds
const FRAMEWORK_JOBS = new Set([
  'auditRetention',
  'timeseriesRetention',
  'fileVersionsPrune',
  'oneTimeTokens',
  'softDeletePurge'
]);

const checks = {
  // A maintenance job of the application, or else a task of its own, that weaver run runs once with success
  'maintenance-job': () => {
    const jobs = weaver(['run', 'maintenance'])
      .split('\n')
      // A job is listed as `<name> (every <schedule>|off)[: <description>]`
      .map((line) => /^(\w+) \((?:every .+|off)\)/.exec(line)?.[1])
      .filter((name) => name && !FRAMEWORK_JOBS.has(name));
    if (jobs.length > 0) {
      return weaver(['run', 'maintenance', jobs[0]]);
    }
    const { tasks } = JSON.parse(weaver(['run', '--json']));
    const own = tasks.filter((task) => !task.module);
    if (own.length === 0) {
      throw new Error('weaver run lists neither a maintenance job nor a task of the application');
    }
    return weaver(['run', own[0].name]);
  }
};

function weaver(args) {
  const result = spawnSync('npx', ['weaver', ...args], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    throw new Error(`weaver ${args.join(' ')} exited with ${result.status}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

try {
  const check = checks[process.argv[2]];
  if (!check) {
    throw new Error(`Unknown check ${process.argv[2]}, one of ${Object.keys(checks).join(', ')}`);
  }
  check();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
