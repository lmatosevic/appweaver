const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { checkPortFree, stopApp, sleep } = require('../../load/lib/app-process');
const { appDir } = require('./databases');

const benchmarkDir = path.join(__dirname, '..');
const preload = path.join(__dirname, 'preload.js');
const ticksPerSecond = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }));

/** The arguments of the process of each target, the application on Node or Bun, or a baseline. */
function targetCommand(target, runtime) {
  if (target !== 'appweaver') {
    return [process.execPath, ['-r', preload, path.join(benchmarkDir, 'baseline', `${target}.js`)]];
  }
  return runtime === 'bun' ? ['bun', ['src/main.ts']] : [process.execPath, ['-r', preload, 'dist/src/main.js']];
}

/**
 * Starts a target pinned to its cores and waits until it is ready, its output going to a file like that of a service,
 * so reading it takes no time of the run.
 */
async function startServer({ target, runtime, env, port, cores, logFile }) {
  await checkPortFree({ port, name: target });
  const [command, args] = targetCommand(target, runtime);
  const log = fs.openSync(logFile, 'w');
  const started = performance.now();
  const child = spawn('taskset', ['-c', cores, command, ...args], {
    cwd: appDir,
    env: { ...process.env, ...env, NODE_ENV: 'prod', SERVER_PORT: String(port) },
    // Bun has no IPC channel with a Node parent
    stdio: ['ignore', log, log, ...(runtime === 'bun' ? [] : ['ipc'])]
  });
  fs.closeSync(log);

  const baseUrl = `http://127.0.0.1:${port}`;
  while (performance.now() - started < 60_000) {
    if (child.exitCode !== null) {
      break;
    }
    try {
      if ((await fetch(`${baseUrl}/health/ready`)).ok) {
        const readyMs = performance.now() - started;
        return { child, baseUrl, readyMs, stop: () => stopApp(child) };
      }
    } catch {
      // Not listening yet
    }
    await sleep(5);
  }
  await stopApp(child);
  throw new Error(`${target} was not ready:\n${fs.readFileSync(logFile, 'utf8').slice(-3_000)}`);
}

/** Asks the preload of a server, `undefined` when it has none. */
function ask(child, benchmark) {
  if (!child.connected) {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve) => {
    const onMessage = (message) => {
      if (message?.benchmark === benchmark) {
        child.off('message', onMessage);
        resolve(message);
      }
    };
    child.on('message', onMessage);
    child.send({ benchmark });
  });
}

/** The CPU time of a process since its start, in seconds. */
function processCpu(pid) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return (Number(fields[11]) + Number(fields[12])) / ticksPerSecond;
}

/** The resident memory of a process, in bytes. */
function processRss(pid) {
  return Number(/^VmRSS:\s+(\d+) kB$/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) * 1024;
}

/**
 * The CPU time of the machine, in ticks: its total, and the part the hypervisor gave to another machine, the noise of
 * a shared host.
 */
function machineCpu() {
  const ticks = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
  return { total: ticks.reduce((sum, value) => sum + value, 0), steal: ticks[7] };
}

module.exports = { startServer, ask, processCpu, processRss, machineCpu, sleep };
