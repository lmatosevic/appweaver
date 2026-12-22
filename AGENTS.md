# Project Guidelines

## 1. Build & Configuration

The project is a TypeScript monorepo using `tsc -b` for builds.

- **TypeScript**: TypeScript 6.0 for the monorepo, the published packages and the scaffolded projects, v3 included:
  the tools needing the compiler API (typescript-eslint, `openapi-typescript` of the client generator, madge) do not
  support TypeScript 7. `openapi-typescript` and madge declare TypeScript 5 only and run on 6, so the root `overrides`
  lift their peer range, left out of the `overrides` of `scaffoldDependencies`. `types` defaults to none, so every
  `tsconfig.json` lists its own: without them ESLint reads the globals as `any`. `noImplicitAny` is on (from
  `strict`): an object built key by key is typed `Record<string, unknown>`, and a symbol a factory sets is a key of
  `ResourceMarks`.
- **Initial Setup**: Run `npm install` to install all dependencies.
- **Building**: Run `npm run build` from the root. This performs:
  - `prebuild`: Removes the `dist` folders of all packages (`clean:packages`).
  - `tsc -b -v packages`: Incremental build of all packages.
  - `postbuild`: Resolves the path aliases of the client's ESM output (`resolve:esm`), cleans
    `node_modules/@appweaver` (`clean:modules`), and copies the built packages there via `tools/copy-packages.js` to
    allow packages and samples to reference each other during development.
- **Rebuilding**: there is no watch script. Rerun `npm run build`, or run `node tools/copy-packages.js` after a manual
  `tsc -b packages/<name>` to refresh `node_modules/@appweaver`.

### CLI conventions

Every CLI (`weaver`, `weaver-client`, `create-appweaver`) follows the POSIX/GNU style of git and npm, checked by
`cliConventionViolations` of `@appweaver/testing` in the test of each CLI:

- **Flags**: kebab-case long flags (`--dry-run`), never `--skipX` or camelCase. A flag turning something off is a
  Commander negation (`--no-install`), read as the positive option (`command.getOptionValue('install')`).
- **Values**: required `<placeholder>`, never `[placeholder]`, named after the kind of value in kebab-case (`<path>`,
  `<dir>`, `<pattern>`, `<name>`). A file path flag ends with `-path`, a directory with `-dir`, and the same value has
  the same flag in every command (`--prisma-schema-path`, `--client-dir`, `--temp-dir`).
- **Short flags**: only `-h --help`, `-v --version`, `-o --output-path|--output-dir` (the one output of a command),
  `-p --project`, `-w --watch`, `-y --yes` and `-f --force`, each with this meaning only. Every other flag has none.
- **Order**: the selection flags (what to do), the input and output paths, the behavior options, then `--dry-run`,
  `--yes`, `--force` and `--verbose` last. `--verbose` is on a command hiding the output of the processes it runs.
- **Text**: arguments declared with `.argument()`, kebab-case (`<schema-path>`). Every description is a sentence with
  a period, a default Commander cannot show written as `(default: from config)`.

## 2. Testing

Tests are located in `packages/*/test` and use **Jest** with **SWC** for fast execution.

- **Running all tests**: `npm test`, with coverage
- **Running specific tests**: `jest path/to/file.test.ts`
- **Type-checking the tests**: `npm run test:typecheck`
- **Coverage threshold**: the `coverageThreshold` of `jest.config.json` fails `npm test` below 80% of the branches
  covered, so a change adds the tests of its branches
- **Package sources**: the `moduleNameMapper` of `jest.config.json` maps every `@appweaver/*` import (and subpath) to
  the sources of its package, so the tests need no build and the tests of every package share one instance of each
  module. A new package is added to both of its patterns
- **Test helpers**: `resetContext`, `linkModels`, `createDatabaseStub`, `prismaError`, `sourceLoggerNames`,
  `cliConventionViolations`, `recordTelemetry`, `createPageClient` and `runTestsAsAnonymous` of `@appweaver/testing`
  (`packages/testing`), shared by the tests of every package. The policies apply only in a request or `runAs`, so a test of a policy runs
  its file with `runTestsAsAnonymous()`
