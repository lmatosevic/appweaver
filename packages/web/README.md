<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The HTTP server of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/web" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/web.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/web.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/web" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/web.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/web.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/web` is the HTTP module of [Appweaver](https://github.com/lmatosevic/appweaver), built on
[Fastify](https://fastify.dev). It turns the models of `@appweaver/data` into a REST API and serves the custom routes
of the application:

- **Server**: the `HttpServer` lifecycle service, Swagger, `registerRoute`, `registerPlugin` and `registerModel`
- **Resource routes**: `createRoutes` with the CRUD (`PATCH` updating the given fields, `PUT` replacing the
  resource), bulk, query, aggregate, export, file and time series routes of a model, and their response cache
- **Security**: JWT, API key, HTTP Basic and OAuth2 authentication, 2FA by email, SMS or an authenticator app (TOTP),
  email and phone verification, password reset, reCAPTCHA and Cloudflare Turnstile
- **Errors**: RFC 9457 problem details for every framework and application error code

It is a module enabled by installing it, and requires `@appweaver/data`. An application without a server does not
install it, or leaves it out with `app.modulesDisabled: ["@appweaver/web"]`.

## Installation

```sh
npm install @appweaver/web @appweaver/data
```

A project created with `@appweaver/create` has it by default (`weaver module add web` otherwise), with the server
config, the `User` auth resource and its admin seeder.

## Usage

The routes of a model, each with its access and cache:

```ts
// src/resources/post/routes.ts
import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Post',
  actions: ['find', 'query', 'create', 'update', 'replace'], // no delete route
  find: { roles: ['Admin', 'User'] },
  query: { public: true, cache: { ttl: 5000 } },
  create: { permissions: ['post:create'] }
});
```

A custom route is a Fastify route, its schemas written with TypeBox:

```ts
// src/features/index.ts, loaded when the application starts
import { registerRoute, Router } from '@appweaver/web';
import { Type } from 'typebox';

registerRoute(
  async function (router: Router) {
    router.get('/status', {
      schema: {
        summary: 'The status of the service',
        response: { 200: Type.Object({ message: Type.String() }) }
      },
      handler: async () => ({ message: 'Hello, world!' })
    });
  },
  { public: true, cache: { ttl: 15000 } }
);
```

The server listens on `server.host` and `server.port` (`SERVER_PORT`), and serves the OpenAPI document of every
route, which `weaver openapi` exports and [`@appweaver/client`](https://www.npmjs.com/package/@appweaver/client)
generates a typed client from.

## Documentation

- [Resources reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/resources.md) – the models, the services, the routes and the policies
- [Security reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/security.md) – the authentication, the account routes, 2FA and the bot checks
- [Errors reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/errors.md) – the error codes and their problem details
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
