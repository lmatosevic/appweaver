# Client

`@appweaver/client` is a type-safe HTTP client generator and runtime library for consuming Appweaver APIs. It has two
distinct parts:

- **`weaver-client` CLI** — reads an OpenAPI v3 schema and emits TypeScript types and a typed client class.
- **Runtime library** — provides `FetchClient` and a set of module clients used directly in application code.

---

## Module formats (ESM & CommonJS)

The package ships **both** an ESM and a CommonJS build, selected automatically via the `exports` map — no configuration
needed. Both import styles work for the main entry and the `/angular` and `/react` subpaths:

```ts
// ESM (tree-shakable — preferred for bundlers like Angular/Vite/webpack prod builds)
import { FetchClient, ClientError } from '@appweaver/client';
import { AngularClient } from '@appweaver/client/angular';
import { createReactClient } from '@appweaver/client/react';

// CommonJS (e.g. plain Node scripts without a build step)
const { FetchClient, ClientError } = require('@appweaver/client');
const { AngularClient } = require('@appweaver/client/angular');
```

---

## `weaver-client` CLI

```
weaver-client <command>
```

| Command     | Alias | Description                                     |
| ----------- | ----- | ----------------------------------------------- |
| `generate`  | `g`   | Generate TypeScript types and/or a client class |
| `--version` | `-v`  | Output package version                          |
| `--help`    | `-h`  | Output usage information                        |

---

### `weaver-client generate`

```
weaver-client generate|g <schema-path> [options]
```

Reads an OpenAPI v3 schema and generates TypeScript types and a typed client class.

**Arguments:**

| Argument        | Description                                                                                                                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<schema-path>` | Path to the OpenAPI schema. Accepts a relative or absolute file path (including a Windows drive path such as `C:\api\openapi.json`) or a URL (`http://`, `https://`, `file://`). JSON and YAML formats are both supported. |

**Options:**

| Option                     | Description                                                                                   | Default                   |
| -------------------------- | --------------------------------------------------------------------------------------------- | ------------------------- |
| `--types-only`             | Generate TypeScript types only, skip client class generation                                  | `false`                   |
| `--client-only`            | Generate client class only, importing the types of `--types-path` (required with it)          | `false`                   |
| `-o, --output-path <path>` | Output path of the client and its types, written into one file                                | `./generated/client.ts`   |
| `--types-path <path>`      | Output path of the types, written into a file of their own the client imports                 | same as `--output-path`   |
| `--client-name <name>`     | Custom name for the generated client class                                                    | derived from schema title |
| `--framework <framework>`  | Framework for the generated client class (`fetch`, `angular` or `react`)                      | `fetch`                   |
| `--no-types`               | Generate an untyped client class, without the TypeScript types                                | typed                     |
| `--no-comments`            | Generate the types without the descriptions and the constraints of the schema as doc comments | with comments             |

**Generation process:**

1. Reads and parses the schema (JSON or YAML, local or remote).
2. Generates TypeScript types from an OpenAPI 3.0 or 3.1 schema in one file (a reference to another file fails, so
   bundle such a schema first). They keep the descriptions of the schema and JSDoc validation tags (`@minLength`,
   `@maxLength`, `@minimum`, `@maximum`, `@pattern`, `@format`) as doc comments, so an editor shows what a field or a
   route expects; `--no-comments` leaves them out for a smaller file. A `discriminator` generates the plain union of
   its schemas.
3. Deduplicates union types and extracts inline schemas to named exported types, including the ones carrying a
   description (i.e. `PostQuerySort`).
4. Hoists the schemas the document repeats inline into a shared definition each, so the generated types declare them
   once and reference them everywhere else. This covers the enums (every sortable field of every resource shares one
   `SortDirection` rather than declaring an `asc | desc` enum of its own) and the value a filterable field accepts
   (`QueryFilterValue`, built from the plain `QueryFilterScalar`), while every property keeps its own description.
5. Emits every enum as a constant object plus a type alias of its values, so both the member (`SortDirection.asc`) and
   the plain literal (`'asc'`) are accepted wherever the enum is used. When the types are written to a declaration file
   (`.d.ts`), the constant is declared rather than initialized, since such a file carries no runtime values.
6. Types every route of the API in `paths`, in a compact form: the members typed `never` are left out, a response of
   one media type is written with a helper (`JsonResponse<T>`, `ProblemResponse<Code>`, `ContentResponse<Media, T>`,
   `EmptyResponse`), and the error responses the operations share are declared once (`ErrorResponses1`, ...), so
   `sendRequest`, `sendRequestRaw`, `RouteErrorCode` and `isRouteError` type every route by its path. The routes are
   then classified into route groups (resources, auth, account, health, files, and custom) for the client class.
7. Derives the types of a resource that equal another one instead of declaring them again: `Replace` and
   `RelationCreate` as `Create`, `Update` as `Partial<Create>`, `Multiple` as `Single` or `Omit<Single, ...>`, and
   `ExportRequest` as `Pick<QueryRequest, 'filter' | 'sort'>`.
8. Emits a typed client class extending `FetchClient<Paths>` with a property for each route group. A resource lists its
   omitted operations, or its used ones (`{ only: [...] }`) when shorter, and the operations its model cannot have
   (files, time series) are left out by the types of the library.
9. Formats all output with Prettier.
10. Writes the client and the types into the one file of `--output-path`, under an autogenerated header comment. With
    `--types-path`, the types are written into that file instead, which the client imports and re-exports.

**Examples:**

```bash
# Generate the client and its types from a local OpenAPI file, into one file
weaver-client generate ./openapi.json --output-path ./src/generated/client.ts

# Generate them without the doc comments of the schema
weaver-client generate ./openapi.json -o ./src/generated/client.ts --no-comments

# Generate the client and its types into two files (client.ts and client.types.ts)
weaver-client generate ./openapi.json -o ./src/generated/client.ts --types-path ./src/generated/client.types.ts

# Generate types + client from a running server
weaver-client generate http://localhost:3000/openapi.json --output-path ./src/generated/client.ts

# Generate types only
weaver-client generate ./openapi.json --types-only --output-path ./src/types/api.ts

# Generate client class only, importing the types generated before
weaver-client generate ./openapi.json --client-only --output-path ./src/client.ts --types-path ./src/types/api.ts

# Generate client class without TypeScript types
weaver-client generate ./openapi.json --no-types --output-path ./src/client.ts

# Separate output files with a custom class name
weaver-client generate ./openapi.json \
  --output-path ./src/client.ts \
  --types-path ./src/types/api.ts \
  --client-name CmsApiClient
```

---

## Typical end-to-end workflow

