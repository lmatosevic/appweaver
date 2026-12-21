<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The cron driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/cron" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/cron.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/cron.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/cron" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/cron.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/cron.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/cron` is the cron scheduler of [Appweaver](https://github.com/lmatosevic/appweaver): recurring jobs run on
a cron expression, with the [`cron`](https://github.com/kelektiv/node-cron) library. It is a module enabled by
installing it, which provides the `cron` `Scheduler` provider. With `auto`, the default of the `scheduler.provider`
config key, it is selected whenever the module is installed; without it the application has no scheduler.

## Installation

```sh
npm install @appweaver/cron
```

or `weaver module add scheduler` in a project created with `@appweaver/create`.

## Usage

The code uses the `Scheduler` contract of `@appweaver/common`:

```ts
import { inject } from '@appweaver/core';
import { Scheduler } from '@appweaver/common';

const scheduler = inject(Scheduler);

const jobId = scheduler.addJob({
  name: 'reports:daily',
  cronTime: '0 9 * * 1-5', // weekdays at 9:00
  timeZone: 'Europe/Zagreb',
  onTick: async () => {
    await sendDailyReport();
  }
});

await scheduler.stopJob(jobId);
scheduler.startJob(jobId);
```

A job starts when it is added, unless `scheduler.autoStartJob` (`SCHEDULER_AUTO_START_JOB`) is `false`, as in the
`test` environment of a scaffolded project. A tick waits for the previous one to finish, its errors are logged, and
the jobs are stopped when the application shuts down. An application of scheduled jobs needs no server: leave
`@appweaver/web` out, and the jobs keep it running.

## Documentation

- [Scheduler reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/scheduler.md) – the jobs, the cron expressions and the config
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
