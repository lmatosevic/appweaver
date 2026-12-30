# Dependency Injection

The application context provides a lightweight dependency injection (DI) system through `define` and `inject`. Values,
class constructors, and singleton instances are stored in the context and resolved by name or class reference.

#### `define(value, nameOrClass?, mode?)`

Registers a value or class constructor in the application context.

| Parameter     | Type                                                        | Description                                                                                           |
| ------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `value`       | any                                                         | The value, instance, or class constructor to register                                                 |
| `nameOrClass` | `string \| symbol \| Class \| Function`                     | Token used to look up this definition. Defaults to the value's class name or `RESOURCE_NAME` property |
| `mode`        | `'ignore' \| 'override' \| 'append' \| 'fail' \| 'default'` | How to handle duplicates. Defaults to `'ignore'`                                                      |

The `mode` decides what happens when a definition with the same name exists:

- `'ignore'` (default) – keeps the existing definition and logs a warning.
- `'append'` – adds another definition under the same name, all of them resolved by `injectAll`. A resource (model,
  service, routes, or policy) has one definition per name, so it replaces the existing one.
- `'override'` – replaces the existing definition.
- `'fail'` – throws an error.
- `'default'` – keeps an existing definition silently (a default replaces an earlier default), otherwise adds a
  default that a later definition under the same name replaces in the `ignore`, `override` and `fail` modes, while
  `append` adds beside it. The providers and services of the modules are defined so, so a plain
  `define(new MyEmailService(), EmailService)` in an application file replaces the one of a module.

**Register a plain value with a string token:**

```ts
import { define } from '@appweaver/core';

define('https://api.example.com', 'ApiBaseUrl');
define(0, 'RetryCount'); // a string, number, boolean or bigint, the falsy ones included
```

A primitive needs its name, and `inject<string>('ApiBaseUrl')` types what it returns. A falsy value (`0`, `''`,
`false`) is a definition like any other: it takes its name for the modes above, and `inject` returns it.

**Register a class instance under an abstract class token:**

```ts
import { define } from '@appweaver/core';
import { SecurityStore } from '@appweaver/common';
import { MySecurityStore } from './my-security-store';

// MySecurityStore will be looked up by SecurityStore.name
define(new MySecurityStore(), SecurityStore);
```

**Register a class constructor (lazy instantiation on the first injection):**

```ts
import { define } from '@appweaver/core';
import { Cache } from '@appweaver/common';
import { MyCacheService } from './my-cache-service';

// MyCacheService is instantiated the first time inject(Cache) is called
define(MyCacheService, Cache);
```

**Register with a symbol token:**

```ts
import { define } from '@appweaver/core';

const RATE_LIMITER = Symbol('RateLimiter');
define(new TokenBucketLimiter(), RATE_LIMITER);
```

**Override an existing definition:**

```ts
import { define } from '@appweaver/core';
import { Cache } from '@appweaver/common';

define(new InMemoryCacheService(), Cache, 'override');
```

#### `inject(nameOrClass, required?)`

Retrieves a definition from the application context. If the stored value is a class constructor, it is instantiated on
first access, and the instance replaces the constructor in the context (singleton pattern).

| Parameter     | Type                                    | Description                            |
| ------------- | --------------------------------------- | -------------------------------------- |
| `nameOrClass` | `string \| symbol \| Class \| Function` | Token that identifies the definition   |
| `required`    | `boolean`                               | Throw if not found. Defaults to `true` |

**Inject by abstract class (the most common pattern):**

```ts
import { inject } from '@appweaver/core';
import { SecurityStore } from '@appweaver/common';

export class AuthService {
  private readonly _store = inject(SecurityStore);
}
```

**Inject by string token:**

```ts
import { inject } from '@appweaver/core';

const apiUrl = inject<string>('ApiBaseUrl');
```

A string token ending with `Model`, `Service`, `Routes`, or `Policy` (e.g. `'PostService'`) also resolves the resource
definition of that model, but only when no definition was registered under that exact name, so a value defined as
`'ShippingService'` is always injectable by that name.

**Inject by symbol token:**

```ts
import { inject } from '@appweaver/core';

const RATE_LIMITER = Symbol('RateLimiter');
const limiter = inject<RateLimiter>(RATE_LIMITER);
```

