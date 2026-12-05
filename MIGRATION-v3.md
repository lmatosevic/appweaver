# Migrating from Appweaver 2.x to 3.0

> **Status**: complete (V3-DOC-05): every breaking change of 3.0 with its before and after, each section written by the
> change request (CR) it belongs to. See `PLAN-v3.md` for the decisions behind each change.

3.0 is a clean switch: the renamed or changed keys, options, routes, error codes and types have **no alias and no
compatibility mode**. The old names stop working in 3.0, and every one of them is listed here with its new name.

`weaver upgrade --target-version 3` bumps the `@appweaver/*` packages and the companion packages (Prisma, TypeScript)
the project already has, nothing else: it never adds the packages new in 3.0 (`typebox`, `@appweaver/tooling`,
`@appweaver/skill`), installed by hand in [step 4 of section 1](#1-before-you-start), and never rewrites the code or the
config of a project.
The migration is yours to make, section by section, guided by this file and by the warnings the application logs at
startup.

## Contents

| Section                                                                                                              | CR                         | Affects                                     | Status |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------- | ------ |
| [1. Before you start](#1-before-you-start)                                                                           | -                          | Everyone                                    | done   |
| [2. The project config](#2-the-project-config)                                                                       | V3-TOOL-01                 | Every project                               | done   |
| [3. Lint, format and test tooling](#3-lint-format-and-test-tooling)                                                  | V3-TOOL-05                 | Every scaffolded project                    | done   |
| [4. TypeBox 1.x](#4-typebox-1x)                                                                                      | V3-TOOL-06                 | Schemas, config sections, routes            | done   |
| [5. Durations and sizes](#5-durations-and-sizes)                                                                     | V3-CONV-01                 | `appweaver.json`, `.env`                    | done   |
| [6. Exposure: `actions` everywhere](#6-exposure-actions-everywhere)                                                  | V3-CONV-02                 | `createRoutes`, bulk env flags              | done   |
| [7. Maintenance jobs](#7-maintenance-jobs)                                                                           | V3-CONV-03                 | Retention and pruning keys                  | done   |
| [8. Secure defaults](#8-secure-defaults)                                                                             | V3-CONV-04                 | JWT, redirects, CORS, body size             | done   |
| [9. `database.keepTables`](#9-databasekeeptables)                                                                    | V3-CONV-05                 | `KEEP_DATABASE_TABLE` keys                  | done   |
| [10. Total count and offsets](#10-total-count-and-offsets)                                                           | V3-CONV-06                 | `query` clients                             | done   |
| [11. Aggregates](#11-aggregates)                                                                                     | V3-CONV-07                 | `aggregate` clients                         | done   |
| [12. Full names instead of abbreviations](#12-full-names-instead-of-abbreviations)                                   | V3-CONV-08                 | Config, routes, codes, types                | done   |
| [13. Duplicate models, services, policies and routes](#13-duplicate-models-services-policies-and-routes)             | V3-DATA-01                 | Projects redefining a framework model       | done   |
| [14. The system context of the application's own calls](#14-the-system-context-of-the-applications-own-calls)        | V3-DATA-06                 | Policies                                    | done   |
| [14b. Included relations follow the policy of their model](#14b-included-relations-follow-the-policy-of-their-model) | V3-DATA-12                 | Relations of models with `readRestrictions` | done   |
| [15. Cache scopes](#15-cache-scopes)                                                                                 | V3-WEB-01                  | `cache` of the routes                       | done   |
| [15b. Memory values are plain JSON](#15b-memory-values-are-plain-json)                                               | V3-WEB-01                  | The `redis` memory, circular values         | done   |
| [16. Forced 2FA](#16-forced-2fa)                                                                                     | V3-WEB-02                  | `forced` of the 2FA config                  | done   |
| [16b. Remembered devices](#16b-remembered-devices)                                                                   | V3-WEB-03                  | Applications with 2FA                       | done   |
| [17. Generated client](#17-generated-client)                                                                         | V3-CLIENT-01, V3-CLIENT-03 | `weaver-client generate` output             | done   |
| [18. OAuth2 sign-in and unverified emails](#18-oauth2-sign-in-and-unverified-emails)                                 | V3-SEC-05                  | OAuth2 providers                            | done   |
| [19. Changes already released in 2.10.1](#19-changes-already-released-in-2101)                                       | V3-SEC-01..04              | Filters, body size, CSV export              | done   |
| [20. Smaller API changes](#20-smaller-api-changes)                                                                   | per CR                     | The utilities named                         | done   |
| [20b. Array environment variables](#20b-array-environment-variables)                                                 | V3-COMMON-01               | Array keys set in `.env`                    | done   |
| [21. The skill package](#21-the-skill-package)                                                                       | V3-TOOL-08                 | Projects with agent files                   | done   |

Each section follows the same layout: **What changed**, **Who is affected**, **Before**, **After**, **Steps**.

---

## 1. Before you start

1. **Upgrade to the latest 2.10.x first** and fix every warning the
   application logs when it starts. 2.10.1 already carries the security fixes of section 19.
2. **Check the config of every deployed environment** with `NODE_ENV=<env> weaver config check`, so the upgrade starts
   from a valid config.
3. **Back up the database**: 3.0 adds framework tables (the remembered devices of section 16b, the record of the SQL
   migrations of `weaver migrate`), and a backup makes the upgrade reversible.
4. **Upgrade the packages**: `weaver upgrade --target-version 3` bumps the `@appweaver/*` packages and the companion
   packages (Prisma, TypeScript) the project has. The `weaver upgrade` of 2.10 bumps only the installed packages, so it
   neither adds the packages new in 3.0 nor syncs the skill files of `@appweaver/skill`: install them yourself.

   ```bash
   npx weaver upgrade --target-version 3
   npm install typebox@1                       # beside @sinclair/typebox until section 4 replaces its imports
   npm install --save-dev @appweaver/tooling@3 # the lint, format and test tools (section 3)
   npm install --save-dev @appweaver/skill@3   # the skill files (section 21), projects with agent files
   npx weaver skill sync
   ```

   On Bun, `bun add typebox@1` and `bun add --dev @appweaver/tooling@3 @appweaver/skill@3`. Once installed,
   the `weaver upgrade` of 3.0 keeps them at the versions of the release. It never changes the code or the config of the
   project.

5. **Apply the sections below in order**, running `weaver config check`, `weaver generate`, `tsc` and the tests after
   each one. The TypeScript errors point at most of the code changes (sections 4, 6, 11, 12 and 17); the config
   errors of `weaver config check` name each invalid key with its environment variable and JSON path (sections 5, 7,
   8, 9 and 12). A key of 2.x removed or renamed in 3.0 (`SECURITY_ACCOUNT_2FA_ENABLED`, `AUDIT_KEEP_DATABASE_TABLE`,
   ...) is never ignored: while one is set in the environment or a JSON file, the application fails to start with
   `CONFIGURATION_INVALID`, and `weaver config check`, `weaver doctor` and `weaver generate` fail too, each naming the
   old key, its JSON path and its replacement, so a renamed key never silently falls back to the default of its new
   name (a 2FA turned off, its tables dropped by the next migration).
6. **Create the migration of the new framework tables** with `weaver migration new upgrade_v3` and deploy it with
   `weaver migrate`, which also applies the SQL migrations and sets up the full-text indexes, the PostGIS triggers and
   the TimescaleDB hypertables with the user of `database.migrationUrl`.
7. **Regenerate the clients** of the API (`weaver openapi`, then `weaver-client generate`, section 17): the routes,
   the error codes and the types renamed in section 12 change the generated code.

`weaver doctor` checks the result: the packages at one version, the config, the generated types and schema against the
models, the pending migrations and the skill files.

## 2. The project config

**What changed** (V3-TOOL-01, F30, F31): the generated projects drop the decorator flags (Appweaver uses no decorators)
and turn `noImplicitAny` on, the default of `strict`. `weaver generate` loads the models with `tsx` instead of
`ts-node`, which applies the `paths` of the project's `tsconfig.json`. TypeScript stays 5.9 in v3 (D12).

**Who is affected**: every project.

**Before** (`tsconfig.json`):

```json
{
  "compilerOptions": {
    "emitDecoratorMetadata": true,
    "experimentalDecorators": true,
    "noImplicitAny": false
  }
}
```

**After**: the three keys removed.

**Steps**: remove `emitDecoratorMetadata`, `experimentalDecorators` and `noImplicitAny: false`, then type the
parameters and the indexed objects `tsc` reports (`Record<string, unknown>` for an object built key by key). Keeping
`noImplicitAny: false` in a project still works.

## 3. Lint, format and test tooling

**What changed** (V3-TOOL-05, D15): the lint, format and test tools of a project (ESLint 10, typescript-eslint,
Prettier, Jest, SWC, jest-junit and their types) are the dependencies of the `@appweaver/tooling` dev dependency, which
carries their configs too. `weaver lint`, `weaver format` and `weaver test` run them. ESLint 10 replaces ESLint 9.

**Who is affected**: every project scaffolded by `npm create @appweaver` (Bun projects keep `bun test`).

**Before** (`package.json`):

```json
{
  "scripts": {
    "test": "jest --coverage",
    "e2e": "jest --config ./test/e2e/jest.e2e-config.json",
    "format": "prettier --write \"./**/*.ts\"",
    "lint": "eslint \"./**/*.ts\""
  },
  "devDependencies": {
    "@eslint/js": "9.39.2",
    "@swc/core": "1.15.41",
    "eslint": "9.39.2",
    "jest": "30.5.2",
    "typescript-eslint": "8.73.0"
  }
}
```

**After**:

```json
{
  "scripts": {
    "test": "weaver test --coverage",
    "pree2e": "weaver build",
    "e2e": "weaver test --e2e",
    "format": "weaver format",
    "lint": "weaver lint"
  },
  "prettier": "@appweaver/tooling/prettier",
  "devDependencies": {
    "@appweaver/tooling": "3.0.0",
    "typescript": "5.9.3"
  }
}
```

**Steps**:

1. Remove the 16 tooling packages from the `devDependencies` (`@eslint/js`, `@swc/core`, `@swc/jest`, `@types/jest`,
   `@types/node`, `@typescript-eslint/eslint-plugin`, `@typescript-eslint/parser`, `eslint`, `eslint-config-prettier`,
   `eslint-plugin-jest`, `eslint-plugin-prettier`, `globals`, `jest`, `jest-junit`, `prettier`, `typescript-eslint`;
   keep `@types/bun` on Bun) and add `@appweaver/tooling` at the framework version.
2. Replace `eslint.config.mjs` with
   `import { eslintConfig } from '@appweaver/tooling/eslint'; export default eslintConfig({ rootDir: import.meta.dirname });`
   (`runtime: 'bun'` on Bun), spreading the array to add the rules of the project.
3. Replace `.prettierrc` with `"prettier": "@appweaver/tooling/prettier"` in `package.json`.
4. Replace the `transform`, `reporters` and `coverage*` keys of `jest.config.json` and `test/e2e/jest.e2e-config.json`
   with `"preset": "@appweaver/tooling"`, keeping `rootDir`, `moduleNameMapper`, `testMatch`, the global setup and
   `maxWorkers`; delete `swc.config.json`. The preset leaves the files of `test/e2e` out of the unit tests, so the
   end-to-end config sets `testPathIgnorePatterns` back, or it finds no test:

   ```json
   {
     "preset": "@appweaver/tooling",
     "rootDir": "../../",
     "testMatch": ["**/test/e2e/**/*.test.ts"],
     "testPathIgnorePatterns": ["/node_modules/", "/dist/"],
     "moduleNameMapper": {
       "^@/(.*)$": "<rootDir>/src/$1",
       "^@db/(.*)$": "<rootDir>/database/$1"
     },
     "globalSetup": "<rootDir>/test/e2e/support/setup.ts",
     "globalTeardown": "<rootDir>/test/e2e/support/teardown.ts",
     "maxWorkers": 1
   }
   ```

5. Use the scripts above. `pree2e` builds before the end-to-end tests, since on Node the application they start loads
   the compiled `dist` (a Bun project leaves it out).

## 4. TypeBox 1.x

**What changed** (V3-TOOL-06, D17, F27): `@sinclair/typebox` 0.34 is replaced by `typebox` 1.x, the version the Fastify
type provider already inferred the route types with. The schemas of the config sections, the models and the routes
are TypeBox 1 schemas, and the JSON Schema they produce is the same, so the OpenAPI document and the generated types
do not change. `weaver generate --types` writes the types with an emitter of its own instead of `typebox-codegen`.

**Who is affected**: every project, through its own schemas (`Type.Object(...)` of the routes, the config sections, the
realtime channels, the MCP and AI tools), and its Jest config.

**Before**:

```ts
import { Kind, Static, TSchema, Type, TypeGuard } from '@sinclair/typebox';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import { FormatRegistry } from '@sinclair/typebox';

const Body = Type.Composite([Base, Extra], { $id: 'Body' });
schema.$id; // read off any schema
const check = TypeCompiler.Compile(Body);
for (const error of check.Errors(value)) console.log(error.path, error.message);
FormatRegistry.Set('slug', (value) => /^[a-z-]+$/.test(value));
```

**After**:

```ts
import { Static, TSchema, Type } from 'typebox';
import { Compile } from 'typebox/compile';
import { Format } from 'typebox/format';
import { Composite, schemaNode } from '@appweaver/common';

const Body = Composite([Base, Extra], { $id: 'Body' });
schemaNode(schema).$id; // TypeBox 1 types declare no JSON Schema keyword
const check = Compile(Body);
for (const error of check.Errors(value))
  console.log(error.instancePath, error.message);
Format.Set('slug', (value) => /^[a-z-]+$/.test(value));
```

| 0.34                                                  | 1.x                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------ |
| `@sinclair/typebox`, `/value`, `/compiler`            | `typebox`, `typebox/value`, `typebox/compile`                                  |
| `Type.Composite(objects, options)`                    | `Composite(objects, options)` of `@appweaver/common`                           |
| `schema.$id`, `schema.properties`, ... on a `TSchema` | `schemaNode(schema).$id` (`SchemaNode` of `@appweaver/common`)                 |
| `Kind`, `OptionalKind`, `TypeGuard`, `KindGuard`      | the `Type.Is*` guards (`Type.IsOptional`, `Type.IsUnion`, ...)                 |
| `TypeCompiler.Compile`, `TypeCheck`                   | `Compile`, `Validator` of `typebox/compile`                                    |
| `FormatRegistry`                                      | `Format` of `typebox/format` (`Set`, `Get`, `Has`, `Reset`)                    |
| `Type.Date`, `DateType` of `@appweaver/common`        | removed: a date is `Type.String({ format: 'date-time' })` or `StringDate()`    |
| `Type.Module(...).Import(name)`                       | `linkSchemas` of `@appweaver/common`, which keeps the references of the models |
| an error's `path`, `message` (`Expected integer`)     | `instancePath`, `message` (`must be integer`), at most eight errors by default |
| `Value.Parse` applying the defaults and conversions   | `Value.Default`, `Value.Convert` and `Value.Clean`, then `Value.Check`         |
| `Type.Enum({ a: 'a' })` of an object literal          | `Type.Enum(['a', 'b'])`, typed by its values; a TypeScript `enum` still works  |
| `removeComputedKeywords` of `@appweaver/common`       | removed: `linkSchemas` leaves no computed keyword                              |

The options of a TypeBox type now override the keywords it builds: `Type.Array(items, { ...schema })` keeps the `items`
of `schema`, so leave the keywords out of the options. `appweaver.schema.json` writes an enum as an `enum` list.

**Steps**:

1. Replace the imports as in the table, then remove `@sinclair/typebox` from `package.json` (`npm uninstall
@sinclair/typebox`), `typebox` 1.x being installed in step 4 of section 1 (`weaver upgrade` never adds it).
2. Jest without the preset of `@appweaver/tooling`: TypeBox 1 is an ES module, so add `mjs` to `moduleFileExtensions`,
   transform `^.+\.(t|m?j)s$` with SWC and keep `typebox` out of `transformIgnorePatterns`, wherever it is installed
   (`/node_modules/(?!(?:typebox)/)(?!.*/node_modules/)` checks the last `node_modules` of a path, so a copy nested
   under another package or in the `.pnpm` store is compiled too). Bun and Node 24 load it as it is.
3. Run `weaver generate` and `tsc`, and fix the reads of schema keywords `tsc` reports with `schemaNode`.

## 5. Durations and sizes

**What changed** (V3-CONV-01, D11, F17): every duration key takes an integer of milliseconds or a string with a unit
(`'200ms'`, `'30s'`, `'15m'`, `'12h'`, `'7d'`, `'2w'`), every size key an integer of bytes or a string with a unit in
powers of 1024 (`'64KB'`, `'5MB'`, `'1G'`). In `.env` a number without a unit is milliseconds or bytes. The code reads
them as numbers, milliseconds and bytes, and a value that is neither fails the startup naming the key. The units leave
the key names. The keys in seconds in 2.x change their meaning, with no compatibility mode:

| Key                                                                             | 2.x                  | 3.0                                                         |
| ------------------------------------------------------------------------------- | -------------------- | ----------------------------------------------------------- |
| `security.jwt.expiresIn`                                                        | seconds (`604800`)   | `'7d'` or `604800000`                                       |
| `security.jwt.refreshExpiresIn`                                                 | seconds (`5184000`)  | `'60d'` or `5184000000`                                     |
| `cors.maxAge`                                                                   | seconds (`86400`)    | `'1d'` or `86400000`                                        |
| `queue.keepCompletedSeconds`                                                    | seconds              | `queue.keepCompleted`, a duration                           |
| `queue.keepFailedSeconds`                                                       | seconds              | `queue.keepFailed`, a duration                              |
| `security.oauth2.apple.clientSecretExpiresIn`                                   | seconds (`15552000`) | `'180d'` or `15552000000`                                   |
| `realtime.streamInputMaxBytes`                                                  | a size string        | `realtime.streamInputMaxSize`, a size                       |
| `replay.maxBytes` of `createStream`, `input.maxBytes` of `createRealtimeAction` | a size string        | `maxSize`, bytes or a size string                           |
| The retentions of `audit.*`, `timeseries.*` and `storage.versions.maxAge`       | `''` when unset      | left out when unset; `audit.retention: 0` keeps every entry |

The keys already taking milliseconds (the `*Ttl`, `*Timeout`, `*Interval` keys) or a size string keep their values,
except `M` and `G` without a `B`, which still read as megabytes and gigabytes. The durations of the code follow the same
rule: a number without a unit in the `seriesOptions` (`retention`, `chunkInterval`, `compressAfter`) and the
`versions.maxAge` of a model, and in the `bucket` of a time series query, is milliseconds, no longer seconds
(`bucket=3600` is refused, since it is not whole seconds; write `'1h'`). The TOTP `period` keeps its integer
seconds (RFC 6238), the only key in seconds. The `expiresIn` and `refreshExpiresIn` of the token responses stay in
seconds, as OAuth 2.0 defines them.

**Who is affected**: a project setting a key of the table, or reading one of these keys in its code (`jwtConfig.EXPIRES_IN`
is now `604800000`, `serverConfig.BODY_MAX_SIZE` a number), or defining config keys of its own for durations and sizes.

**Before**:

```json
{
  "security": { "jwt": { "expiresIn": 900, "refreshExpiresIn": 2592000 } },
  "queue": { "keepFailedSeconds": 604800 }
}
```

```ts
const limit = textToBytes(serverConfig.BODY_MAX_SIZE);
defineConfig('reports', { TIMEOUT_MS: Type.Integer({ default: 30000 }) });
```

**After**:

```json
{
  "security": { "jwt": { "expiresIn": "15m", "refreshExpiresIn": "30d" } },
  "queue": { "keepFailed": "7d" }
}
```

```ts
const limit = serverConfig.BODY_MAX_SIZE; // bytes
defineConfig('reports', { TIMEOUT: Duration({ default: '30s' }) }); // reportsConfig.TIMEOUT is 30000
```

**Steps**: rewrite the keys of the table in `appweaver.json` and `.env` with a unit (`'15m'`, `'7d'`), rename the
`*Seconds` and `*MaxBytes` keys, remove the empty retentions, and run `weaver config check` for every environment.

## 6. Exposure: `actions` everywhere

**What changed** (V3-CONV-02, D4, F14): a model registers the routes of the actions its `createRoutes` lists in
`actions`, the same syntax as the `actions` of its `events` and `mcp`. `crud` stands for `find`, `query`, `create`,
`update`, `replace` and `delete`, the default. `aggregate`, `export` and the bulk routes (`bulkCreate`, `bulkUpdate`,
`bulkReplace`, `bulkDelete`) are registered only when listed: exposure is code, never config. So are the file and time
series routes of a model having such fields: `files` stands for `fileUpload`, `fileDelete`, `fileVersions` and
`fileVersionDelete`, `series` for `seriesWrite`, `seriesQuery` and `seriesDelete` (`exclude` still leaves a listed one
out). Before, they followed the fields of the model whatever its `actions`, so a read only route group, i.e. the
`public` view of a model with `defaults: { public: true }`, accepted anonymous uploads. The routes of a view serve the
files only when the view reads (`fileVersions`) or writes (the others) every file field of the model, and never the time
series. `weaver routes` prints the routes, events and tools of every model with their access and cache.

Removed: the `exclude` option of the action routes, the `resource.bulkCreateEnabled`, `bulkUpdateEnabled` and
`bulkDeleteEnabled` keys (`RESOURCE_BULK_*_ENABLED`), and the bulk replace route coming with the bulk update one.

**Who is affected**: every model with routes whose clients call its `aggregate` or `export` route, a bulk route, or a
file or time series route, and every `createRoutes` setting `exclude` on an action.

**Before**:

```ts
createRoutes({
  modelName: 'Post',
  delete: { exclude: true },
  bulkCreate: { exclude: false, roles: ['Admin'] }
}); // aggregate, export and the file routes of its file fields registered by default
```

```json
{ "resource": { "bulkUpdateEnabled": true } }
```

**After**:

```ts
createRoutes({
  modelName: 'Post',
  actions: [
    'find',
    'query',
    'create',
    'update',
    'replace',
    'files',
    'aggregate',
    'export',
    'bulkCreate'
  ],
  bulkCreate: { roles: ['Admin'] }
});
```

**Steps**: for every `createRoutes`, list in `actions` the actions its clients use: `['crud']` is the default,
`['crud', 'aggregate', 'export']` keeps the routes of 2.x, a bulk action is added for each bulk route enabled by the
config or by `exclude: false` (`bulkUpdate` and `bulkReplace` for the bulk updates), `files` for a model with file
fields and `series` for one with time series fields; remove the `exclude` of the action routes and the
`resource.bulk*Enabled` keys. Compare the output of `weaver routes` with the routes the
clients call.

## 7. Maintenance jobs

**What changed** (V3-CONV-03, D9, F16): the deletes keeping the data in shape are maintenance jobs of one registry
(`defineMaintenanceJob` of `@appweaver/core`), each run once per cluster and per interval (or cron tick) under a lock
and a record of its last run in the `Memory` provider, its deletes in batches of `maintenance.batchSize`, instead of a
timer in every instance: `auditRetention`,
`timeseriesRetention`, `fileVersionsPrune`, and the new `oneTimeTokens` (the expired one-time tokens, which a new token
no longer deletes) and `softDeletePurge` (the records of a model with `softDelete: { purgeAfter }`, and their stored
files). `weaver run maintenance <name>` runs one once, and fails for a job whose feature is off.

| 2.x                                                                                    | 3.0                                                                                       |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `audit.retentionInterval`                                                              | `maintenance.jobs.auditRetention.schedule`                                                |
| `timeseries.database.retentionInterval`                                                | `maintenance.jobs.timeseriesRetention.schedule`                                           |
| `storage.versions.pruneInterval`                                                       | `maintenance.jobs.fileVersionsPrune.schedule`                                             |
| `audit.retentionWorker: false`, `timeseries.database.retentionWorker: false`           | `maintenance.enabled: false` in the instance, or `maintenance.jobs.<name>.enabled: false` |
| `onReady` and `onDestroy` of `FileService`, the timer of `DatabaseTimeSeries.register` | removed: the jobs run `pruneExpiredVersions` and `purge`                                  |

**Who is affected**: a project setting one of these keys, or calling `AuditService.purge`,
`DatabaseTimeSeries.purge` or `FileService.pruneExpiredVersions` from a task of its own.

**Before**:

```json
{ "audit": { "retentionInterval": "6h", "retentionWorker": false } }
```

**After**:

```json
{
  "maintenance": {
    "enabled": false,
    "jobs": { "auditRetention": { "schedule": "6h" } }
  }
}
```

A schedule is an interval or a cron expression (`'0 3 * * *'`), the latter needing `@appweaver/cron`. With several
instances, the `redis` memory provider makes the lock shared, so one instance runs a job.

**Steps**: move the keys of the table under `maintenance`, replace a task running a purge with
`weaver run maintenance <name>`, and run `weaver config check`.

## 8. Secure defaults

**What changed** (V3-CONV-04, D5, F5, F6, F11, F38, F51): the defaults of the security keys are the ones a production
deployment needs, and development keeps working without configuration.

| Key                             | 2.x     | 3.0                                                                   |
| ------------------------------- | ------- | --------------------------------------------------------------------- |
| `security.jwt.expiresIn`        | `7d`    | `15m`                                                                 |
| `security.jwt.refreshExpiresIn` | `60d`   | `30d`, a refresh token used once, a reused one signing the user out   |
| `security.jwt.autoGenerateKeys` | `true`  | `true` in `dev`, `local` and `test` only, a startup failure otherwise |
| `security.jwt.secret`           | any     | 32 characters or more                                                 |
| `security.allowedRedirectHosts` | `['*']` | the host of `app.hostname`                                            |
| `cors.origin`                   | `['*']` | `['*']`, with a warning at startup outside development                |
| `server.jsonBodyMaxSize`        | `10MB`  | `1MB`, the uploads limited by the `maxSize` of their file fields      |
| `resource.filterMaxConditions`  | `1000`  | `100`                                                                 |
| `resource.filterMaxDepth`       | `10`    | `5`                                                                   |
| `resource.filterMaxListValues`  | `2000`  | `1000`                                                                |

A refresh token carries an ID (`jti`) and its session (`sid`): `POST /auth/refresh` takes it once, the `Memory`
provider keeping the current token of every session, and answers a new pair. The replaced token is accepted once more
within 15 seconds, for a concurrent refresh; presented again later, it answers `401 AUTH_REFRESH_TOKEN_REUSED` and
signs its user out of every session. Refresh tokens issued by 2.x carry neither and answer `401 AUTH_INVALID_TOKEN`:
the users sign in again once after the upgrade. A refresh answers the tokens of the scope a sign-in would have now,
so a user 2FA became required for gets the tokens of the `twoFactor` or `enroll` scope, which the clients handle like
the answer of a login. `AuthService.useRefreshToken` is replaced by `AuthService.refreshTokens(authUser, payload)`.

`registerPasswordCheck` of `@appweaver/data` adds a check of every new password, i.e. against breached passwords.

**Who is affected**: every production deployment generating its JWT keys or relying on the defaults above, clients
refreshing in parallel or keeping an older refresh token, clients redirected to another host than `app.hostname`, and
clients sending JSON bodies over 1 MB or filters beyond the new limits.

**Before**: a production instance starts without keys, generating a pair of its own; a token lives 7 days.

**After**: it fails with `CONFIGURATION_INVALID` naming the key files, until one of them is set:

```bash
SECURITY_JWT_SECRET=$(openssl rand -base64 48)           # HS256, one secret for every instance
# or the RS256 key pair, mounted at SECURITY_JWT_PUBLIC_KEY_PATH and SECURITY_JWT_PRIVATE_KEY_PATH
```

**Steps**:

1. Provide the JWT keys or a secret of 32 characters or more in every environment besides `dev`, `local` and `test`
   (`security.jwt.autoGenerateKeys: true` keeps the 2.x behavior of a single instance).
2. Make the clients refresh the access token on `401` (every 15 minutes), keep only the last refresh token, and refresh
   once at a time; select the `redis` memory provider with several instances, so the used IDs are shared.
3. List the hosts of the clients in `security.allowedRedirectHosts` and the origins in `cors.origin`.
4. Raise `server.jsonBodyMaxSize` or the filter limits only for the routes known to need it, and set the old values
   to keep the 2.x limits.

## 9. `database.keepTables`

**What changed** (V3-CONV-05, F18): the five keys keeping the table of a framework model while its feature is off are
one list of model names, `database.keepTables`.

**Who is affected**: projects setting one of the removed keys.

| Removed key (2.x)                                    | Name in `database.keepTables` (3.0)              |
| ---------------------------------------------------- | ------------------------------------------------ |
| `security.apiKey.keepDatabaseTable`                  | `ApiKey`                                         |
| `security.store.keepDatabaseTable`                   | `OneTimeToken`                                   |
| `security.oauth2.connectedAccountsKeepDatabaseTable` | `ConnectedAccount`                               |
| `security.account.2fa.keepDatabaseTable`             | `TwoFactorMethod` (with `TwoFactorRecoveryCode`) |
| `audit.keepDatabaseTable`                            | `AuditLog` (with `AuditChange`)                  |

**Before**: `{ "security": { "apiKey": { "keepDatabaseTable": true } }, "audit": { "keepDatabaseTable": true } }`

**After**: `{ "database": { "keepTables": ["ApiKey", "AuditLog"] } }`, or `DATABASE_KEEP_TABLES=ApiKey,AuditLog`.

**Steps**: move every removed key set to `true` into the list; run `weaver config check`, which reports a name outside
the list.

## 10. Total count and offsets

**What changed** (V3-CONV-06, D10, F19): `totalCount` of a query defaults to `false`, the response carrying
`totalCount: null`. When asked, the count stops at `resource.countLimit` (10,000): beyond it the response has
`totalCount: 10000` and the new `totalCountExact: false` (`true` for an exact count, `null` when not counted). An
offset page skipping more than `resource.maxOffset` records (10,000) answers `400 RESOURCE_OFFSET_TOO_LARGE`.

**Who is affected**: clients reading `totalCount` without asking for it, and clients paging by `page` past 10,000
records.

**Before**: `POST /posts/query { "size": 50 }` returns `"totalCount": 123456`.

**After**: `POST /posts/query { "size": 50, "totalCount": true }` returns `"totalCount": 10000, "totalCountExact": false`.

**Steps**: send `totalCount: true` on the first page where the number of pages is shown, and not on the next ones;
follow `nextCursor` instead of `page` for deep pages; raise `resource.countLimit` or `resource.maxOffset` only where the
database is known to answer them fast.

## 11. Aggregates

**What changed** (V3-CONV-07, D10, F20): `aggregate` runs one SQL statement grouping the records by period, instead of
one query per period. Its range and periods are explicit:

| Option          | 2.x                                               | 3.0                                                         |
| --------------- | ------------------------------------------------- | ----------------------------------------------------------- |
| `from`, `to`    | the last 7 days without them                      | every record of the filter without them                     |
| periods         | always, a unit derived from the range length      | only with `interval`, `items: []` without                   |
| `step`          | a number of the derived unit (or of seconds)      | removed: `interval`, an amount and a unit (`'1d'`, `'3mo'`) |
| `safeIncrement` | the derived unit (`true`) or seconds (`false`)    | removed: `s`, `m`, `h` are exact, `d` and longer calendar   |
| `items[].date`  | the median of the period (its start for one unit) | the start of the period                                     |
| periods         | unbounded                                         | at most `resource.aggregateMaxPeriods` (1000)               |

Without `from`, the periods of an `interval` start at the earliest record of the filter, truncated to the unit. A
filter the statement cannot express (a relation, JSON or list filter) still runs one Prisma aggregation per period.

**Who is affected**: clients calling `aggregate` without `from` and `to`, or reading `items` without passing `step`,
and every caller of `step` and `safeIncrement`.

**Before**: `POST /posts/aggregate { "select": { "views": { "sum": true } } }` sums the views of the last 7 days, with
7 daily items.

**After**: the same request sums the views of every post, with no items;
`{ "select": { "views": { "sum": true } }, "from": "2026-01-01", "to": "2026-01-08", "interval": "1d" }` gives the
7 daily items.

**Steps**: send `from` and `to` where the 7-day window was relied on; replace `step` with `interval` (`step: 3600` with
`safeIncrement: false` is `interval: '1h'`, a step of one derived unit is `'1d'`, `'1mo'`, ...); regenerate the typed
clients (`weaver-client generate`).

## 12. Full names instead of abbreviations

**What changed** (V3-CONV-08, D23, F45): the framework's own abbreviations are written out, one name per concept. The
standard acronyms (JWT, CORS, OAuth2, TOTP, SMS, TTL, ...), the filter operators (`_ne`, `_gt`, ...) and the GeoJSON
types (`GeoPoint`, `GeoPolygon`, ...) are kept.

| 2.x                                                                                                                                                             | 3.0                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Model key `geo: { location: { type: 'point' } }`                                                                                                                | `spatial: { location: { type: 'point' } }`                                                                        |
| `GeoConfig`, `GeoField`, `GeoFieldType`, `GeoFilterOperators`, `GeoConditionSchema`                                                                             | `SpatialConfig`, `SpatialField`, `SpatialFieldType`, `SpatialFilterOperators`, `SpatialConditionSchema`           |
| `GeoColumns`, `GeoModel`                                                                                                                                        | `SpatialColumns`, `SpatialModel`                                                                                  |
| `geoColumns`, `geoFieldSchema`, `geoStorage`, `geoDistance`, `geoModelOf`, `hasGeo`                                                                             | `spatialColumns`, `spatialFieldSchema`, `spatialStorage`, `spatialDistance`, `spatialModelOf`, `hasSpatialFields` |
| Config section `security.account.2fa` (`SECURITY_ACCOUNT_2FA_*`)                                                                                                | `security.account.twoFactor` (`SECURITY_ACCOUNT_TWO_FACTOR_*`)                                                    |
| `security.account.2fa.ottTtl` (`SECURITY_ACCOUNT_2FA_OTT_TTL`)                                                                                                  | `security.account.twoFactor.challengeTtl` (`SECURITY_ACCOUNT_TWO_FACTOR_CHALLENGE_TTL`)                           |
| `security.authOttTtl` (`SECURITY_AUTH_OTT_TTL`)                                                                                                                 | `security.exchangeTokenTtl` (`SECURITY_EXCHANGE_TOKEN_TTL`)                                                       |
| `security.account.verifyEmailOttTtl` (`SECURITY_ACCOUNT_VERIFY_EMAIL_OTT_TTL`)                                                                                  | `verifyEmailTokenTtl` (`SECURITY_ACCOUNT_VERIFY_EMAIL_TOKEN_TTL`)                                                 |
| `security.account.resetPasswordOttTtl` (`SECURITY_ACCOUNT_RESET_PASSWORD_OTT_TTL`)                                                                              | `resetPasswordTokenTtl` (`SECURITY_ACCOUNT_RESET_PASSWORD_TOKEN_TTL`)                                             |
| `security.account.verifyPhoneOttTtl` (`SECURITY_ACCOUNT_VERIFY_PHONE_OTT_TTL`)                                                                                  | `verifyPhoneCodeTtl` (`SECURITY_ACCOUNT_VERIFY_PHONE_CODE_TTL`)                                                   |
| Routes `/auth/account/2fa/*`                                                                                                                                    | `/auth/account/two-factor/*`                                                                                      |
| JWT scope `2fa`, `AuthScope.TwoFA`                                                                                                                              | `twoFactor`, `AuthScope.TwoFactor`                                                                                |
| `AuthOTTPurpose`, `AuthOTTPurpose.TwoFAVerification` (`'2faVerification'`)                                                                                      | `OneTimeTokenPurpose`, `OneTimeTokenPurpose.TwoFactorVerification` (`'twoFactorVerification'`)                    |
| `AuthOTTData`                                                                                                                                                   | `OneTimeTokenData`                                                                                                |
| Error codes `ACCOUNT_2FA_CODE_INVALID`, `_METHOD_NOT_ENABLED`, `_METHOD_ALREADY_ENABLED`, `_METHOD_UNAVAILABLE`, `_TOO_MANY_ATTEMPTS` (`ErrorCode.Account2FA*`) | `ACCOUNT_TWO_FACTOR_*` (`ErrorCode.AccountTwoFactor*`)                                                            |
| Audit actions `auth.account.2fa.*`                                                                                                                              | `auth.account.two-factor.*`                                                                                       |
| `export.csvAddSepRow` (`EXPORT_CSV_ADD_SEP_ROW`)                                                                                                                | `export.csvAddSeparatorRow` (`EXPORT_CSV_ADD_SEPARATOR_ROW`)                                                      |
| CLI aliases `weaver mge` and `weaver mgn`                                                                                                                       | removed: `weaver migrate` and `weaver migration`                                                                  |

**Who is affected**: models with spatial fields, projects configuring 2FA or the token lifetimes, clients calling the
2FA routes or reading the `2fa` scope or the `ACCOUNT_2FA_*` codes, queries of the audit log by action, and scripts
using the two CLI aliases.

**Before**: `createModel({ name: 'Store', geo: { location: { type: 'point' } } })`,
`SECURITY_ACCOUNT_2FA_ENABLED=true`, `POST /auth/account/2fa/verify`.

**After**: `createModel({ name: 'Store', spatial: { location: { type: 'point' } } })`,
`SECURITY_ACCOUNT_TWO_FACTOR_ENABLED=true`, `POST /auth/account/two-factor/verify`.

**Steps**: rename the keys, routes, codes and types of the table (a search for `2fa`, `2FA_`, `Ott`, `OTT` and `geo:`
finds them); run `weaver generate` for the model types and `weaver config check` for the config; regenerate the typed
clients (`weaver-client generate`). The one-time tokens of the 2FA challenges pending during the upgrade carry the old
purpose and expire within `challengeTtl`.

## 13. Duplicate models, services, policies and routes

**What changed** (V3-DATA-01, D2, F9): a second `createModel`, `createService`, `createPolicy` or `createRoutes` under
a taken model name fails at startup with `CONTEXT_DEFINITION_DUPLICATE`, naming the files of both. In 2.x the context
warned and kept the first one. A framework or module model is extended with `extendModel`, `extendService`,
`extendPolicy` (`@appweaver/data`) and `extendRoutes` (`@appweaver/web`).

**Who is affected**: an application defining a resource under the name of a framework or module one, or twice.

**Before**:

```ts
// src/resources/api-key/model.ts, a copy of the framework model with one field more
export default createModel({ name: 'ApiKey', scalars: { /* every field */, label: { type: 'string' } } });
```

**After**:

```ts
export default extendModel('ApiKey', {
  scalars: { label: { type: 'string', required: false } }
});
```

**Steps**: replace the second definition with the `extend*` function of its kind (`skill/references/resources.md`,
"Extending a model defined elsewhere"), or pass `override: true` to replace the first one entirely. An `extendRoutes`
of a model without routes (i.e. of the API keys with `security.apiKey.routesEnabled` off) registers none and logs a
warning: create them with `createRoutes`.

## 14. The system context of the application's own calls

**What changed** (V3-DATA-06, F39): a call of a resource or file service outside of a request and of `runAs` (a queue
worker, a scheduled job, a seeder, a `weaver run` task, a test calling a service) is the application's own call and
skips the policies, like `withoutPolicies`. A policy receives `null` only for an anonymous request (or for
`runAs(null, fn)`), never for the application's own calls. `isSystemCall()` of `@appweaver/core` tells them apart.

**Who is affected**: a policy telling an anonymous request from a job by `currentRequestScope()`, and code relying on
the policies of an anonymous user outside of a request (a job, or a test calling a service directly).

**Before**:

```ts
readRestrictions: (user) => {
  if (!user) {
    return currentRequestScope()?.source === 'http'
      ? { status: 'Published' }
      : null;
  }
};
```

**After**:

```ts
readRestrictions: (user) => (user ? null : { status: 'Published' });
```

**Steps**: drop the checks of the request scope from the policies. A job that should act as a user runs with
`runAs(user, fn)`, and a test of a policy calls the service in `runAs(user, fn)` or `runAs(null, fn)`, or runs every
test of its file as an anonymous request with `runTestsAsAnonymous()` of `@appweaver/testing`.

A job of the `memory` queue, a message of the `memory` or `redis` pub/sub, a tick of the `cron` scheduler and the
writes of the audit log run in the root context (`runInRootContext` of `@appweaver/core`), so a system call: before,
they could run as the request that sent the job or started the queue, with its user and its transaction. A driver of a
module package creates its timers in `runInRootContext(fn)` too, which the queue and pub/sub contract suites check.

`runAs(user, fn)` applies the policies of its user even inside `withoutPolicies`, which no longer reaches into it, and
the record of a resource event is computed for each subscriber: its relations hold only the related records the
subscriber may read, never the ones the writer read. `runAsSystem(fn)` runs a function as the application.

The queued AI calls (`enqueue`, `generateQueued`, `streamQueued`) run their tools as the user of the call queuing them,
which the job carries; a call of the application, or inside `withoutPolicies`, runs them as the application.

## 14b. Included relations follow the policy of their model

**What changed** (V3-DATA-12, F57): a relation a response includes (`output.type: 'always'` or `'single'`) reads only
the related records the `readRestrictions` of their model's policy let the user read, called with the `query` action.
A list relation and its count leave the others out, and a single relation the policy hides is `null`. Before, only
the soft deleted records were left out, so a model including another one read past its policy. A filter through a
relation matches only those records too, at every level of the filter (`author.posts._some.status: 'Draft'` no longer
tells the drafts of an author apart).

A relation reading through a view (`output.view`) applies the `readRestrictions` of the policy of that view too.

**Who is affected**: clients reading a relation whose model has `readRestrictions`, i.e. the comments of a post an
anonymous user cannot read, which now come with `post: null`, and clients filtering by such a relation.

**Steps**: none, unless a client relied on the hidden records: let the policy of the related model allow them, or
read them through a route of their own.

## 15. Cache scopes

**What changed** (V3-WEB-01, D7, F15): the cache options of a route are one `cache` option, `true` or an object, and an
entry has a scope. `public` (a route without authentication) and `user` (an entry per user, the default of an
authenticated route) are what 2.x did; `shared` is new: one entry served to every user an authenticated route lets in,
which a resource route accepts only when no policy it reads through has `readRestrictions` or `checkAccess`. A `public`
scope on an authenticated route fails at startup.

**Who is affected**: every route setting `cacheTTL`, `cacheKey`, `cacheSkipInvalidation`, `cacheModelName` or
`cacheRelations`, which are removed.

**Before**:

```ts
find: { public: true, cacheTTL: 60_000 },
registerRoute(handler, { cacheTTL: 60_000, cacheModelName: 'Employee', cacheKey: 'report' });
```

**After**:

```ts
find: { public: true, cache: { ttl: 60_000 } },
registerRoute(handler, { cache: { ttl: 60_000, modelName: 'Employee', key: 'report' } });
// An authenticated report every manager reads alike
registerRoute(handler, { permissions: ['report:read'], cache: { scope: 'shared', ttl: 60_000 } });
```

**Steps**: move the options into `cache` (`cacheTTL` → `ttl`, `cacheKey` → `key`, `cacheSkipInvalidation` →
`skipInvalidation`, `cacheModelName` → `modelName`, `cacheRelations` → `relations`). A route setting only `cacheTTL`
cached in 2.x, so it becomes `cache: { ttl }`.

A custom `key` replaces the request in the key, no longer the whole key: the entry keeps its scope (the user in the
`user` scope) and the models of `modelName` and `relations` still evict it, which a 2.x `cacheKey` dropped. Code
removing such an entry by its key (`cacheService.removeCachedValue('report')`) no longer finds it: let a change of
its model evict it (`cacheService.invalidateCache('Employee', 'update')`), or match it (`deleteMatching('*report*')`
of the `Cache`). An entry of the `user` scope is kept per user and API key, and a cached response replays its
`cache-control` and `vary` headers too. A `shared` scope also fails at startup on a policy with `readRestrictions` or
`checkAccess` of a model the responses only count (`output: { type: 'none', count: true }`).

## 15b. Memory values are plain JSON

**What changed** (V3-WEB-01, F22): the `Memory` providers store a value as plain JSON (`JSON.stringify`), no longer
in the format of `flatted`, which kept circular references at the cost of every read and write (14 times slower to
read a 10 KB object). A value JSON cannot hold (a circular reference, a `BigInt`, `undefined` or a function) fails
with `MEMORY_VALUE_INVALID` naming its key instead of being stored, also through the `Cache` and the
`CacheService`. A `Date` is read back as its ISO string, as before.

**Who is affected**: applications with the `redis` memory provider, whose entries of 2.x read as the wrong value, and
code storing a circular structure in the `Memory` or the cache.

**Before**:

```ts
const node: any = { id: 1 };
node.parent = node;
await inject(Memory).set('tree', node); // flatted kept the reference
```

**After**:

```ts
// The reference becomes an ID, resolved after the read
await inject(Memory).set('tree', { id: 1, parentId: 1 });
```

**Steps**: turn a circular value into JSON before storing it. With the `redis` provider, delete the keys 2.x stored
before the first 3.0 instance starts, and never run 2.x and 3.0 instances on one Redis: every key but the queue's
(`bull:*` with `@appweaver/bullmq`), or the whole database when it holds nothing else (`FLUSHDB`). The refresh
sessions are among them, so the users sign in again.

## 16. Forced 2FA

**What changed** (V3-WEB-02, D6, F12): with `security.account.2fa.forced` (now `security.account.twoFactor.forced`), a user without a method of their own was
challenged with the `defaultMethod` even without a verified address for it, or locked out without a phone for `Sms`.
Now the `defaultMethod` serves only a user with its verified email or phone; any other user gets the tokens of the new
`enroll` scope (`twoFactorEnroll: true`), which reach only the 2FA setup and the verification routes, until they enable
a method and sign in again. `forcedRoles` limits it to some roles, `gracePeriod` (with `forcedSince` for the existing
users) lets them sign in fully meanwhile (`enrollBy` in the tokens), `DELETE /auth/account/two-factor/users/:id` resets the
2FA of a user (`resetRoles`), and the startup fails when the `defaultMethod` has no mailer or SMS sender.

**Who is affected**: applications forcing 2FA, and their clients, which handle the `enroll` scope.

**Steps**: let the client handle `twoFactorEnroll: true` by sending the user to the 2FA setup; set `gracePeriod` and
`forcedSince` to roll the forcing out to the existing users.

## 16b. Remembered devices

**What changed** (V3-WEB-03, D6b): with 2FA enabled, the framework has the `TrustedDevice` model of the remembered
devices (`security.account.twoFactor.rememberDevice`, off by default), a relation `trustedDevices` of the auth model.

**Who is affected**: applications with 2FA enabled or its tables kept: their database gets a new table.

**Steps**: run `weaver generate` and `weaver migration new trusted_devices`, then set
`security.account.twoFactor.rememberDevice.enabled` to offer it.

## 17. Generated client

**What changed** (V3-CLIENT-01..03, D19): `weaver-client generate` writes the types into their own file by default
(`client.ts` and `client.types.ts`), the client re-exporting them. The types have no doc comments unless `--comments`.
`paths` holds the custom routes only, the module and resource routes keeping their error codes in `routeErrors`. The
types of a resource equal to another one are derived from it (`PostUpdate = Partial<PostCreate>`,
`PostMultiple = Omit<PostSingle, 'comments'>`). A resource module type holds only the kinds of types its resource has
(no `never` entries), and a resource client lists its used operations (`{ only: [...] }`) when shorter than the omitted
ones, the file and time series operations of a model without them left out by the library. The movies sample client
went from 7,425 to under 2,300 lines.

**Who is affected**: every project committing a generated client, and code reading the types of a module or resource
route from `paths` (`paths['/api/posts/{id}']['get']`).

**Before**: one file with every route in `paths` and the doc comments.

**After**: two files without comments; `RouteErrorCode` and `client.isRouteError` type every route as before.

**Steps**: regenerate the client; import the types from the client file (it re-exports them) or from
`client.types.ts`; for a single file, pass the output path as `--types-path` too; add `--comments` to keep the doc
comments; read a request or response type by its name (`PostCreate`) or from the module type
(`PostResourceModuleType['create']`) instead of `paths`.

## 18. OAuth2 sign-in and unverified emails

**What changed** (V3-SEC-05, F8): every provider reports whether it verified the email address
(`UserInfo.emailVerified`). A provider account is linked to an existing user without a password only when the provider
verified the address or the account is already linked to that user, otherwise the callback answers
`403 OAUTH2_EMAIL_UNVERIFIED`. A user registered by an OAuth2 sign-in, and the exchange of an existing user's sign-in,
mark the email verified only when the provider verified it. Facebook does not say whether it confirmed an address,
so it reports it unverified, like Microsoft. When the owner of an unverified address proves it (a sign-in with a
provider that verified it, without the password of the account, or a password reset), the provider accounts linked
before are unlinked and the sessions signed out, since whoever registered first with the address may not own it.

**Who is affected**: applications with OAuth2 users without a password who sign in with a second provider that does not
verify addresses (Facebook, Microsoft, an OpenID Connect issuer omitting `email_verified`), and applications defining
their own provider with `createOAuth2Plugin`.

**Before**: `extractUserInfo` returns `{ id, email, firstName, lastName }`; every OAuth2 registration has
`verifiedEmail: true`.

**After**: `extractUserInfo` returns `emailVerified: true` for an address the provider verified; Facebook and Microsoft
users are registered with `verifiedEmail: false`, and an existing Facebook user without a password who has not linked
Facebook yet is refused with `403 OAUTH2_EMAIL_UNVERIFIED`.

**Steps**: return `emailVerified` from the `extractUserInfo` of your own providers; list `OAUTH2_EMAIL_UNVERIFIED` in
the error handling of the OAuth2 sign-in page of the client; let the Facebook and Microsoft users verify their address
through `POST /auth/account/send-verify-email` where the application requires a verified one.

## 19. Changes already released in 2.10.1

Released in 2.10.1 (phase 1a); listed here for a project upgrading from an older 2.x:

- Filters are bounded (`resource.filter.maxConditions`, `maxDepth`, `maxListValues`), answering
  `400 RESOURCE_FILTER_TOO_COMPLEX` beyond them; a JSON body has its own limit, separate from the uploads (V3-SEC-01).
- The fields a relation's `output.omit` leaves out can no longer be filtered or sorted on (V3-SEC-02).
- A cached response replays only an allow list of headers (V3-SEC-03).
- The CSV export escapes the cells starting a formula with `'` (V3-SEC-04).

## 20. Smaller API changes

- **`generateToken`** of `@appweaver/common` (V3-SEC-06): generated with `node:crypto` instead of `generate-api-key`,
  whose `string` tokens (the API keys of `randomString`) came from a generator that is not cryptographically secure. The
  `uuidv5` method is removed, and the options are `TokenOptions` (`{ pool }`) instead of the `DefaultGenerationOptions`
  of `generate-api-key`. A `base32` token is four groups of seven RFC 4648 characters separated by dashes.

- **Response compression** (V3-WEB-04, D24): the responses of 1 KB and more are compressed with `zstd` or `gzip` when
  the client accepts it (`server.compression`). Set `server.compression.enabled: false` when a reverse proxy or a CDN
  compresses them already, or `compress: false` on a route sending a body a client reads as it comes.

- **The type of an upload** (V3-DATA-10, F53): checked against its first bytes. A file holding markup (HTML, SVG) or
  an executable under another declared type is rejected with `FILE_UNSUPPORTED_TYPE` (a test uploading `<html>` named
  `image.png` sends the bytes of a real image), a declared alias is stored under the usual name of its type
  (`image/jpg` as `image/jpeg`, `audio/x-wav` as `audio/wav`), and a declared `application/octet-stream` is stored with
  the type of its content.
- **One duration and one size parser** (V3-CONV-01): `parseDuration` (seconds) and `textToBytes` of
  `@appweaver/common` are removed. `parseDurationMs` reads a duration into milliseconds (`parseDurationSeconds` into
  seconds), `parseSize` a size into bytes, a number without a unit being milliseconds or bytes, and both return
  `undefined` for a value they cannot read instead of a guess (`textToBytes('big')` was `1`, `textToBytes('MB')` 1 MB).
- **`QUEUE_JOB_TIMEOUT`** (V3-CORE-01): `sendSmsAndWait`, `sendEmailAndWait` and `generateQueued` fail after
  `queue.waitTimeout` (30 s) instead of waiting forever.
- **Request timeout** (V3-PERF-07, F23): a request answers `503` with `REQUEST_TIMEOUT` once it takes longer than
  `server.requestTimeout` (60 s), the file downloads, uploads, exports and static files after `server.transferTimeout`
  (an hour). A route running longer on purpose sets its `timeout` option (`0` for none); `server.requestTimeout: 0`
  restores the behavior of 2.x. Every route lists `REQUEST_TIMEOUT` in its `5xx` error response.

## 20b. Array environment variables

An array key read from an environment variable (V3-COMMON-01, F36) takes a JSON array
(`CORS_ORIGIN=["https://a.example.com","https://b.example.com"]`) besides the comma-separated list, whose items are now
trimmed. A value that was silently one item fails the startup with `CONFIGURATION_INVALID`: a JSON array that does not
parse, an empty item (`a,,b` or a trailing comma) or a quoted item (`"a","b"`). Fix the variable as the error names it.

## 21. The skill package

**What changed** (V3-TOOL-08, D18): the skill files are the `@appweaver/skill` package, released with the framework,
instead of files bundled in `@appweaver/cli`. `weaver skill sync` copies them into the agent directories, and
`weaver upgrade` runs it after the install.

**Who is affected**: projects with agent files (`.claude/skills/appweaver`, `.agents/skills/appweaver`, ...).

**Steps**: `npm install --save-dev @appweaver/skill`, then `npx weaver skill sync`. A project created by
`npm create @appweaver` with an agent has it already.