- **Package installs**: a test never installs packages in the repository. `jest.setup.js` fails a spawned
  `npm|bun|yarn|pnpm install|add|...` whose directory is inside it, so a command installing packages is mocked, or given
  a temporary project as its explicit `cwd`, never one reached by `process.chdir()` alone
- **Contract suites**: the test of a driver runs the suite of its contract from `@appweaver/testing`, i.e.
  `testStorageContract('FilesystemStorage', () => new FilesystemStorage())` (see `packages/testing`)

### Naming and layout

- Test files must use the **`.test.ts`** extension.
- Name the file after the module under test: `utils/string-util.ts` → `test/utils/string-util.test.ts`.
- Mirror the source folder structure inside `test/`, so a test's location is derivable from the source path.
- Follow the standard `describe`/`test`/`expect` pattern, with a `describe` block per exported function.

**Example Test Case**:

```ts
describe('Feature Verification', () => {
  test('should perform expected action', () => {
    const result = someFunction();
    expect(result).toBe(true);
  });
});
```

## 3. Development Information

- **Code Style**:
  - **Formatting**: The project uses **Prettier**. Run `npm run format` to format the codebase after every task that
    involves code changes.
  - **Linting**: The project uses **ESLint**. Run `npm run lint` to check for issues and `npm run lint -- --fix` to
    automatically fix what's possible. It runs `tools/lint.js`, which lints the packages and every sample in an
    ESLint process of its own, with a 4 GB heap: typescript-eslint keeps the program of every project it opens, so a
    single `eslint "{packages,samples}/**/*.ts"` needs over 3 GB and runs out of memory under the default heap of
    Node. Files given to it are linted in one run, `npm run lint -- packages/web/server/*.ts`.
  - **Circular dependencies**: Run `npm run check:circular` to check the package sources for import cycles with
    madge (`.madgerc`). It skips the type-only and dynamic imports, which never run at load time, so it fails only on
    a cycle of runtime imports. A shorter import through a directory barrel (`index.ts`) loads every module of the
    barrel, so check it too.
  - **Unused code**: Run `npm run check:unused` to check the package sources and the tools for unused files,
    exports and dependencies with knip (`knip.json`). An export only used in its own file is not reported. A
    dependency used outside the scanned sources (the driver adapters the samples run on, the plugins of
    `release.config.js`) is listed in its `ignoreDependencies`, and a new entry point or type augmentation file in
    its `entry`. A second run (`knip.packages.json`, `--production`) checks the manifest of every package against its
    sources without the tests, so a package imports only what its own `package.json` declares (`fastify` in
    `@appweaver/mcp`), never a dependency of the root or of another package.
  - **Comments**: Keep code comments short and to the point. Explain only what the code itself cannot show.
  - **Class member order**: fields first, then all public methods, then the private ones.
  - **Type member order**: in an interface or type, required properties come first, optional ones after them.
  - **`@internal`**: only on class members, the private ones, or rarely a public one a class adds beside the
    interface from `packages/common` it implements. Never on plain functions, constants or types.
- **Continuous integration**: the `CI` workflow (`.github/workflows/ci.yml`) runs on every pull request to `main`
  and every push to it, in `node:24` containers set up by `.github/actions/setup` (npm 12, `npm ci`):
  `npm run format:check` and `npm run lint` (each after `npm run build`, since the samples import the built packages
  and take their Prettier and ESLint configs from the built `@appweaver/tooling`),
  `npm run check:circular` and `npm run check:unused`, then `npm test`. The `Release` workflow calls it first and
  publishes only once it passes. The `Vulnerabilities` workflow
  (`.github/workflows/vulnerabilities.yml`) runs osv-scanner over the lockfiles of the monorepo and the samples every
  Monday and by hand, never on a pull request. It fails on any advisory not listed in `osv-scanner.toml`, which holds
  only the ones no upgrade fixes and the code cannot reach, each with its reason. The test job uploads the coverage
  to Codecov (the `CODECOV_TOKEN` secret), which the coverage badge of the READMEs reads and which reports the
  coverage diff of every pull request in its informational status checks, never failing, and without a comment
  (`codecov.yml`).
- **Branch names**: a new branch is named after the work it holds, in kebab-case (`fix/realtime-input-errors`), never
  a random or generated name.
