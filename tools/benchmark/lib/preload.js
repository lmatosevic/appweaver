// Preloaded into the measured process (`node -r`): the delay of its event loop during a run, and its memory after a
// garbage collection, answered over the IPC channel.
const { monitorEventLoopDelay } = require('perf_hooks');
const v8 = require('v8');
const vm = require('vm');

const delay = monitorEventLoopDelay({ resolution: 10 });

process.on('message', (message) => {
  switch (message?.benchmark) {
    case 'start':
      delay.reset();
      delay.enable();
      process.send({ benchmark: 'start' });
      break;
    case 'stop':
      delay.disable();
      // The histogram holds the whole interval of the timer, its resolution included
      process.send({ benchmark: 'stop', eventLoopDelayP99: Math.max(0, delay.percentile(99) / 1e6 - 10) });
      break;
    case 'memory':
      v8.setFlagsFromString('--expose-gc');
      vm.runInNewContext('gc')();
      process.send({ benchmark: 'memory', heapUsed: process.memoryUsage().heapUsed });
      break;
  }
});
// The channel never keeps the process alive
process.channel?.unref();
