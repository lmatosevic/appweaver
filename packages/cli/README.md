<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The <code>weaver</code> command line tool of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/cli" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/cli.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/cli.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/cli" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/cli.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/cli.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/cli` provides the `weaver` binary that drives the development workflow of an
[Appweaver](https://github.com/lmatosevic/appweaver) project: building and starting it, creating resources,
generating the types and the Prisma schema, migrations and seeders, one-shot tasks, the OpenAPI export, linting,
formatting and testing, configuration and project checks, modules, the agent skill files, and package upgrades. It
runs under Bun automatically when the project is configured for the Bun runtime.

## Installation

```sh
npm install @appweaver/cli
```

A project created with `@appweaver/create` already has it. It is a dependency rather than a dev dependency, since a
production image runs `weaver start` and `weaver migrate`.

The CLI needs only `@appweaver/core`. `weaver generate`, `weaver migrate`, `weaver migration`, `weaver seed`,
`weaver resource new` and `weaver test setup` use the `@appweaver/data` package of the project, `weaver openapi` and
`weaver routes` its `@appweaver/web`, `weaver lint`, `weaver format` and `weaver test` its `@appweaver/tooling`, and
they exit naming the package when it is missing.

## Usage

```sh
# Develop
weaver start --watch                # start in watch mode, restarting on changes
weaver build                        # compile the TypeScript project
weaver lint --fix                   # lint the project with ESLint
weaver format                       # format the project with Prettier
weaver test --e2e                   # run the unit tests, or the end-to-end tests of test/e2e
weaver run reports:daily 2026-10    # run a task of src/tasks/ by its name with the application, then exit
weaver run                          # list the tasks of the application and the modules

# Resources and the database
weaver resource new blog-post       # create a resource: its model, service, routes and policy
weaver generate                     # generate the types and the Prisma schema from the models
weaver migration check              # check whether the models need a new migration, print its SQL
weaver migration new <name>         # create a database migration
weaver migrate                      # apply the pending migrations, then set up the hypertables and geometry triggers
weaver migrate --dry-run            # print the pending migrations and their SQL, without applying them
weaver seed --build-project         # build the project, then run the seeders
weaver seed --dry-run               # print the pending seeders, without running them
weaver migration verify             # apply every migration and seeder to an empty scratch database
weaver test setup                   # create the temporary test database (NODE_ENV=test)

# Inspect
weaver routes                       # print the routes, realtime events and MCP tools of every model, with their access
weaver openapi --format yaml        # export the OpenAPI specification
weaver config print                 # print every config value with its source, the secrets hidden
weaver config check                 # validate the config, i.e. NODE_ENV=prod in CI (exit 1 on an error)
weaver config schema                # write the JSON Schema of appweaver.json from the enabled modules
weaver doctor                       # check the runtime, the packages, the TypeScript config, the config, the generated files and the migrations

# Modules and upgrades
weaver module list                  # list the modules of the project
weaver module add redis docker      # add modules to the project, from the scaffold templates
weaver module add appweaver-gcs     # install a module package without its scripts, print its providers
weaver module new audit-log         # create the local module src/modules/audit-log/
weaver module remove docker         # remove a module, deleting its files
weaver upgrade --dry-run            # list the package upgrades without installing them
weaver skill sync                   # copy the agent skill files of the installed @appweaver/skill into the project
```

Long flags are kebab-case, and the flags turning a default off are `--no-*` negations (`--no-skill`,
`--no-registry`, `--no-prune`). Run `weaver <command> --help` for the options of a command.

## Documentation

- [CLI reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/cli.md) – every command, its arguments and its options
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
