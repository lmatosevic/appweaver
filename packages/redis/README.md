<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The ioredis driver of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/redis" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/redis.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/redis.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/redis" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/redis.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/redis.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/redis` connects an [Appweaver](https://github.com/lmatosevic/appweaver) application to Redis with
[ioredis](https://github.com/redis/ioredis), so its state is shared by every instance instead of kept in one process.
It is a module enabled by installing it, which provides two providers, each selected by `auto` whenever the module is
installed:

- the `redis` **`Memory`** (`memory.provider`): the key-value store and the locks of the application, which the cache,
  the rate limit (`rateLimit.store` `auto`), the refresh token sessions (`security.sessionStore.provider` `auto`) and
  the BullMQ queue use
- the `redis` **`PubSub`** (`pubsub.provider`): the messages between the instances, i.e. the realtime events of
  `@appweaver/realtime` and the results of the queued jobs

Without it both are kept in the process, which suits a single instance.

## Installation

```sh
npm install @appweaver/redis
```

or `weaver module add redis` in a project created with `@appweaver/create`, which also adds the Redis service to the
`docker-compose.yml` of the `docker` module and keeps the `test` environment in the process.

## Configuration

```json
{
  "config": {
    "memory": {
      "redis": { "url": "redis://localhost:6379/0", "commandTimeout": 200 }
    }
  },
  "environments": {
    "test": {
      "memory": { "provider": "memory" },
      "pubsub": { "provider": "memory" }
    }
  }
}
```

The connection URL is `memory.redis.url` (`MEMORY_REDIS_URL`). A command times out after
`memory.redis.commandTimeout`, and a circuit breaker skips Redis after `memory.redis.circuitBreakerThreshold` failed
commands in a row, for `memory.redis.circuitBreakerCooldown`. Meanwhile the cache falls back to the database, the rate
limit is skipped, and the secure routes respond with `503`.

## Usage

Nothing changes in the code: the cache of the resource routes, the rate limit and the queue use Redis once the module
is installed. The application reaches it through the contracts of `@appweaver/common`:

```ts
import { inject } from '@appweaver/core';
import { Cache, Memory, PubSub } from '@appweaver/common';

const cache = inject(Cache);
await cache.set('report:2026-10', report, 60_000); // the TTL in milliseconds
const cached = await cache.get<Report>('report:2026-10');

// One instance at a time
const lock = await inject(Memory).lock('reports:monthly', { expireMs: 30_000 });
try {
  await buildMonthlyReport();
} finally {
  await lock.release();
}

// A message to every instance
const pubsub = inject(PubSub);
await pubsub.subscribe<{ id: number }>('orders.paid', ({ id }) => refresh(id));
await pubsub.publish('orders.paid', { id: 7 });
```

## Documentation

- [Cache reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/cache.md) – the cache, `CacheService` and the cache of the resource routes
- [Configuration reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/configuration.md) – the `memory`, `pubsub`, `cache` and `rateLimit` sections
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
