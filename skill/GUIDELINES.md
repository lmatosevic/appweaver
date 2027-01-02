# Appweaver Guidelines

Appweaver is a TypeScript/Node.js library for building web applications. Built on Fastify (HTTP) and Prisma (ORM), it
provides factory methods for creating resource models, services, policies, and routes with sensible defaults.

## Project structure

- `database/` - migrations, seeders, generated Prisma client
- `dist/` - transpiled JavaScript output
- `public/` - static files (if enabled)
- `src/features/` - application logic (vertical slice architecture)
- `src/resources/` - resources (models, services, policies, routes)
- `src/types/` - generated and manual types
- `src/main.ts` - application entrypoint
- `src/modules/<name>/module.ts` - local modules, enabled without config (optional)
- `test/e2e/` - end-to-end tests
- `test/unit/` - unit tests
- `.env` / `.env.{env}` - environment variable overrides (optional)
- `appweaver.json` - central configuration, with the overrides of each environment under `environments`, or
  `appweaver.yml` in YAML, never both
- `appweaver.{env}.json` - environment-specific overrides, loaded over the `environments` section (optional)
- `Dockerfile` - Docker image definition
- `.releaserc.yml` - semantic-release configuration (optional): with it, write every commit message as a
  [conventional commit](https://www.conventionalcommits.org) (`fix:`, `feat:`, `feat!:`, `chore:`, ...), the releases
  are worked out from them, and never bump the `version` of `package.json` by hand

**IMPORTANT:** `{env}` is controlled by `NODE_ENV` environment variable. The environment names are `test`, `local`,
`dev`, `staging`, `qa`, and `prod` (`development` resolves to `dev`, `production` or an unset `NODE_ENV` to `prod`).

## Application entrypoint

```ts
// src/main.ts
import { createApp } from '@appweaver/core';
import { logger } from '@appweaver/common';

createApp().catch((err) => logger.error(err));
```

The framework is assembled from modules: `@appweaver/core`, `@appweaver/data` (Prisma, resources, factories),
`@appweaver/web` (the server, routes, auth, errors) and a driver package per library (`@appweaver/redis`,
`@appweaver/bullmq`, `@appweaver/cron`, `@appweaver/nodemailer`, `@appweaver/handlebars`, `@appweaver/sharp`, `@appweaver/ffmpeg`, `@appweaver/s3`), each
enabled by being a dependency of the project. Install the driver package, never its library (`@appweaver/redis`, not
`ioredis`), and import each name from the package exporting it (`createModel` from `@appweaver/data`, `createRoutes`
from `@appweaver/web`). Each `provider` key defaults to `auto` (the driver of an enabled module), `none` turns a
contract off, and `APP_MODULES_DISABLED=@appweaver/web` runs a worker or scheduled jobs without a server
(`HEALTH_CHECK_PORT` answers the health checks). See [modules.md](references/modules.md).

## Creating resources

Resources are the core building blocks. There are four types: **model**, **service**, **routes**, and **policy**.
Exported resources are loaded automatically on application start.

Dependencies: **model** ← **service** ← **routes**, and **model** ← **policy** (optional)

Only a model is required. If a service exists, a model must exist. If routes exist, a service must exist. A policy
needs only the model.

**DOS:**

- Use default configuration values whenever possible
- Rely on library defaults for `omit`/`pick`, and `input`/`output` settings
- Use default `mimeType` and `namePattern` patterns in file configurations unless specifically requested
- Prefer storing configuration in the config file (`appweaver.json` or `appweaver.yml`) over environment (`.env`) file, but keep secrets in
  `.env` and reference them from the config file as `${VAR}` (i.e.
  `"url": "postgresql://${DB_USER:-app}:${DB_PASSWORD}@..."`)
- Always create all four resource configs (model, service, routes, and policy) unless specified otherwise

**DON'TS:**

- Don't explicitly set default values in configuration unless specifically requested
- Don't override `omit`/`pick` for `read`, `create` and `update` settings unnecessarily
- Don't specify `input`/`output` configurations if defaults suffice
- Don't modify file's `mimeType` and `namePattern` patterns unless specifically instructed
- Don't customize index arrays without an explicit requirement

### Model

```ts
// src/resources/product/model.ts
import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Product',
  scalars: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    price: { type: 'float', minimum: 0 },
    status: {
      type: 'enum',
      default: 'Draft',
      values: ['Draft', 'Active', 'Sold']
    },
    description: { type: 'string', required: false },
    lastViewedAt: { type: 'dateTime', defaultGenerator: 'now()' },
    enabled: { type: 'boolean', default: true }
  },
  relations: {
    category: {
      model: 'Category',
      type: 'manyToOne',
      mappedBy: 'products',
      output: { type: 'always' }
    }
  },
  files: {
    photo: { mimeType: 'image/*', maxSize: '2 MB' }
  },
  create: { omit: ['status'] },
  update: { pick: ['title', 'price', 'status', 'description'] },
  index: ['title']
});
```

Index entries are field names, nested in an array for a composite index (`[['status', 'createdAt']]`). Prefix a name
with `-` for a descending index or `+` for an ascending one (`['-createdAt']`); unprefixed uses the database default.
The side holding the foreign key of a one-to-many relation is a `manyToOne` relation, and its inverse side a
`oneToMany` one.

### Service

```ts
// src/resources/product/service.ts
import { createService } from '@appweaver/data';

export default createService({
  modelName: 'Product',
  afterCreate: (resource) => {
    console.log('Product created:', resource.id);
  },
  textSearch: {
    title: { contains: '{input}', mode: 'insensitive' }
  }
});
```

The generated types register every model by name, so `createService`, `createAuthService`, `createPolicy`, and
`injectService` infer the model types from the model name. Never pass the model types as generic arguments. Inject a
resource service anywhere by its model name:

```ts
import { injectService } from '@appweaver/core';

const products = injectService('Product'); // ProductResourceService
const page = await products.query({
  filter: { status: 'Active' },
  size: 20,
  sort: '-createdAt'
});
const first = await products.single({ title: 'Lamp' }); // the first match or null
```

### Routes

```ts
// src/resources/product/routes.ts
import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Product',
  actions: ['find', 'query', 'create', 'update', 'replace'], // no delete route
  find: { cache: true, roles: ['Admin', 'User'], rateLimit: { max: 100 } },
  query: { cache: { ttl: 5000 } },
  create: { permissions: ['product:create'] }
});
```

### Policy

```ts
// src/resources/product/policy.ts
import { createPolicy } from '@appweaver/data';

export default createPolicy({
  modelName: 'Product',
  checkAccess: (user, resource, action) =>
    action !== 'delete' || resource.status === 'Draft',
  readRestrictions: (user) => (user ? undefined : { enabled: true }), // anonymous users see enabled products only
  files: {
    photo: { accessType: 'public' }
  }
});
```

### Auth model and service

Use `createAuthModel` and `createAuthService` for authenticatable users. They must be used together.

`createAuthModel` adds: `email`, `passwordHash`, `verifiedEmail`, `phone`, `verifiedPhone`, `enabled`, `logoutAt`
scalars; a virtual `password` field; a `roles` relation; a `twoFactorMethods` relation (while 2FA is enabled); and
optional `apiKeys` relation. The 2FA methods (`Email`, `Sms`, `Totp`) are managed by the `/auth/account/two-factor` routes,
and `authUser.twoFactorMethods` lists the confirmed ones, the first being the default (see the security reference).

`createAuthService` supports an optional `registrationData` callback to customize the registration payload, an optional
`registrationFiles` callback that stores files on the model's file fields right after the user is created (used to keep
the avatar an OAuth2 provider serves), and an optional `checkOAuth2User` callback to allow or reject OAuth2
registrations/logins (return nothing to proceed, or a string/`Error` to abort).