- **Dependency Management**: Packages are linked locally in `node_modules/@appweaver` after the build. Ensure you run
  `npm run build` after making changes to shared packages if they are used by other packages or the sample application.
- **Dependency versions**: a version bumped in the root `package.json` is bumped in the same commit in
  `packages/*/package.json`, `samples/*/package.json` and `scaffoldDependencies` (not the peer ranges), then
  `npm install` and `npm run samples:lock`, so the published packages, the samples and the scaffolded projects run
  what the monorepo is tested with. A test of `packages/create` checks it.

**IMPORTANT**: after a new feature is added or change is done in how the library is used, always update the
[SKILL.md](./skill/SKILL.md) file and any of the referenced files in ./skill/references/\*.md.

## 4. Architecture

The framework is a set of packages, each a module an application enables by depending on it. The details of every
package, its directories and its design are in [docs/contributing/architecture.md](./docs/contributing/architecture.md);
read the part of a package before changing it. The rules below apply to every change.

| Package                                                           | Holds                                                                                  |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `@appweaver/common`                                               | Config sections, logger, errors, telemetry helpers, the types shared by every package  |
| `@appweaver/core`                                                 | The runtime: modules, lifecycle, dependency injection, the in-process drivers          |
| `@appweaver/data`                                                 | Prisma, the resources, the auth data model, files, seeders, export, audit, time series |
| `@appweaver/web`                                                  | Fastify, the resource routes, authentication, problem details, Swagger                 |
| `@appweaver/redis`, `bullmq`, `cron`, `nodemailer`, `twilio`, ... | One driver each, carrying the library it wraps                                         |
| `@appweaver/realtime`, `mcp`, `ai`, `openai`, `opentelemetry`     | WebSocket and SSE, the MCP server, the AI models, the OpenTelemetry SDK                |
| `@appweaver/payments`, `stripe`                                   | The payments on several gateways at once, their webhooks and emails, the Stripe driver |
| `@appweaver/blockchain`, `ethereum`                               | Blockchain networks, wallets, contracts and events, wallet sign-in, the EVM driver     |
| `@appweaver/cli`, `client`, `create`                              | `weaver`, `weaver-client` and `create-appweaver`                                       |
| `@appweaver/testing`, `skill`, `tooling`                          | Test helpers and contract suites, the agent skill, the lint/format/test tools          |

- **Imports**: a package imports another by its package name, never by a relative path, and only through the entry
  points of its `exports` (`@appweaver/core/internal`, `@appweaver/data/config`, ...). A new entry point is a file at
  the root of its package, added to its `exports`. `@appweaver/common` and `@appweaver/core` are peer dependencies of
  every other package.
- **Config keys**: a section is declared with `defineConfig` in the `<module>-config.ts` of its module, each key with a
  doc comment, and listed in the `config` of the module manifest. A new or changed key also updates
  `skill/references/configuration.md` (a row in the table of its section; `npm run docs:config` writes the types and
  defaults of every row from the schemas, which the CI checks), `appweaver.example.json` (camelCase, in the object of
  its section) and `.env.example`, which the `config-examples` test of `packages/cli` checks. A new logger name goes
  into the `loggers` of the manifest. Tests override a key with `configOverrides` by its flattened name.
- **Errors**: code outside `web/errors` never throws an HTTP error, only a subclass of `AppweaverError` of
  `packages/common/errors/module-errors.ts`. A new code is added to `ErrorCode` (prefixed with its module), its details
  to `ErrorDetailsMap`, its status to `errorHttpMap` of `web/errors/error-http-map.ts`, to the `errorResponses` of the
  routes answering it, and to `skill/references/errors.md`. Prisma errors are wrapped with `toDatabaseError`.
- **Drivers and modules**: a module is declared with `defineModule`. A new driver goes into a module manifest with a
  provider name, never into `load-providers.ts`, and is documented in `skill/references/modules.md` and
  `configuration.md`. The test of a driver runs the contract suite of `@appweaver/testing`; a change of shared behavior
  goes into the suite.