The specification comes from [`weaver openapi`](./cli.md#weaver-openapi) of the API project:

```bash
# 1. Export the OpenAPI spec from the running Appweaver API
weaver openapi --output-path ./openapi.json

# 2. Generate the typed client
weaver-client generate ./openapi.json --output-path ./generated/client.ts

# 3. Use the generated client in application code
import { createClient } from './generated/client';

const client = createClient({ baseUrl: 'http://localhost:3000', auth: { jwt: 'token' } });
const users = await client.user.query({ filter: { enabled: true } });
```

---

## Generated output

Running `weaver-client generate` produces the client and its types in one file by default (`client.ts`). With
`--types-path`, the types are written into a file of their own (i.e. `client.types.ts`), which the client imports as
`Type` and re-exports. Either way, every type is imported from the client.

### Types

Contains all TypeScript interfaces and type aliases derived from the OpenAPI schema. The key export is the `paths`
type used to parameterise `FetchClient`, holding every route of the API: its parameters, its request body, and its
responses, the error ones narrowed to the error codes the route documents. Module-level types (`AuthModuleType`, `AccountModuleType`, `HealthModuleType`, per-resource
`*ResourceModuleType`, holding only the kinds of types the resource has) are also exported and consumed by the client
class.

Every schema definition becomes an exported type named after it, so the request and response shapes can be referenced
directly. The per-resource module type holds the same types under the keys the `ResourceClient` methods use:

```ts
import { PostQuerySort, SortDirection } from './generated/client';

const sort: PostQuerySort = {
  createdAt: SortDirection.desc,
  title: SortDirection.asc
};
const posts = await client.post.query({ sort, page: 1, size: 20 });
```

The routes of `paths` are written with the helpers the file declares, so each one takes a few lines:

```ts
export type paths = {
  '/api/users/{id}': {
    get: {
      parameters: { path: { id: number } };
      responses: { 200: JsonResponse<UserSingle> } & ErrorResponses4;
    };
    patch: {
      parameters: { path: { id: number } };
      requestBody: { content: { 'application/json': UserUpdate } };
      responses: { 200: JsonResponse<UserSingle> } & ErrorResponses5;
    };
    // ...
  };
};

export type ErrorResponses4 = {
  400: components['responses']['BadRequestError_a06dd6'];
  404: components['responses']['ResourceNotFoundError'];
  // ...
};
```

| Helper                      | Type of                                                                          |
| --------------------------- | -------------------------------------------------------------------------------- |
| `JsonResponse<T>`           | A response with a JSON body                                                      |
| `ProblemResponse<Code>`     | An error response, its `ProblemDetails` narrowed to the error codes of the route |
| `ContentResponse<Media, T>` | A response of another media type, i.e. `ContentResponse<'text/csv', string>`     |
| `EmptyResponse`             | A response without a body, i.e. the redirect of an OAuth2 sign-in                |
| `ErrorResponses<N>`         | A set of error responses two operations or more share, by status                 |

A helper takes another name (`JsonResponse_`) in an API declaring a schema of its name.

Enums are generated as a constant object together with a type alias of its values, so the members and the raw literals
are interchangeable and no import is needed for the literal form:

```ts
export const SortDirection = { asc: 'asc', desc: 'desc' } as const;
export type SortDirection = (typeof SortDirection)[keyof typeof SortDirection];

// Both are valid and equally type safe
const byMember: PostQuerySort = { createdAt: SortDirection.desc };
const byLiteral: PostQuerySort = { createdAt: 'desc' };
```

The value a filterable field accepts is declared once as well, rather than being spelled out again for every field of
every resource. A scalar field references `QueryFilterValue`, and a relation field adds the filter of the related
resource to the plain values it accepts:

```ts
export type QueryFilterScalar = string | number | boolean | null;
export type QueryFilterValue =
  | QueryFilterScalar
  | QueryFilterScalar[]
  | QueryCondition;

export type PostQueryFilter = {
  /** @description Filter by the title field */
  title?: QueryFilterValue;
  /** @description Filter by the author relation, matching an id, a list of ids, or a nested User filter */
  author?:
    | QueryFilterScalar
    | QueryFilterScalar[]
    | UserQueryFilter
    | UserQueryFilter[];
  // ...
};
```

### Client class

The client of a types file (`--types-path ./generated/client.types.ts`) refers to its types as `Type.<name>`. In a
single file it refers to them by their name alone (`FetchClient<paths>`), and has no import of them.

```ts
// Generated by Appweaver. Please do not edit this file manually.

import { type ClientConfig, FetchClient } from '@appweaver/client';
import * as Type from './client.types';

export * from './client.types';

export class CMSAPIClient extends FetchClient<Type.paths> {
  public auth = this.authClient<Type.AuthModuleType>('/auth');

  public account = this.accountClient<Type.AccountModuleType>('/auth/account');

  public health = this.healthClient<Type.HealthModuleType>('/health');

  public files = this.filesClient('/files');

  // Only for an API with the routes of @appweaver/payments
  public payments = this.paymentsClient<Type.PaymentsModuleType>('/api');

  // Resource with some operations excluded (compile-time Omit)
  public apiKey = this.resourceClient<
    Type.ApiKeyResourceModuleType,
    ['aggregate', 'export']
  >('/api/api-keys');

  // Resource with only a few operations, listed instead of the omitted ones
  public role = this.resourceClient<
    Type.RoleResourceModuleType,
    { only: ['find', 'query'] }
  >('/api/roles');

  public post = this.resourceClient<Type.PostResourceModuleType, ['delete']>(
    '/api/posts'
  );

  public user = this.resourceClient<Type.UserResourceModuleType>('/api/users');

  // Custom routes that don't match a standard module
  public info = this.customRequest('get', '/api/');
  public postApiPublishPosts = this.customRequest('post', '/api/publish-posts');
}

export function createClient(config: ClientConfig): CMSAPIClient {
  return new CMSAPIClient(config);
}
```

The generated second type argument to `resourceClient` (e.g., `['aggregate', 'export']`, or `{ only: ['find', 'query'] }`)
removes the omitted methods from the returned `ResourceClient` at the TypeScript level, preventing accidental calls to
operations not exposed by the API. The file and time series methods of a resource whose module type has no `files` or
`seriesQuery` are removed without being listed.

When a `query` or `aggregate` route is GET-only, the generator passes `{ query: 'get' }` (or `aggregate`), and the
client sends the request as query parameters. With both methods available, it uses POST.

```ts
tag = this.resourceClient<Type.TagResourceModuleType>('/api/tags', {
  query: 'get'
});
```

### Angular client (`--framework angular`)

Passing `--framework angular` generates a client class extending `AngularClient` instead of `FetchClient`. The generated
class is constructed with Angular's `HttpClient` and all its methods return RxJS `Observable`s instead of
`Promise`s:

```ts
import { ClientConfig, ClientError } from '@appweaver/client';
import { AngularClient } from '@appweaver/client/angular';
import { HttpClient } from '@angular/common/http';

// In an Angular service or provider:
const client = new CMSAPIClient(httpClient, {
  baseUrl: 'http://localhost:3000'
});
client.user.query({ filter: { enabled: true } }).subscribe((users) => {});
```

The [raw operations](#raw-responses-raw) of a resource and of every other module client return observables too,
emitting `{ data, error, response }` (`client.user.raw.find(1).subscribe(({ data, response }) => {})`).

An error response reaches the `error` callback as a `ClientError`, as with `FetchClient`, not as Angular's
`HttpErrorResponse`. Only a network error (status 0) is passed on as the `HttpErrorResponse` itself:

```ts
client.user.find(123).subscribe({
  error: (err) => {
    if (isApiError(err) && err.is(ErrorCode.ResourceNotFound)) {
      // the user does not exist
    }
  }
});
```

**Important:** `AngularClient` is only available from the `@appweaver/client/angular` subpath — it is not exported from
the main `@appweaver/client` entry point. This keeps `rxjs` completely out of the module graph (runtime and types) for
`FetchClient` users. `rxjs` is an **optional peer dependency**: Angular projects already have it installed, while
fetch-only projects do not need it at all.

### React client (`--framework react`)

Passing `--framework react` generates the same `FetchClient` class and `createClient` as `fetch`, plus the bindings of
the client for [TanStack Query](https://tanstack.com/query) v5: a provider, two hooks, and the factories of the options
`useQuery`, `useInfiniteQuery` and `useMutation` take, typed by the operations of the client.

```ts
// Generated, at the end of the client
export const customQueries = ['getApiStats'] as const;

export const { ClientProvider, useClient, useApi, createApi } =
  createReactClient(createClient, { queries: customQueries });
```

`react` (18 or 19) and `@tanstack/react-query` (5.89 or newer) are **optional peer dependencies**, used by the
`@appweaver/client/react` subpath only:

```sh
npm install @appweaver/client @tanstack/react-query
```

Render the `ClientProvider` beside the `QueryClientProvider`, with the `config` of the client it creates (read once, on
the first render) or with a `client` created elsewhere:

```tsx
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ClientProvider } from './generated/client';

const queryClient = new QueryClient();

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ClientProvider config={{ baseUrl: 'http://localhost:3000', auth: { jwt: getToken } }}>
        <Posts />
      </ClientProvider>
    </QueryClientProvider>
  );
}
```

`useApi()` returns the operations of every module client and every custom route under the names of the client
(`api.post.find`, `api.auth.me`, `api.getApiStats`). `useClient()` returns the client itself, for a call outside a
query (`useClient().realtime`, `useClient().files.public(name)`).

- **Reading operations** offer `queryOptions(...args)`, `queryKey(...args)` and `pathKey()`: the `find`, `query`,
  `aggregate`, `fileVersions`, `querySeries` and `queryManySeries` of a resource, `auth.me`, `twoFactor.listMethods`,
  `twoFactor.listDevices`, `health.check`, `health.live`, `health.ready`, `health.metrics`, and the `GET` custom routes
  (`customQueries`).
- **The `query` of a resource** offers `infiniteQueryOptions(...args)` and `infiniteQueryKey(...args)` too.
- **Every other operation and custom route** offers `mutationOptions(options?)` and `mutationKey()`.
- **A module client** (`api.post`) offers `pathKey()`, the key of all of its queries.

**Queries.** `queryOptions` takes the arguments of the operation and returns the options of its query, for `useQuery`,
`useSuspenseQuery`, `useQueries` and the methods of the `QueryClient`. Spread them to add options. The request of a
query is aborted with it (when its component unmounts, or its key changes).

```tsx
import { useQuery } from '@tanstack/react-query';
import { isApiError, ErrorCode, useApi } from './generated/client';

function Post({ id }: { id: number }) {
  const api = useApi();
  const post = useQuery(api.post.find.queryOptions(id)); // post.data: Post | undefined
  const titles = useQuery({
    ...api.post.query.queryOptions({ filter: { published: true }, size: 20 }),
    select: (page) => page.items.map((item) => item.title),
    staleTime: 60_000
  });

  // The error of a query is an `Error`: a `ClientError` for an error response, anything else for a network failure
  if (isApiError(post.error) && post.error.is(ErrorCode.ResourceNotFound)) {
    return <p>Not found</p>;
  }
  return <h1>{post.data?.title}</h1>;
}
```

A key is the name of the module client, the name of the operation and the arguments of the call
(`['post', 'find', 1]`), so a `pathKey()` matches every query below it. `queryKey(...args)` types the data of the cache:

```ts
const queryClient = useQueryClient();
const cached = queryClient.getQueryData(api.post.find.queryKey(1)); // Post | undefined
queryClient.invalidateQueries({ queryKey: api.post.pathKey() }); // every query of the posts
queryClient.invalidateQueries({ queryKey: api.post.query.pathKey() }); // their lists only
```

**Infinite queries.** The `query` of a resource pages by cursor: every page after the first one is requested with the
`nextCursor` (or the `prevCursor`) of the page before it.

```tsx
const posts = useInfiniteQuery(
  api.post.query.infiniteQueryOptions({ sort: '-createdAt', size: 20 })
);
const items = posts.data?.pages.flatMap((page) => page.items) ?? [];
// posts.fetchNextPage(), posts.hasNextPage
```

**Mutations.** The variables of a mutation are the arguments of its operation, as an array, none for an operation
without required arguments. Once it succeeds and its `onSuccess` has run, a mutation invalidates queries, without
waiting for them to be fetched again:

| Mutation                                                                   | Invalidates by default                                               |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| An operation of a module client (`api.post.create`)                        | Every query of that module client (`api.post`)                       |
| `auth.login`, `auth.exchangeToken`, `twoFactor.verify`                     | Every query of the client, the signed-in user having changed         |
| `auth.logout`                                                              | Every query of the client, reset: the data of the user is dropped    |
| A custom route, a download (`export`, `files.public`, `files.protected`)   | Nothing                                                              |

"Every query of the client" is every query of the `QueryClient`, unless the bindings have a `keyPrefix` (see below).

```tsx
const create = useMutation(api.post.create.mutationOptions());
create.mutate([{ title: 'Hello' }]);

const update = useMutation(
  api.post.update.mutationOptions({
    onSuccess: (post) => toast(`Saved ${post.title}`)
  })
);
update.mutate([{ id: 1, title: 'Updated' }]);

// The token is stored by `onSuccess` before the queries are fetched again with it
const login = useMutation(
  api.auth.login.mutationOptions({
    onSuccess: (auth) => saveToken(auth.accessToken)
  })
);
login.mutate([{ username, password }]);

const logout = useMutation(api.auth.logout.mutationOptions({ onSuccess: clearToken }));
logout.mutate();

// Other queries instead, or none
api.publishPosts.mutationOptions({ invalidate: [api.post.pathKey()] });
api.post.create.mutationOptions({ invalidate: false });
```

Pass the callbacks (`onSuccess`, `onError`, `onMutate`, ...) and the other options of `useMutation` to
`mutationOptions`, never by spreading them over its result: a spread `onSuccess` replaces the one invalidating the
queries. The mutation waits for an `onSuccess` returning a promise, then invalidates.

**Outside the components.** `createApi(client)` returns the same factories for a client, in a route loader or for
prefetching on the server. It returns the same object for the same client.

```ts
const client = createClient({ baseUrl });
const api = createApi(client);
await queryClient.prefetchQuery(api.post.find.queryOptions(id));
```

In a framework with React Server Components (Next.js), the generated client is imported by server and client modules
alike. A server component calls `createClient` and `createApi`, i.e. to prefetch the queries a client component reads
with the same options, while the `ClientProvider` and the hooks belong to a client module (`'use client'`) and fail
with that instruction in a server component:

```tsx
// app/providers.tsx
'use client';

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <ClientProvider config={{ baseUrl }}>{children}</ClientProvider>
    </QueryClientProvider>
  );
}

// app/page.tsx, a server component
export default async function Page() {
  const queryClient = new QueryClient();
  const api = createApi(createClient({ baseUrl }));
  await queryClient.prefetchQuery(api.post.query.queryOptions({ size: 20 }));
  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <Posts /> {/* a client component: useSuspenseQuery(api.post.query.queryOptions({ size: 20 })) */}
    </HydrationBoundary>
  );
}
```

**Several APIs.** The keys of two clients sharing a `QueryClient` are kept apart with a `keyPrefix`, in bindings created
beside the generated ones (`['cms', 'post', 'find', 1]`):

```ts
import { createReactClient } from '@appweaver/client/react';
import { createClient, customQueries } from './generated/client';

export const { ClientProvider, useClient, useApi, createApi } =
  createReactClient(createClient, { queries: customQueries, keyPrefix: 'cms' });
```

`createQueryApi(client, { queries, keyPrefix })` of `@appweaver/client/react` creates the factories for any client
extending `FetchClient`, without the provider and the hooks.

---

## Runtime library

### `ClientConfig`

```ts
type ClientConfig = {
  baseUrl: string; // Base URL prepended to every request path
  timeout?: number; // Request timeout in milliseconds
  middlewares?: Middleware[]; // Hooks into every request
  auth?: AuthConfig; // Authentication strategy
  fetch?: FetchHandler; // Custom fetch implementation
  traceparent?: () => string | undefined; // W3C trace context sent with every request and realtime action
  realtime?: RealtimeClientOptions; // Options of client.realtime
};
```

### Authentication

Exactly one authentication strategy may be provided via `auth`. Each strategy accepts a static value, a typed config
object, or an async function that receives the outgoing `Request` and returns the auth value dynamically.

```ts
// JWT Bearer — plain token string
let client = createClient({
  baseUrl: 'https://api.example.com',
  auth: { jwt: 'my-access-token' }
});

// JWT Bearer — object with optional refresh token
client = createClient({
  baseUrl: 'https://api.example.com',
  auth: { jwt: { accessToken: 'access', refreshToken: 'refresh' } }
});

// JWT Bearer — dynamic async function
client = createClient({
  baseUrl: 'https://api.example.com',
  auth: { jwt: async (req) => await tokenStore.getToken() }
});

// API Key — plain string (uses X-Api-Key header by default)
client = createClient({
  baseUrl: 'https://api.example.com',
  auth: { apiKey: 'my-api-key' }
});

// API Key — custom header name
client = createClient({
  baseUrl: 'https://api.example.com',
  auth: { apiKey: { key: 'my-api-key', header: 'X-Custom-Key' } }
});

// HTTP Basic — plain Base64 string
client = createClient({
  baseUrl: 'https://api.example.com',
  auth: { basic: btoa('user:pass') }
});

// HTTP Basic — username/password object (auto-encodes)
client = createClient({
  baseUrl: 'https://api.example.com',
  auth: { basic: { username: 'user', password: 'pass' } }
});
```

**Cookies** (a browser, with [`security.cookies`](./security.md#cookie-sessions) enabled on the API): the tokens
stay in `HttpOnly` cookies the application never reads, so there is no token to store or to pass:

```ts
const client = createClient({
  baseUrl: 'https://api.example.com',
  auth: { cookies: true }
});

await client.auth.login({ username, password }); // sets the cookies; the tokens of the answer are empty
await client.post.create({ title: 'Hello' }); // sent with the cookies and the CSRF token
await client.auth.refresh(); // by the cookie of the refresh token
await client.auth.logout(); // removes the cookies
```

Every request is sent with `credentials: 'include'` and the `X-Auth-Cookies` header, and every changing one with the
CSRF token in `X-CSRF-Token`: the `XSRF-TOKEN` cookie, which a page on the site of the API can read, otherwise the
`X-CSRF-Token` header of the last tokens the API answered this client. After a reload of a page on another origin the
client has neither, so call `client.auth.refresh()` first, which takes no CSRF token and answers the one of the
session, or pass your own with `auth: { cookies: { csrfToken: () => store.csrfToken } }`.

### Request timeout

```ts
const client = createClient({
  baseUrl: 'https://api.example.com',
  timeout: 5000 // abort requests after 5 seconds
});
```

### Custom middlewares

A `Middleware` hooks into every request, after the built-in timeout and auth middlewares:

```ts
import { type Middleware } from '@appweaver/client';

const requestId: Middleware = {
  onRequest({ request }) {
    request.headers.set('X-Request-Id', crypto.randomUUID());
  }
};

const client = createClient({
  baseUrl: 'https://api.example.com',
  middlewares: [requestId]
});
```

| Hook         | Called                                        | May return                                                              |
| ------------ | --------------------------------------------- | ----------------------------------------------------------------------- |
| `onRequest`  | Before the request, in the order of the array | Another `Request`, or a `Response` to answer with, nothing being sent   |
| `onResponse` | With the `response`, in the reverse order     | Another `Response`                                                      |
| `onError`    | With the `error` of a request without response | A `Response` to answer with, or another `Error` to throw               |

Every hook also gets the `request`, its `schemaPath` (`/api/posts/{id}`), `params`, `id` and `options`. A hook returning
nothing changes nothing. The `middleware` option of a request adds middlewares to that request only.

The server takes a valid `X-Request-Id` as the id of the request (`requestId` of the problem details, the logs and the
audit log) and answers every request with its id in the same header.

### Trace context

`traceparent` returns the W3C trace context of the caller. It is sent as the `traceparent` header of every request
without one, and with every realtime action over the WebSocket, so the server continues the trace of the client
(see [telemetry](./telemetry.md#clients)).

```ts
import { createTraceparent } from '@appweaver/client';

// Without a tracing SDK: one trace per session, found on the server by its id
const traceparent = createTraceparent(); // 00-<trace id>-<span id>-01
const client = createClient({
  baseUrl: 'https://api.example.com',
  traceparent: () => traceparent
});
const traceId = traceparent.split('-')[1];

// With the OpenTelemetry web SDK: the context of the active span
import { context, propagation } from '@opentelemetry/api';

const traced = createClient({
  baseUrl: 'https://api.example.com',
  traceparent: () => {
    const carrier: Record<string, string> = {};
    propagation.inject(context.active(), carrier);
    return carrier.traceparent;
  }
});
```

Every traced response also carries the `traceresponse` header, `00-<trace id>-<span id>-<flags>`, readable from
`sendRequestRaw(...).response.headers`. `createTraceparent` needs the global `crypto.getRandomValues`, which React
Native gets from `react-native-get-random-values`.

---

## Module clients

### `ResourceClient`

Exposes CRUD and file operations for a single resource endpoint. The `filter` and `sort` of `query`, `aggregate` and
`export` take the syntax of [resources.md](./resources.md#query-filters).

| Method                                       | HTTP                                         | Description                                                      |
| -------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| `find(id, options?)`                         | `GET /{resource}/{id}`                       | Fetch a single record by ID                                      |
| `query(request, options?)`                   | `POST /{resource}/query`                     | Filter, sort, and paginate the collection                        |
| `aggregate(request, options?)`               | `POST /{resource}/aggregate`                 | Aggregation query (count, sum, avg, etc.)                        |
| `create(resource, options?)`                 | `POST /{resource}`                           | Create a new record                                              |
| `update(resource, options?)`                 | `PATCH /{resource}/{id}`                     | Update an existing record (`resource` must include `id`)         |
| `replace(resource, options?)`                | `PUT /{resource}/{id}`                       | Replace a whole record (`resource` must include `id`)            |
| `delete(id, options?)`                       | `DELETE /{resource}/{id}`                    | Delete a record by ID                                            |
| `export(request, options?)`                  | `POST /{resource}/export`                    | Export collection as a file; returns `FileDataResponse`          |
| `uploadFiles(id, files, options?)`           | `POST /{resource}/{id}/files`                | Upload files to a record                                         |
| `deleteFiles(id, files, options?)`           | `POST /{resource}/{id}/delete-files`         | Remove files from a record                                       |
| `fileVersions(id, name, options?)`           | `GET /{resource}/{id}/file-versions`         | List the versions of a file, newest first                        |
| `deleteFileVersions(id, versions, options?)` | `POST /{resource}/{id}/delete-file-versions` | Delete versions of files                                         |
| `bulkCreate(resources, options?)`            | `POST /{resource}/bulk`                      | Create many records (all or none)                                |
| `bulkUpdate(items, options?)`                | `PATCH /{resource}/bulk`                     | Update many `{ id, data }` items                                 |
| `bulkReplace(items, options?)`               | `PUT /{resource}/bulk`                       | Replace many `{ id, data }` items                                |
| `bulkDelete(ids, options?)`                  | `DELETE /{resource}/bulk`                    | Delete many records by ID                                        |
| `writeSeries(id, points, options?)`          | `POST /{resource}/{id}/series`               | Write time series points, `{ direct: true }` skips the queue     |
| `writeManySeries(points, options?)`          | `POST /{resource}/series`                    | Write the points of many records, each with `resourceId`         |
| `querySeries(id, query?, options?)`          | `GET /{resource}/{id}/series`                | Query the points, `fields` an array, by `bucket` and `aggregate` |
| `queryManySeries(request, options?)`         | `POST /{resource}/series/query`              | Query the points of the records of `ids` and `filter`            |
| `deleteSeries(id, range?, options?)`         | `POST /{resource}/{id}/delete-series`        | Delete the points of a `{ from, to }` range                      |

```ts
// Find a single record
const post = await client.post.find(1);

// Query with filters, sorting and pagination. The sort accepts a comma-separated
// field list ('-createdAt,id') or an object of field directions
const result = await client.post.query({
  filter: { published: true },
  sort: { author: { lastName: 'asc' }, createdAt: 'desc' },
  page: 1,
  size: 20
});

// Page by cursor instead of by offset, sending back the cursor of the response
// and skipping the count the first page already returned
const next = await client.post.query({
  filter: { published: true },
  sort: { author: { lastName: 'asc' }, createdAt: 'desc' },
  size: 20,
  cursor: result.nextCursor,
  totalCount: false
});

// Aggregate. The select holds the operators to apply per numeric or date field
const stats = await client.post.aggregate({
  select: { counter: { count: true, sum: true }, createdAt: { min: true } },
  dateField: 'createdAt'
});

// Create
const newPost = await client.post.create({ title: 'Hello', body: '...' });

// Update (id must be part of the payload, the client sends it in the path only)
const updated = await client.post.update({ id: 1, title: 'Updated' });

// Replace the whole record (omitted fields reset to their default or null)
const replaced = await client.post.replace({
  id: 1,
  title: 'Replaced',
  body: '...'
});

// Delete
const deleted = await client.post.delete(1);

// Bulk, generated only for resources enabling the routes, resolves the created records
const posts = await client.post.bulkCreate([
  { title: 'One' },
  { title: 'Two' }
]);
// A route returning no records (`returnRecords: false`) is typed by the call: { success: true, count: 2 }
const { count } = await client.post.bulkCreate<BulkResponse>([
  { title: 'One' },
  { title: 'Two' }
]);

// Export as CSV
const file = await client.post.export({ filter: { published: true } });
// file.stream — ReadableStream, file.fileName — string, file.type — string

// Upload files
const files = await client.post.uploadFiles(1, {
  cover: new File([], 'cover.jpg')
});

// Delete files
await client.post.deleteFiles(1, { cover: 'covers/a-1f2e.jpg' });

// Upload a new version of a file (with `storage.versions.enabled`)
await client.post.uploadFiles(1, {
  gallery: [{ file: newImage, replace: 'gallery/a-1f2e.png' }]
});

// List the versions, read a previous one from its URL (`?version=2`), delete the latest one
const versions = await client.post.fileVersions(1, 'gallery/a-9c8d.png');
await client.post.deleteFileVersions(1, {
  gallery: { name: 'gallery/a-9c8d.png', version: 'latest' }
});
```

#### Request options

The last argument of every operation takes the options of the request (`RequestOptions`): `headers` (a `null` removes
one), additional `params.query`, [`parseAs`](#response-parsing-parseas), `middleware`, `baseUrl`, `fetch`,
`querySerializer`, `pathSerializer`, `bodySerializer`, and the options of `fetch` (`signal`, `credentials`, ...). The
arguments of the operation win over them, so the `id` of the path and the body cannot be overridden.

```ts
const post = await client.post.find(1, {
  headers: { 'X-Tenant': 'acme' },
  params: { query: { include: 'author' } },
  signal: controller.signal
});
```

#### Raw responses (`raw`)

`client.<resource>.raw` holds the same operations, each resolving to `{ data, error, response }` (`RawResponse`)
instead of its data, and not throwing for an error response. Use it to read the status or the headers of a response,
or to handle an error inline. Exactly one of `data` and `error` is set, the `error` being the problem details of the
response. An operation the resource client leaves out is left out of `raw` too. Every other module client has a `raw`
of its own, the same way ([module raw responses](#module-raw-responses-raw)).

```ts
const { data, error, response } = await client.post.raw.find(1);

if (error) {
  console.error(response.status, error.code); // 404 'RESOURCE_NOT_FOUND'
} else {
  console.log(response.headers.get('ETag'), data.title);
}

// The export resolves its file as the data
const { data: file } = await client.post.raw.export({
  filter: { published: true }
});
```

The type arguments of an operation are not passed on: a raw bulk operation is typed as the records or their count
(`ResourceBulkResponse`), and `raw.fileVersions` as `unknown[]`.

### Module raw responses (`raw`)

`client.auth.raw`, `client.account.raw`, `client.twoFactor.raw`, `client.payments.raw`, `client.health.raw` and
`client.files.raw` hold the operations of their client, each resolving to its `RawResponse` like the
[raw operations](#raw-responses-raw) of a resource. The operations the client leaves out are left out of `raw` too.

```ts
const { data, error, response } = await client.auth.raw.login({
  username,
  password
});

if (error) {
  console.error(response.status, error.code); // 401 'AUTH_INVALID_CREDENTIALS'
} else {
  console.log(response.status, data.accessToken);
}

// A health route answering 503 resolves its status as the data, as `check()` does
const { data: health, response: checked } = await client.health.raw.check();

// A file resolves as the data, a missing one as the error
const { data: file, error: missing } =
  await client.files.raw.public('avatars/1.png');
```

To send the request of a route by its path instead, use [`sendRequestRaw`](#sendrequestraw), typed by the route.

### `AuthClient`

The routes of [security.md](./security.md#auth-routes).

| Method                              | HTTP                         | Description                                 |
| ----------------------------------- | ---------------------------- | ------------------------------------------- |
| `login(request, options?)`          | `POST /auth/login`           | Authenticate with credentials               |
| `logout(options?)`                  | `POST /auth/logout`          | Sign the user out of every session          |
| `refresh(options?)`                 | `POST /auth/refresh`         | Renew access token                          |
| `changePassword(request, options?)` | `POST /auth/change-password` | Change the authenticated user's password    |
| `exchangeToken(request, options?)`  | `POST /auth/exchange-token`  | Exchange a third-party token for app tokens |
| `me(options?)`                      | `GET /auth/me`               | Get the current user's identity             |
| `listSessions(options?)`            | `GET /auth/sessions`         | List the sessions of the user               |
| `endSession(id, options?)`          | `DELETE /auth/sessions/{id}` | End a session, `current` for this one       |
| `endOtherSessions(options?)`        | `DELETE /auth/sessions`      | End every session but this one              |

A method whose route the API does not have is left out of the generated client: `refresh` without refresh tokens
(`SECURITY_JWT_REFRESH_ENABLED=false`, whose `login` answers an empty `refreshToken`), and the three session methods
without sessions.

```ts
const session = await client.auth.login({
  email: 'user@example.com',
  password: 'secret'
});
const me = await client.auth.me();
await client.auth.logout();
```

### `AccountClient`

The routes of [security.md](./security.md#account-management) and its
[phone verification](./security.md#phone-verification).

| Method                                 | HTTP                                      | Description                        |
| -------------------------------------- | ----------------------------------------- | ---------------------------------- |
| `sendVerifyEmail(request, options?)`   | `POST /auth/account/send-verify-email`    | Send email verification link       |
| `verifyEmail(request, options?)`       | `POST /auth/account/verify-email`         | Verify email with token            |
| `verifyEmailRedirect(token, options?)` | `GET /auth/account/verify-email-redirect` | Handle redirect-based verification |
| `sendResetPassword(request, options?)` | `POST /auth/account/send-reset-password`  | Send password reset email          |
| `resetPassword(request, options?)`     | `POST /auth/account/reset-password`       | Reset password with token          |
| `sendVerifyPhone(request?, options?)`  | `POST /auth/account/send-verify-phone`    | Send a phone verification code     |
| `verifyPhone(request, options?)`       | `POST /auth/account/verify-phone`         | Verify the phone with the code     |

```ts
await client.account.sendVerifyEmail({ email: 'user@example.com' });
await client.account.verifyEmail({ token: 'abc123' });
await client.account.sendResetPassword({ email: 'user@example.com' });
await client.account.resetPassword({ token: 'abc123', password: 'newpass' });
```

### `TwoFactorClient`

The two-factor authentication, under the `/two-factor` path of the account routes (`twoFactor` of the
`x-appweaver-config.routePrefixes` of the schema), described in
[security.md](./security.md#two-factor-authentication-2fa).

| Method                                      | HTTP                                               | Description                                  |
| ------------------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| `challenge(request?, options?)`             | `POST /auth/account/two-factor/challenge`          | Send a challenge by a method, or the default |
| `verify(request, options?)`                 | `POST /auth/account/two-factor/verify`             | Verify a code, returns the token to exchange |
| `listMethods(options?)`                     | `GET /auth/account/two-factor/methods`             | List the enabled and the available methods   |
| `enableMethod(request, options?)`           | `POST /auth/account/two-factor/methods`            | Enable the email or SMS method               |
| `orderMethods(request, options?)`           | `PUT /auth/account/two-factor/methods/order`       | Order the methods, the first is the default  |
| `disableMethod(method, request?, options?)` | `DELETE /auth/account/two-factor/methods/{method}` | Disable a method, with the password          |
| `setupTotp(options?)`                       | `POST /auth/account/two-factor/totp/setup`         | Start the setup of an authenticator app      |
| `confirmTotp(request, options?)`            | `POST /auth/account/two-factor/totp/confirm`       | Confirm the setup with a code of the app     |
| `generateRecoveryCodes(request?, options?)` | `POST /auth/account/two-factor/recovery-codes`     | Generate the recovery codes, shown once      |
| `listDevices(options?)`                     | `GET /auth/account/two-factor/devices`             | List the trusted devices (`rememberDevice`)  |
| `forgetDevice(id, options?)`                | `DELETE /auth/account/two-factor/devices/{id}`     | Forget a trusted device                      |
| `forgetAllDevices(options?)`                | `DELETE /auth/account/two-factor/devices`          | Forget every trusted device                  |

```ts
const session = await client.auth.login({
  username: 'user@example.com',
  password: 'secret'
});
if (session.twoFactorMethods) {
  // The tokens of the twoFactor scope, used by the challenge and its verification only
  const { challengeId } = await client.twoFactor.challenge({ method: 'Totp' });
  const { token } = await client.twoFactor.verify({
    challengeId,
    code: '123456'
  });
  await client.auth.exchangeToken({ token });
}
```

### `PaymentsClient`

`client.payments` is generated for an API with `@appweaver/payments` and its `payments.routes.enabled`, described in
[payments.md](./payments.md#routes). The paths are under the API prefix (`/api`). An API with
`payments.subscriptions.enabled: false` has no subscription routes, so its client has none of the five subscription
methods below.

| Method                                       | HTTP                                      | Description                                                   |
| -------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------- |
| `setupPaymentMethod(request?, options?)`     | `POST /payment-methods/setup`             | Start saving a payment method, returns `{ nextAction }`       |
| `setDefaultPaymentMethod(id, options?)`      | `POST /payment-methods/{id}/default`      | Charge the subscriptions of the user to a saved method        |
| `removePaymentMethod(id, options?)`          | `DELETE /payment-methods/{id}`            | Remove a saved method, at the gateway too                     |
| `subscribe(request, options?)`               | `POST /payment-subscriptions/subscribe`   | Subscribe to a plan, returns `{ subscription, nextAction }`   |
| `subscribeCheckout(request, options?)`       | `POST /payment-subscriptions/checkout`    | Subscribe on the page of the gateway (`redirect` next action) |
| `cancelSubscription(id, request?, options?)` | `POST /payment-subscriptions/{id}/cancel` | Cancel at the end of the period, or at once (`atPeriodEnd`)   |
| `resumeSubscription(id, options?)`           | `POST /payment-subscriptions/{id}/resume` | Keep a subscription canceled with the end of its period       |
| `changePlan(id, request, options?)`          | `POST /payment-subscriptions/{id}/plan`   | Move a subscription to another plan                           |
| `portal(request?, options?)`                 | `POST /payments/portal`                   | The `url` of the billing page of the gateway                  |
| `refund(id, request?, options?)`             | `POST /payments/{id}/refund`              | Admin roles: refund a payment, returns the ledger entry       |
| `capture(id, request?, options?)`            | `POST /payments/{id}/capture`             | Admin roles: capture an authorized payment                    |
| `cancel(id, options?)`                       | `POST /payments/{id}/cancel`              | Admin roles: cancel a payment that is not paid                |
| `accept(id, options?)`                       | `POST /payments/{id}/accept`              | Admin roles: accept a payment held for an amount mismatch     |
| `sync(id, options?)`                         | `POST /payments/{id}/sync`                | Admin roles: read a payment from its gateway again            |

```ts
// Save a card: confirm the client secret with the library of the gateway (Stripe.js)
const { nextAction } = await client.payments.setupPaymentMethod();
if (nextAction.type === 'confirm') {
  const stripe = await loadStripe(nextAction.publicKey!);
  await stripe!.confirmSetup({
    elements,
    clientSecret: nextAction.clientSecret!
  });
}

const { subscription, nextAction: next } = await client.payments.subscribe({
  plan: 'pro-monthly'
});
if (next.type === 'redirect') {
  window.location.href = next.url!;
}
await client.payments.cancelSubscription(subscription.id);

const { url } = await client.payments.portal({
  returnUrl: window.location.href
});
```

- The records are read with their resource clients, `find` and `query` only: `client.payment`,
  `client.paymentMethod`, `client.paymentSubscription`, `client.paymentInvoice`, `client.paymentTransaction` and
  `client.paymentPlan`. The operations answering with a record are typed by them (`PaymentSubscriptionSingle`).
- The types of the bodies and the answers are `Payments<Name>` (`PaymentsSubscribeRequest`, `PaymentsNextAction`).
- There is no operation creating a one-time payment: the application sets its amount in a route of its own, called
  as a [custom request](#custom-request-generated).

### `HealthClient`

| Method              | HTTP                  | Description                                                                      |
| ------------------- | --------------------- | -------------------------------------------------------------------------------- |
| `check(options?)`   | `GET /health/check`   | Health check status, the body of its 503 when a check is down                    |
| `live(options?)`    | `GET /health/live`    | Liveness probe, `{ live: true }` while the process answers                       |
| `ready(options?)`   | `GET /health/ready`   | Readiness probe, `{ ready: false }` on its 503                                   |
| `metrics(options?)` | `GET /health/metrics` | The system metrics of the instance answering, with `healthCheck.metrics.enabled` |

```ts
const status = await client.health.check();

// CPU, memory, event loop, disks and the sections of the modules; `instance.id` is the key of its realtime stream
const { cpu, memory, instance } = await client.health.metrics();
client.realtime.stream(
  'health.metrics',
  { onChunk: (sample) => render(sample) },
  { key: instance.id }
);
```

`metrics` is generated only when the API has the route, and the stream with `@appweaver/realtime`, see
[system metrics](./modules.md#health-and-system-metrics).

### `FilesClient`

| Method                      | HTTP                          | Description               |
| --------------------------- | ----------------------------- | ------------------------- |
| `public(path, options?)`    | `GET /files/public/{path}`    | Download a public file    |
| `protected(path, options?)` | `GET /files/protected/{path}` | Download a protected file |

```ts
const file = await client.files.public('images/photo.jpg');
const fileData = await file.base64(); // or use file.stream to pipe output to file etc.
```

### Realtime client

`client.realtime` (`RealtimeClient`) is generated for an API with `@appweaver/realtime`, typed by the
`RealtimeModuleType` of the `x-appweaver-realtime` extension. It connects on the first subscription or action with a
ticket of the client's `auth`, over a WebSocket, or SSE where the runtime or the server has none (SSE reopens its stream
on a change of the subscriptions, and sends the actions over HTTP). It reconnects with its subscriptions after a lost
connection or a failed attempt, with a backoff randomized from its half to itself, at once on an expired token (`4401`),
and within a random part of `reconnectDelay` on a server restarting (`1012`, a rolling update), resuming the streams
of its calls on the new instance.

| Method                                                | Description                                                                                                                                                    |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subscribe(channel, handler, params?)`                | `handler(payload, { eventId, channel })`; returns `{ id, ready, unsubscribe }`                                                                                 |
| `on(model, handler, { action?, filter? })`            | Resource events, `handler({ model, action, current, previous? })`                                                                                              |
| `observe(channel, params?)`                           | An observable of the payloads, for `from(...)` of RxJS                                                                                                         |
| `send(action, payload)` / `emit(...)`                 | Calls an action, resolving to its result / fire-and-forget                                                                                                     |
| `call(action, payload, { input? })`                   | Calls a streaming action: an async iterable of its chunks, with `result`, `stream`, `onChunk(listener)`, `cancel()` and `input` (`write(chunk)`, `end()`)      |
| `stream(name, handlers, { key?, params? })`           | Subscribes to the streams of a key, `handlers`: `onStart(info)`, `onChunk(chunk, { streamId, seq, gap, sync })`, `onEnd(result, info)`, `onError(error, info)` |
| `connect()`, `disconnect()`, `reconnect()`            | Opens, closes (keeping the subscriptions), or reopens with a new ticket, i.e. after a login                                                                    |
| `onStateChange(listener)`, `onError(...)`             | `idle`, `connecting`, `open`, `reconnecting`; the errors answering no subscription or action                                                                   |
| `state`, `connectionId`, `transport`, `authenticated` | The state of the connection, and whether it is of a user                                                                                                       |

`subscription.ready` rejects with the `ClientError` of a refused subscription, which a reconnection does not renew.

The chunks of a `binary` stream are `Uint8Array`s. Over the WebSocket, a call and a stream subscription resume after a
reconnection from the last chunk received, without duplicates; over SSE, a call is the response of an HTTP request,
failing with the connection. `call.result` rejects with the error of the stream, or once cancelled (`cancel()`, or
leaving a `for await` early), which ends the iteration instead of throwing in it.

An action with an input receives the chunks of `call.input.write(chunk)` (resolving once sent, waiting for the
credits of the server) and `call.input.end()`, or of an `AsyncIterable` or a `ReadableStream` given as
`{ input }`, ended with it and cancelling the call when it fails. A `Uint8Array` is sent as a binary message, any other
chunk as JSON; keep a chunk under the `realtime.maxMessageSize` of the server. An input needs the WebSocket, fails the
call over SSE, and fails it when the connection is lost before the input ended.

```ts
const recorder = new MediaRecorder(
  await navigator.mediaDevices.getUserMedia({ audio: true })
);
const call = client.realtime.call('voice.transcribe', { language: 'en' });
recorder.ondataavailable = async (event) =>
  call.input.write(new Uint8Array(await event.data.arrayBuffer()));
recorder.onstop = () => call.input.end();
recorder.start(250);
for await (const text of call) showCaption(text);
```

```ts
const call = client.realtime.call('assistant.prompt', { prompt: 'Hello' });
call.onChunk((token) => render(token));
try {
  const { stopReason } = await call.result;
} catch (e) {
  // ClientError of the stream, or of the cancellation
}
```

```ts
type RealtimeClientOptions = {
  transport?: 'auto' | 'websocket' | 'sse'; // default: auto
  anonymous?: boolean | 'auto'; // true: no ticket; 'auto': anonymous when the ticket is refused (401). Default: false
  reconnect?: boolean; // default: true
  reconnectDelay?: number; // ms, doubled each attempt, randomized (default: 500)
  maxReconnectDelay?: number; // default: 30000
  actionTimeout?: number; // default: 30000
  WebSocket?: typeof WebSocket; // default: the global one
};
```

See [realtime.md](./realtime.md) for the server side and the protocol.

### `FileDataResponse`

Both `FilesClient` methods and `ResourceClient.export` return a `FileDataResponse` instance instead of a raw response
body. It exposes file metadata as properties and provides helper methods to consume the content.

**Properties:**

| Property    | Type                | Description                                                     |
| ----------- | ------------------- | --------------------------------------------------------------- |
| `stream`    | `ReadableStream`    | Readable stream of the file content                             |
| `fileName`  | `string`            | File name of the `Content-Disposition` header (see below)       |
| `type`      | `string`            | MIME type from the `Content-Type` header                        |
| `length`    | `number`            | File size in bytes from the `Content-Length` header             |
| `range`     | `FileContentRange?` | Byte range info present on partial-content (HTTP 206) responses |
| `maxAge`    | `number?`           | Cache duration in seconds from `Cache-Control: max-age`         |
| `expiresAt` | `string?`           | Expiration timestamp from the `Expires` header                  |

The file name is the decoded `filename*` of the header (RFC 6266 and 8187, the UTF-8 name of a file such as
`naïve.txt`), else its unquoted `filename`, else the requested name (the path of `FilesClient`, `unknown` for an
export).

**Methods:**

| Method                   | Returns                | Description                                                           |
| ------------------------ | ---------------------- | --------------------------------------------------------------------- |
| `buffer()`               | `Promise<ArrayBuffer>` | Raw binary content as an `ArrayBuffer`                                |
| `blob()`                 | `Promise<Blob>`        | Content wrapped in a `Blob` with the correct MIME type                |
| `text(encoding: string)` | `Promise<string>`      | Content decoded to string using specified encoding (default is UTF-8) |
| `base64()`               | `Promise<string>`      | Content as a Base64 data URL (`data:<type>;base64,...`)               |

The stream is read lazily on the first call to any consumption method, and the result is cached — later calls return the
same `ArrayBuffer` without re-reading the stream.

The `FileContentRange` type describes a partial-content range:

```ts
type FileContentRange = {
  start: number; // Starting byte position (inclusive)
  end: number; // Ending byte position (inclusive)
  total: number; // Total size of the complete file in bytes
};
```

**Examples:**

```ts
// Download a public file and convert to a data URL for display
let file = await client.files.public('images/photo.jpg');
const dataUrl = await file.base64();
img.src = dataUrl;

// Download a protected file and save as a Blob
file = await client.files.protected('reports/data.pdf');
const blob = await file.blob();
const url = URL.createObjectURL(blob);

// Export a resource collection as CSV and read as text
file = await client.post.export({ filter: { published: true } });
const csv = await file.text();

// Inspect metadata before consuming
console.log(file.fileName); // e.g. "export.csv"
console.log(file.type); // e.g. "text/csv"
console.log(file.length); // e.g. 4096
```

---

## Direct requests

### `sendRequest`

Sends a typed request and returns the parsed response body. Throws `ClientError` on any non-2xx response.

```ts
const data = await client.sendRequest('get', '/api/custom-endpoint');
```

`sendRequest` and `sendRequestRaw` are typed for every route of `paths`, the module and the resource ones included:
the path is checked, and the parameters, the body, the data and the error are typed by the route. A module client
calls the same routes with a shorter signature (`client.post.find(1)`, or `client.post.raw.find(1)` for the raw
response); the path gives the full control of the request, i.e. a query parameter the client does not take.

```ts
const user = await client.sendRequest('get', '/api/users/{id}', {
  params: { path: { id: 1 } }
});
```

An array of `params.query` repeats its parameter (`id=1&id=2`), an object is written by its keys (`filter[name]=a`), and
an undefined or null value is left out. Anything nested deeper throws, unless a `querySerializer` writes it.

A request whose path has a `.` or `..` segment throws before it is sent, from a path parameter or from the name of a file
of `client.files`: the URL would resolve it to another route.

### `sendRequestRaw`

Returns `{ data, error, response }` without throwing for an error response. Useful when the caller needs to inspect error
details or branch on status codes. The `error` of a failed response without a body is undefined, so check `response.ok`
where a proxy may answer.

```ts
const { data, error, response } = await client.sendRequestRaw(
  'get',
  '/api/users/{id}',
  { params: { path: { id: 1 } } }
);

if (error) {
  // error: the problem details, `code` typed by the route: 'RESOURCE_NOT_FOUND' | 'RESOURCE_FORBIDDEN' | ...
  console.error(response.status, error.code, error.detail);
} else {
  // data: UserSingle
  console.log(response.headers.get('ETag'), data.email);
}
```

A file route is read with `parseAs` (`'blob'`, `'stream'`), its body not being JSON. The path of a file route is the
one of its storage (`'/files/public/{*}'`), its `*` parameter being URL-encoded: `client.files` sends the file path as
it is.

### Response parsing (`parseAs`)

The body of a successful response is read by its `Content-Type`: as text for `text/*` and XML (`text/html`,
`text/plain`, `text/csv`, `application/xml`, `image/svg+xml`), and as JSON for everything else, a response without a
content type included. A route returning a page or a feed therefore resolves to its string, as its type says:

```ts
// GET /api/posts/{slug}/page answers with text/html
const html = await client.getApiPostsBySlugPage({
  params: { path: { slug: 'hello-world' } }
});
```

The `parseAs` option of a request reads the body another way, whatever its content type: `'json'`, `'text'`, `'blob'`,
`'arrayBuffer'`, or `'stream'` for the unread `ReadableStream`. Set it for a binary response, or for a server sending
JSON as `text/plain`:

```ts
const image = await client.sendRequest('get', '/api/posts/{id}/cover', {
  params: { path: { id: 1 } },
  parseAs: 'blob'
});
```

The body of an error response is always read as JSON when it parses as such, and as text otherwise. The body is read
once, so `response.text()` of a raw response fails after it: use its `data`, or `parseAs: 'stream'` to read the body
yourself.

### `getClient`

Returns the underlying `HttpClient`, which `sendRequestRaw` sends through: `request(method, path, options)`, a method for
each HTTP method (`GET`, `POST`, ...), and `use` and `eject` to register and remove middlewares. Its requests are typed
and resolve like the ones of `sendRequestRaw`.

```ts
const rawClient = client.getClient();
const { data } = await rawClient.GET('/api/custom-endpoint');
```

### Custom request (generated)

Routes that do not match any standard module pattern are exposed via `customRequest` in the generated class:

```ts
// In the generated client:
const postApiPublishPosts = this.customRequest('post', '/api/publish-posts');

// Usage:
const result = await client.postApiPublishPosts({ body: { ids: [1, 2, 3] } });
```

The routes of the [wallet sign-in](./blockchain.md#wallet-sign-in) of `@appweaver/blockchain` are custom requests
too, under the prefix of the auth routes: `postAuthWalletChallenge`, `postAuthWalletLogin`,
`postAuthWalletLinkChallenge`, `postAuthWalletLink`, `getAuthWallet` and `deleteAuthWalletByAddress`.

---

## Error handling

All module client methods and `sendRequest` throw `ClientError` on non-2xx responses:

```ts
import { ClientError } from '@appweaver/client';

try {
  const post = await client.post.find(999);
} catch (err) {
  if (err instanceof ClientError) {
    console.error(err.message); // The detail of the problem details response
    console.error(err.status); // HTTP status code
    console.error(err.code); // Error code, i.e. 'RESOURCE_NOT_FOUND' ('REQUEST_FAILED' without problem details)
    console.error(err.errors); // Invalid fields, i.e. [{ field: 'email', rule: 'unique', message: 'must be unique' }]
    console.error(err.details); // Details specific to the code
    console.error(err.problem); // The whole RFC 9457 problem details body
    console.error(err.response); // Native Response object
    console.error(err.route); // The route of the request, i.e. { method: 'get', path: '/api/posts/{id}' }
  }
}
```

A plain `instanceof` check types `err.code` as `any`. The generated file exports the error types of the API to type it:

| Export                         | Description                                                                                                                                          |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ErrorCode`                    | Constant and union of every framework and application error code of the API, its keys PascalCase as on the server, i.e. `ErrorCode.ResourceNotFound` |
| `ApiError`                     | `ClientError<ErrorCode>`                                                                                                                             |
| `isApiError(err)`              | Narrows a caught error to `ApiError`, so `err.is()` accepts the error codes of the API only                                                          |
| `RouteErrorCode<Method, Path>` | The error codes a route documents, i.e. `RouteErrorCode<'get', '/api/posts/{id}'>`, read from the error responses of the route in `paths`            |

`client.isRouteError(err, method, path)` narrows a caught error further, to the codes of the route the request was sent
to. It checks the route the error was thrown for, so it is true for the error of a request of that route only (a
module client method or `sendRequest`):

```ts
import { ErrorCode, isApiError } from './generated/client';

try {
  await client.user.create(data);
} catch (err) {
  if (isApiError(err) && err.is(ErrorCode.DatabaseUniqueViolation)) {
    showFieldErrors(err.errors); // [{ field: 'email', rule: 'unique', message: 'must be unique' }]
  }
}

try {
  await client.post.find(999);
} catch (err) {
  if (client.isRouteError(err, 'get', '/api/posts/{id}')) {
    err.code; // 'RESOURCE_NOT_FOUND' | 'RESOURCE_FORBIDDEN' | 'VALIDATION_FAILED' | ...
  }
}
```

Every operation types its error responses per status, narrowing the `code` of `ProblemDetails` to the codes the route
documents, i.e. `code: 'RESOURCE_NOT_FOUND'` for the 404 of a find. The responses the operations share are declared
once in `components['responses']` (i.e. `ResourceNotFoundError: ProblemResponse<'RESOURCE_NOT_FOUND'>`), and the sets
of them two operations share once more (`ErrorResponses1`, ...).

Use the [raw operations](#raw-responses-raw) of a module client, or `sendRequestRaw` for any route by its path, to
avoid exceptions and handle errors inline:

```ts
const { data, error, response } = await client.post.raw.find(999);

if (error?.code === 'RESOURCE_NOT_FOUND') {
  // handle not found
}
```
