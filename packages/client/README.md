<p align="center">
  <a href="https://appweaver.co" target="_blank"><img src="https://raw.githubusercontent.com/lmatosevic/appweaver/refs/heads/main/resources/appweaver-logo.svg" width="460" alt="Appweaver Logo" /></a>
</p>

<p align="center">
  The type-safe API client and its generator of Appweaver, the AI-first <a href="https://nodejs.org" target="_blank">Node.js</a> framework for backends built with agents.
</p>

<p align="center">
<a href="https://www.npmjs.com/package/@appweaver/client" target="_blank"><img src="https://img.shields.io/npm/v/@appweaver/client.svg" alt="NPM Version" /></a>
<a href="https://github.com/lmatosevic/appweaver/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@appweaver/client.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/package/@appweaver/client" target="_blank"><img src="https://img.shields.io/npm/dw/@appweaver/client.svg" alt="NPM Downloads" /></a>
<a href="https://github.com/lmatosevic/appweaver/actions/workflows/ci.yml?query=branch%3Amain" target="_blank"><img src="https://img.shields.io/github/actions/workflow/status/lmatosevic/appweaver/ci.yml?branch=main&label=CI" alt="CI Status" /></a>
<a href="https://codecov.io/gh/lmatosevic/appweaver" target="_blank"><img src="https://codecov.io/gh/lmatosevic/appweaver/graph/badge.svg" alt="Test Coverage" /></a>
<a href="https://nodejs.org" target="_blank"><img src="https://img.shields.io/node/v/@appweaver/client.svg" alt="Node Version" /></a>
</p>

## Description

`@appweaver/client` is the type-safe API client of [Appweaver](https://github.com/lmatosevic/appweaver) and its
generator, for the browser, Node and Bun. It is generated from the OpenAPI document of an API, so every request, its
response and its errors are typed by the models of the server:

- **Generator**: the `weaver-client` binary reads an OpenAPI v3 schema (JSON or YAML, from a file or a URL) and emits
  the TypeScript types and a client class with a typed module per resource, plus the auth, account, two-factor,
  payments, health, files and realtime modules.
- **Runtime**: the `FetchClient` base class (and `AngularClient` from `@appweaver/client/angular`) with JWT Bearer,
  API key, and HTTP Basic authentication, refresh tokens, timeouts, and middleware.
- **React**: with `--framework react`, the provider, the hooks and the typed query and mutation options of the client
  for TanStack Query, from `@appweaver/client/react`.

## Installation

```sh
npm install @appweaver/client
```

It is installed in the project calling the API (a web or mobile application, another service), not in the Appweaver
application itself.

## Usage

Export the OpenAPI document of the API, then generate the client from it:

```sh
weaver openapi --output-path ./openapi.json
weaver-client generate ./openapi.json --output-path ./src/generated/client.ts
```

The command writes the client and its types into the one file (`client.ts`). `--types-path` writes the types into a
file of their own, which the client re-exports, `--framework angular` or `react` generates the client of the
framework, and `--no-comments` leaves the descriptions of the schema, kept as doc comments by default, out of the
types.

```ts
import { createClient, isApiError, ErrorCode } from './src/generated/client';

const client = createClient({
  baseUrl: 'http://localhost:5000',
  auth: { apiKey: 'myApiKey' } // or { jwt: token }, { jwt: async () => getToken() }
});

const posts = await client.post.query({
  filter: { published: true },
  sort: '-createdAt'
});

try {
  await client.post.find(999);
} catch (err) {
  if (isApiError(err) && err.is(ErrorCode.ResourceNotFound)) {
    // ...
  }
}

// Any route by its path, resolving to the data, the typed error and the response
const { data, error, response } = await client.sendRequestRaw('get', '/api/posts/{id}', {
  params: { path: { id: 1 } }
});
```

With `--framework react`, the operations of the client are the options of the TanStack Query hooks:

```tsx
import { useQuery } from '@tanstack/react-query';
import { useApi } from './generated/client';

function Post({ id }: { id: number }) {
  const api = useApi();
  const post = useQuery(api.post.find.queryOptions(id));

  return <h1>{post.data?.title}</h1>;
}
```

## Documentation

- [Client reference](https://github.com/lmatosevic/appweaver/blob/main/skill/references/client.md) – every generator option, the module clients, the frameworks and the error handling
- [Appweaver README](https://github.com/lmatosevic/appweaver#readme) – getting started, configuration, and the overview of every package
- [Agent skill](https://github.com/lmatosevic/appweaver/blob/main/skill/SKILL.md) – the complete framework reference shipped to every scaffolded project

## License

Appweaver is [MIT licensed](LICENSE).