- **Telemetry**: only `@appweaver/common` imports `@opentelemetry/api`. A newly instrumented part gets its switch in
  `telemetryInstrumentationsConfig`, semantic convention names (`appweaver.` for the framework's own), a test with
  `recordTelemetry`, and a section in `skill/references/telemetry.md`.
- **Audit**: a route whose requests are not recorded sets `audit: false`; a new category or key is documented in
  `skill/references/audit.md`.
- **Utilities**: `utils/` of a package holds the helpers shared by two of its modules or meant for users; a helper of
  one module goes in that module's `utils/`.
- **Framework models**: after changing a `model.ts` of `packages/data`, run `npm run build`, then in `packages/data`
  `npm run generate` and `npm run regenerate:db`. A stale `prisma/client` rejects writes with "Unknown argument"
  naming an unrelated field. When the database structure changes, recreate the databases of the samples
  (`npm run samples:manage -- run generate`, then `regenerate-db`).
- **CLI**: `@appweaver/data` and `@appweaver/web` are optional peers of the CLI, loaded with `importPackage`. A new
  Prisma command that may lose data calls `setAiDangerousActionConsent` first. The commands are described in
  [docs/contributing/cli.md](./docs/contributing/cli.md) and, for users, in `skill/references/cli.md`.
- **Scaffolding** (`packages/create`): a module and every integration between two modules is reversible (removal
  restores the files, config and packages), which a test checks for every combination. Scaffolded templates use `t`
  calls only. Versions a generated project installs live in `scaffoldDependencies` of the root `package.json`.
- **Realtime**: `realtime/stream/` never imports the gateway, the transports, the web part, `@appweaver/web` or
  `@appweaver/data`.
- **MCP**: a new protocol method goes into `handleMcpMessage`; tests call the server with `createMcpClient`.

## 5. Samples, load tests and releases

- **Samples** (`samples/*`): what each one showcases, its database and its workflow are in
  [docs/contributing/samples.md](./docs/contributing/samples.md). Their e2e configs keep `"maxWorkers": 1`, and each
  e2e file registers `afterAll(resetTestData, 10_000)` after the hook stopping the application. `npm run
samples:manage -- <operation> [samples...]` runs an operation in every sample (`run generate`, `regenerate-db`,
  `load`, `probe`); run `npm run build` first.
- **Load tests**: [docs/contributing/load-tests.md](./docs/contributing/load-tests.md).
- **Releases**: semantic-release, run by hand from the Release workflow on `main`
  ([docs/contributing/releasing.md](./docs/contributing/releasing.md)). The commit prefix sets the version:

| Prefix                                            | Version bump |
|---------------------------------------------------|--------------|
| `fix:`                                            | patch        |
| `feat:`                                           | minor        |
| `feat!:` / `BREAKING CHANGE` footer               | major        |
| `chore:`, `docs:`, `style:`, `refactor:`, `test:` | no release   |

Never add attribution trailers or footers (`Co-Authored-By`, `Claude-Session`, `Generated with ...`) to commit messages
or pull request descriptions: semantic-release copies the commit messages into `CHANGELOG.md` and the release notes.

## 6. Agents Skill File

The [SKILL.md](./skill/SKILL.md) file provides a comprehensive guide for AI agents (such as Claude Code, Codex, Cursor,
or other coding assistants) working with Appweaver projects. It contains detailed documentation on the library's
architecture, conventions, APIs, and best practices to enable agentic development workflows. The `skill/` directory is
published as the `@appweaver/skill` package (`packages/skill`, its `files` copying `../../skill` into `dist/skill`),
released with the framework, so a project's skill follows its framework version.

### For new projects created with `@appweaver/create`

New projects scaffolded via `npm create @appweaver` include a `AGENTS.md` or `CLAUDE.md` file at the project root. This
file is a thin, project-owned stub that references the framework guidelines (`GUIDELINES.md`) copied into the agent's
skills directory (e.g. `.claude/skills/appweaver/GUIDELINES.md`). It can be freely extended with project-specific
instructions and is never overwritten by `weaver skill sync` (which `weaver upgrade` runs), refreshing only the skill
files of the project's `@appweaver/skill` dev dependency (including `GUIDELINES.md`) inside the skills' directory.

### Updating skill files

Whenever major changes occur in the `./packages/**` packages of this library, such as new features, API modifications,
or breaking changes—both the library-level [SKILL.md](./skill/SKILL.md). This ensures that AI agents have accurate,
up-to-date information when working with new or existing Appweaver projects.
