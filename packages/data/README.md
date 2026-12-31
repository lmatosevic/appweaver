<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The data layer of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/data" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/data.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/data.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/data" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/data.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/data.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/data` is the database module of [Appweaver](https://github.com/lmatosevic/appweaver), built on
[Prisma](https://prisma.io). A model declared once gives its database table, its TypeScript types, its validation
schemas and a service to read and write it:

- **Resources**: `createModel`, `createService` and `createPolicy`, the resource services with filtering, sorting,
  cursor pagination, aggregation and CSV export, and the transactions
- **Auth data model**: `createAuthModel`, `createAuthService`, roles, permissions, API keys, one-time tokens,
  connected accounts, the two-factor methods and recovery codes, and password hashing
- **Files**: `FileService` with the File model, storing the files in any `Storage` provider
- **Seeders**: `createSeeder`
- **Security stores**: the `database` stores of the one-time tokens and of the refresh token sessions
- **Time series**: the `database` and `timescale` (TimescaleDB hypertables) stores of the `series` fields of the
  models, written to `<Model>Series` tables with their retention

It is a module enabled by installing it. The framework models reach only the applications using them: the auth tables
with an auth model, File with a model declaring `files`, Seeder with a seeders directory, and the series tables with a
model declaring `series`.

## Installation

```sh
npm install @appweaver/data @prisma/client prisma @prisma/adapter-pg  # the driver adapter of your database
```

A project created with `@appweaver/create` has it by default (`weaver module add data --database postgresql`
otherwise).

The client connects through the Prisma driver adapter of the database: `@prisma/adapter-pg` (PostgreSQL),
`@prisma/adapter-mariadb` (MySQL / MariaDB), `@prisma/adapter-better-sqlite3` (SQLite, `@prisma/adapter-libsql` on Bun)
or `@prisma/adapter-mssql` (SQL Server). `prisma` is a dependency, since `weaver migrate` runs it in production.

## Usage

A resource is a directory of `src/resources/`, loaded when the application starts. Only the model is required:

```ts
// src/resources/post/model.ts
import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Post',
  scalars: {
    title: { type: 'string', minLength: 1, maxLength: 200 },
    body: { type: 'string' },
    published: { type: 'boolean', default: false }
  },
  relations: {
    author: { model: 'User', type: 'manyToOne', mappedBy: 'posts', required: false }
  }
});
```

```ts
// src/resources/post/service.ts: the business logic and the lifecycle hooks
import { createService } from '@appweaver/data';

export default createService({
  modelName: 'Post',
  afterCreate: (post) => console.log('created:', post.id)
});
```

```ts
// src/resources/post/policy.ts: the rows a user reads, `null` for an unauthenticated request
import { createPolicy } from '@appweaver/data';

export default createPolicy({
  modelName: 'Post',
  readRestrictions: (user) => (user ? { author: { id: user.id } } : { published: true })
});
```

After changing a model, generate the types and the Prisma schema, then create and apply the migration:

```sh
weaver generate
weaver migration new add_posts
weaver migrate
```

`weaver resource new post` creates these files, with the routes of
[`@appweaver/web`](https://www.npmjs.com/package/@appweaver/web).

## Documentation

- [Resources reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/resources.md) – the models, the services, the routes and the policies
- [Database reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/database.md) – the Prisma client, the transactions, the schema and the migrations
- [Storage reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/storage.md) – the file fields and `FileService`
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