```ts
// src/resources/user/model.ts
import { createAuthModel } from '@appweaver/data';

export default createAuthModel({
  name: 'User',
  scalars: { name: { type: 'string', maxLength: 100 } },
  files: { avatar: { mimeType: 'image/(png|jpeg|gif)', maxSize: '2 MB' } }
});
```

```ts
// src/resources/user/service.ts
import { createAuthService } from '@appweaver/data';

export default createAuthService({
  modelName: 'User',
  registrationData: (_, email, password) => ({
    email,
    password,
    roles: [1, 2]
  }),
  registrationFiles: (_, data) => ({ avatar: data?.avatarFile })
});
```

## Custom routes, models, and plugins

### Custom route

```ts
// src/features/custom-route.ts
import { registerRoute, Router } from '@appweaver/web';
import { Type } from 'typebox';

registerRoute(
  async function (router: Router) {
    router.get('/search-result', {
      schema: {
        summary: 'Search result',
        response: { 200: Type.Ref('SearchResult') }
      },
      handler: async () => ({ message: 'Hello, world!' })
    });
  },
  { public: true, cache: { ttl: 15000 } }
);
```

### Custom model

```ts
// src/features/custom-model.ts
import { registerModel } from '@appweaver/web';
import { Type } from 'typebox';

registerModel(
  Type.Object(
    {
      id: Type.Number(),
      title: Type.String(),
      score: Type.Number({ minimum: 0, maximum: 1 })
    },
    { $id: 'SearchResult' }
  )
);
```

### Plugin

```ts
// src/plugins/audit-log.ts
import { registerPlugin } from '@appweaver/web';

registerPlugin('audit-log', async (server) => {
  server.addHook('onResponse', async (request, reply) => {
    console.log(`${request.method} ${request.url} → ${reply.statusCode}`);
  });
});
```

## Dependency injection

