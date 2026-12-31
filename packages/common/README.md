<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The shared configuration, logger, types and utilities of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/common" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/common.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/common.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/common" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/common.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/common.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/common` holds what every other [Appweaver](https://github.com/lmatosevic/appweaver) package builds on.
An application imports the config, the logger, the errors and the contracts of the drivers from it:

- **Configuration**: `defineConfig`, declaring the config sections every package and application reads by their
  short key names (`appConfig.ENV`), each validated by its TypeBox schema, from `appweaver.json` (or `appweaver.yml`) with its
  `environments` sections, the optional `appweaver.<env>.json` overlay, `.env` files, and environment variables, and
  the `config` accessors (`config.str()`, `config.int()`, ...) reading any flattened key as it is.
- **Logger**: the `logger` instance and the named loggers of `createLogger`, on [Pino](https://getpino.io).
- **Types**: the resource model, query filter, sort, aggregate, policy, and route types, and the `ResourceRegistry`
  that `weaver generate` fills so the factories infer the model types from a model name.
- **Infrastructure contracts**: the abstract `Database`, `Cache`, `Memory`, `PubSub`, `Queue`, `Scheduler`,
  `Storage`, `Mailer`, `SmsSender`, `Events`, `TemplateEngine`, `ImageProcessor`, `AudioProcessor`, `VideoProcessor`,
  `SecurityStore`, `SessionStore` and `TimeSeries` classes the drivers implement, and the application injects.
- **Errors**: `AppweaverError` and its subclasses (`ResourceError`, `MailerError`, `SmsError`, ...), each carrying an
  `ErrorCode` and its typed details, which `@appweaver/web` responds with as RFC 9457 problem details.
- **Modules**: `defineModule`, the manifest of a module declaring its contracts, providers, services, setup,
  resources and startup code, the same format for the framework's own modules, npm packages, and the `src/modules/`
  of an app.
- **Lifecycle**: the `OnInit`, `OnReady`, `OnShutdown`, `OnDestroy`, and `OnTerminate` hooks of the application
  services, `OnTerminate` running last, once every service and driver is destroyed (i.e. to flush the telemetry).
- **Telemetry**: `withSpan` and the helpers recording the spans and the metrics through the OpenTelemetry API.
- **Utilities**: string, object, date, and version helpers such as `randomString` and `compareVersions`.

## Installation

It is a peer dependency of every other package, installed with `@appweaver/core`, and is rarely added on its own:

```sh
npm install @appweaver/common
```

## Usage

```ts
import { appConfig, createLogger, logger, randomString } from '@appweaver/common';

logger.info({ env: appConfig.ENV }, 'Starting the application');

const log = createLogger('billing'); // at the level of log.levels.billing
log.debug({ token: randomString(32) }, 'Created a token');
```

A config section of the application, read from `appweaver.json` (`config.billing.apiKey`) or the environment
(`BILLING_API_KEY`), and validated when the application starts:

```ts
import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

export const billingConfig = defineConfig('billing', {
  API_KEY: Type.String(),
  TIMEOUT: Type.Integer({ default: 10_000 })
});

billingConfig.TIMEOUT; // number
```

A driver is injected by its contract, whichever package provides it:

```ts
import { inject } from '@appweaver/core';
import { Mailer, Storage } from '@appweaver/common';

const storage = inject(Storage);
const mailer = inject(Mailer, false); // undefined without a mailer
```

## Documentation

- [Configuration reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/configuration.md) – the config files, the sections and every key
- [Logging reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/logging.md) – the loggers and their levels
- [Errors reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/errors.md) – the error classes, the codes and their details
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