**Optionally inject (returns `undefined` instead of throwing):**

```ts
import { inject } from '@appweaver/core';
import { Mailer } from '@appweaver/common';

const mailer = inject(Mailer, false); // undefined if not registered, i.e. with MAILER_PROVIDER=none
if (mailer) {
  await mailer.sendEmail({
    to: 'jane@example.com',
    subject: 'Welcome',
    text: 'Hello!'
  });
}
```

#### `isDefined(nameOrClass)` and `injectCreated(nameOrClass)`

`isDefined` checks if a definition is registered without creating its instance, i.e. whether a contract has a provider
or a module is enabled. `injectCreated` returns the instance only once it is created, `undefined` before, so it never
instantiates a class:

```ts
import { injectCreated, isDefined } from '@appweaver/core';
import { HttpServer } from '@appweaver/web';
import { Scheduler } from '@appweaver/common';

if (isDefined(Scheduler)) {
  // a scheduler driver is selected
}

const server = injectCreated(HttpServer)?.instance; // the Fastify instance, once the server is created
```

**Real-world example — service using injected dependencies:**

```ts
// src/features/notifications/notification-service.ts
import { CacheService, inject } from '@appweaver/core';
import { Mailer } from '@appweaver/common';

export class NotificationService {
  private readonly _mailer = inject(Mailer);
  private readonly _cache = inject(CacheService);

  public async notify(email: string, message: string): Promise<void> {
    const key = `notification:${email}`;
    if (await this._cache.getCachedValue(key)) return;
    await this._mailer.sendEmail({
      to: email,
      subject: 'Notification',
      text: message
    });
    await this._cache.addToCache(key, true, 60_000);
  }
}
```

Then register it so other code can inject it:

```ts
import { define } from '@appweaver/core';
import { NotificationService } from './notification-service';

define(NotificationService);
// or define the instance directly:
define(new NotificationService(), NotificationService);
```

#### `injectAll(nameOrClass)` and `injectAllWhere(predicate)`

Resolve every definition registered under a name (see the `'append'` mode of `define`), or every definition matching a
predicate, instantiating the class constructors as `inject` does. Both return an empty array when nothing matches.

```ts
import { OnInit } from '@appweaver/common';
import { define, injectAll, injectAllWhere } from '@appweaver/core';

define(new SlackNotifier(), 'Notifier', 'append');
define(new EmailNotifier(), 'Notifier', 'append');

const notifiers = injectAll<Notifier>('Notifier'); // [SlackNotifier, EmailNotifier]
const lifecycle = injectAllWhere(
  (def) => typeof (def.value as Partial<OnInit>).onInit === 'function'
);
```

#### `loadProvider(baseDir, classPath, definition?, required?)`

Dynamically loads a class from a file path and registers it in the context. The first exported constructor in the
resolved module is used. The infrastructure providers are defined by the modules from their `provider` keys (see
[modules](./modules.md)), which call `loadProvider` for a key holding a module path; call it directly only to load a
class from a configurable path.

| Parameter    | Type      | Description                                                                          |
| ------------ | --------- | ------------------------------------------------------------------------------------ |
| `baseDir`    | `string`  | Base directory for resolving relative paths                                          |
| `classPath`  | `string`  | Path to the module — relative to `baseDir`, project source path, or npm package name |
| `definition` | `Class`   | Abstract class / token to register the loaded class under                            |
| `required`   | `boolean` | Throw on load failure. Defaults to `true`                                            |

**Load a provider and register it under an abstract token:**

```ts
import { loadProvider } from '@appweaver/core';
import { Database } from '@appweaver/common';

// Loads the first exported class from './providers/postgres-database.ts'
// and registers it as Database
loadProvider(__dirname, './providers/postgres-database', Database);
```

**Load an optional class (no error if the file is missing), registered by its own class name:**

```ts
import { loadProvider } from '@appweaver/core';

loadProvider(
  __dirname,
  '../notifications/notification-service',
  undefined,
  false
);
```

`selectedProvider(Contract)` returns the name of the provider the modules selected for a contract (`redis` for the
`Memory`), or `undefined` when none is.

`inject` resolves the definition when it is called and throws before the application has defined it. To hold the
database client in a module-level constant, use `injectDatabaseClient<PrismaClient>()` instead, which resolves the
client on every access.

## Lifecycle hooks