```ts
import { Cache, Mailer } from '@appweaver/common';
import { define, inject, isDefined } from '@appweaver/core';

define(MyCacheService, Cache); // register class under abstract token
define('https://api.example.com', 'ApiBaseUrl'); // register plain value

const cache = inject(Cache); // resolve singleton
const url = inject<string>('ApiBaseUrl'); // resolve by string token
const mailer = inject(Mailer, false); // undefined when no mailer is selected
isDefined(Mailer); // check without creating the instance
```

The modules define the providers from the `provider` keys; `main.ts` never loads them.

## Seeders

Seeder files export async functions and run in alphabetical order. Prefix filenames with ordinal numbers.

```ts
// database/seeders/001-create-admin-user.ts
import { hashPassword } from '@appweaver/data';
import { db } from '@db/client';

export async function createAdminUser(): Promise<void> {
  await db.user.create({
    data: {
      firstName: 'Admin',
      lastName: 'Admin',
      email: 'admin@example.com',
      roles: {
        connectOrCreate: [
          {
            where: { name: 'Admin' },
            create: {
              name: 'Admin',
              permissions: {
                connectOrCreate: [
                  { where: { name: 'manage' }, create: { name: 'manage' } },
                  { where: { name: 'view' }, create: { name: 'view' } }
                ]
              }
            }
          }
        ]
      }
    }
  });
}
```

## Common commands

| Command                       | Description                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `npm run generate`            | Generate the types and Prisma schema of the models and `appweaver.schema.json` (only the latter without `data`) |
| `npm run build`               | Build the application                                                                                           |
| `npm run start`               | Start in production mode                                                                                        |
| `npm run dev`                 | Start in development (watch) mode                                                                               |
| `npm run seed`                | Seed the database                                                                                               |
| `npm run migrate`             | Apply pending database migrations                                                                               |
| `npm run test`                | Run unit tests                                                                                                  |
| `npm run e2e`                 | Run end-to-end tests                                                                                            |
| `npm run format`              | Format code with Prettier                                                                                       |
| `npm run lint`                | Lint code with ESLint                                                                                           |
| `weaver migration check`      | Check whether the models need a new migration                                                                   |
| `weaver migration new <name>` | Create a new database migration                                                                                 |
| `weaver upgrade`              | Upgrade all @appweaver/\* packages                                                                              |
| `weaver module add <name>`    | Add a module (redis, docker, templates…)                                                                        |
| `weaver module new <name>`    | Create a local module in `src/modules/`                                                                         |
| `weaver resource new <name>`  | Create the model, service, routes and policy of a resource in `src/resources/<name>/`                           |
| `weaver config check`         | Validate the config of every module                                                                             |
| `weaver doctor`               | Check the project (packages, `.env`, config, generated files, migrations, skill) and print what to fix first    |
| `weaver openapi`              | Generate OpenAPI specification                                                                                  |
| `weaver run <task> [args...]` | Run a `createTask` of `src/tasks/` by name or file, then exit (`weaver run` lists them)                         |

## Testing

- Test files must use the **`.test.ts`** extension.
- Unit tests live in `test/unit/`, end-to-end tests in `test/e2e/`; name each file after the module it covers.
- Add or update tests whenever a feature is added or existing behaviour changes, and run `npm run test` before
  considering the task done.
- A test calling a service directly skips the policies (the application's own call): a test file of the policies calls
  `runTestsAsAnonymous()` of `@appweaver/testing` at its top level, and a test sets its user with `runAs(user, fn)`.
  It wraps the `test` and `it` globals of Jest or Vitest, and throws under Bun (`bun test`), which gives them to the
  test files alone: there, a test runs its calls in `runAs(null, fn)` of `@appweaver/core` itself.
- Prisma refuses the dangerous database actions (`prisma migrate dev` and `reset`) of the `weaver migration` and
  `weaver test` commands when an AI agent runs them and `DATABASE_AI_DANGEROUS_ACTIONS_ENABLED` is `false`. Never
  change that config yourself to get past the refusal.

## References

- Application CLI (weaver): [cli.md](references/cli.md)
- Application configuration: [configuration.md](references/configuration.md)
- Modules & providers: [modules.md](references/modules.md)
- Application resources: [resources.md](references/resources.md)
- Dependency injection: [dependency-injection.md](references/dependency-injection.md)
- Security details: [security.md](references/security.md)
- Storage & File management: [storage.md](references/storage.md)
- Database & Migrations: [database.md](references/database.md)
- Events & Hooks: [events.md](references/events.md)
- Cache management: [cache.md](references/cache.md)
- Queue jobs: [queue.md](references/queue.md)
- Scheduling jobs: [scheduler.md](references/scheduler.md)
- Sending emails: [mailer.md](references/mailer.md)
- Sending text messages (SMS): [sms.md](references/sms.md)
- Templates & translations: [templates.md](references/templates.md)
- Generating an HTTP client for using API: [client.md](references/client.md)
- Framework errors: [errors.md](references/errors.md)