A class registered in the application context can run code when the application starts and stops by implementing the
interfaces of `@appweaver/common`, called in this order:

| Hook            | Interface     | Runs                                                                                                                 |
| --------------- | ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `onInit()`      | `OnInit`      | Once when the application starts.                                                                                    |
| `onReady()`     | `OnReady`     | Once every `onInit` finished, i.e. to start serving requests (the server listens unless `SERVER_LISTEN` is `false`). |
| `onShutdown()`  | `OnShutdown`  | First when the application stops, before any service is destroyed, i.e. to stop serving requests.                    |
| `onDestroy()`   | `OnDestroy`   | When the application stops, after every `onShutdown`, to release the resources.                                      |
| `onTerminate()` | `OnTerminate` | Last when the application stops, once every service and driver is destroyed.                                         |

The services are destroyed before the drivers of the contracts (the queue, the database, ...), so the last writes of
an `onDestroy` reach them; the hooks of one group run at once. The queue and the scheduler finish their running jobs
in their own `onShutdown`, after the ones of the services and before any service or driver is destroyed, so a running
job never meets a closed database. A driver you write does the same with its work in flight. A service that must outlive
the drivers, like `TelemetryService` of `@appweaver/opentelemetry` exporting their last spans and logs, flushes and
stops in `onTerminate`.

The stop is bounded by `app.shutdownTimeout` (`10s`, the time Docker waits before it kills a container). The
`onShutdown` hooks have all of it but the last fifth (2 seconds at most): one still running then (a hung job or request)
is left behind, so the database still closes and the telemetry is still flushed, and the process exits with a failure
(`CONTEXT_SHUTDOWN_TIMEOUT` naming the hook in the log). Raise it, with the grace period of the platform
(`docker stop --time`, `stop_grace_period` of Compose, `terminationGracePeriodSeconds` of Kubernetes, 30 seconds there),
for jobs that run longer.

A container stops its main process only, so the signal must reach the application: `weaver start` hands its `SIGTERM`
to the application and ends with it, and the generated `start.sh` replaces its shell with it (`exec`). A start script
running the application as a child of a shell (`npx weaver start` without `exec`, `npm start`) never passes the signal
on, and the container is killed once the grace period is over, without any of the shutdown below.

On a termination signal (`SIGTERM`, `SIGINT`) the application first keeps serving for `app.shutdownDelay` (`0` by
default), its readiness (`GET /health/ready`) answering 503 already. Behind a load balancer that takes an instance out
only after it started stopping, as a Kubernetes service does, set it to the time that takes (`5s`), or the requests
routed meanwhile meet a closed port. The delay comes before `app.shutdownTimeout`, so the grace period of the platform
covers both, and a second signal ends it. `app.stop()` called in code never waits.

A start that fails (a hook of `onInit` or `onReady` throwing, i.e. an invalid config or a port in use) stops the
application the same way before `createApp` rejects with the error of the start, so the connections, timers and locks
taken until then are released. The stop hooks of a class may therefore run although its `onInit` never did.

The HTTP server is such a service: `HttpServer` of the `@appweaver/web` module listens in `onReady` and closes in
`onShutdown`, finishing the requests in flight before any service is destroyed.

The class must also set the static `[LIFECYCLE]` tag, otherwise its hooks are never called:

```ts
// src/features/rates/exchange-rates.ts
import { LIFECYCLE, OnDestroy, OnInit } from '@appweaver/common';
import { define } from '@appweaver/core';

export class ExchangeRates implements OnInit, OnDestroy {
  static [LIFECYCLE] = true;

  private _timer?: NodeJS.Timeout;

  async onInit(): Promise<void> {
    await this.refresh();
    this._timer = setInterval(() => this.refresh(), 60_000);
  }

  async onDestroy(): Promise<void> {
    clearInterval(this._timer);
  }

  private async refresh(): Promise<void> {
    // Load the current rates
  }
}

define(ExchangeRates);
```

- The hooks of one kind run in parallel for every class, with no order between them, so a hook must not rely on the
  same hook of another class having finished.
- Only the classes defined before the application is created are collected: the ones defined in the files the
  application loads on start (modules, resources and application files) or before `createApp()` is called.
- A class defined as a constructor is instantiated when the application is created, as the single instance every
  `inject` call then returns.
