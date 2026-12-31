import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  QueryClient,
  QueryObserver,
  UseMutationOptions
} from '@tanstack/react-query';
import { ClientConfig } from '../../clients/base-client';
import { FetchClient } from '../../clients/fetch-client';
import {
  createQueryApi,
  createReactClient,
  QueryApi
} from '../../clients/react-client';
import {
  ACCOUNT_OPERATIONS,
  AUTH_OPERATIONS,
  FILE_OPERATIONS,
  HEALTH_OPERATIONS,
  PAYMENTS_OPERATIONS,
  QUERY_OPERATIONS,
  RESOURCE_OPERATIONS,
  TWO_FACTOR_OPERATIONS
} from '../../constants';

type Post = { id: number; title: string };

type PostPage = {
  items: Post[];
  nextCursor: string | null;
  prevCursor: string | null;
};

type PostResource = {
  single: Post;
  create: { title: string };
  update: { id: number; title?: string };
  queryRequest: { size?: number; cursor?: string | null };
  queryResponse: PostPage;
};

type Paths = {
  '/api/reports': {
    get: {
      parameters: { query?: { year?: number } };
      responses: {
        200: { content: { 'application/json': { total: number } } };
      };
    };
    post: {
      requestBody: { content: { 'application/json': { year: number } } };
      responses: {
        200: { content: { 'application/json': { queued: boolean } } };
      };
    };
  };
};

class TestClient extends FetchClient<Paths> {
  public auth = this.authClient<any>('/auth');
  public twoFactor = this.twoFactorClient<any>('/auth/account/two-factor');
  public health = this.healthClient<any>('/health');
  public files = this.filesClient('/files');
  public realtime = this.realtimeClient<any>('/realtime');
  public post = this.resourceClient<PostResource, ['delete']>('/api/posts');
  public sensor = this.resourceClient<any>('/api/sensors');
  public getReports = this.customRequest('get', '/api/reports');
  public postReports = this.customRequest('post', '/api/reports');
}

describe('react-client', () => {
  /** Creates a client whose fetch handler records every outgoing request and answers with `body`. */
  const createClient = (body: unknown = { ok: true }) => {
    const requests: Request[] = [];
    const client = new TestClient({
      baseUrl: 'https://api.test',
      fetch: async (input) => {
        requests.push(input as Request);
        return new Response(JSON.stringify(body), {
          headers: { 'Content-Type': 'application/json' }
        });
      }
    });
    const api = createQueryApi(client, { queries: ['getReports'] });
    return {
      client,
      api,
      requests,
      lastRequest: () => requests[requests.length - 1]
    };
  };

  const createQueryClient = () =>
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { gcTime: Infinity }
      }
    });

  /** Runs the mutation of the options in a query client, as `useMutation` does. */
  const mutate = <Data, Variables>(
    queryClient: QueryClient,
    options: UseMutationOptions<Data, Error, Variables>,
    variables?: Variables
  ): Promise<Data> =>
    queryClient
      .getMutationCache()
      .build(queryClient, options)
      .execute(variables as Variables);

  /** Runs the function of the query of the options with the signal of the query, as a query client does. */
  const runQuery = (options: { queryFn?: unknown }, signal: AbortSignal) =>
    (options.queryFn as (context: { signal: AbortSignal }) => Promise<unknown>)(
      { signal }
    );

  const path = (request: Request) => new URL(request.url).pathname;

  describe('QUERY_OPERATIONS', () => {
    test('names operations no module client writes with', () => {
      const operations: Record<string, string>[] = [
        RESOURCE_OPERATIONS,
        AUTH_OPERATIONS,
        ACCOUNT_OPERATIONS,
        TWO_FACTOR_OPERATIONS,
        PAYMENTS_OPERATIONS,
        HEALTH_OPERATIONS,
        FILE_OPERATIONS
      ];
      const reads = ['get', 'query', 'aggregate', 'queryManySeries'];

      for (const name of QUERY_OPERATIONS) {
        const methods = operations
          .filter((module) => name in module)
          .map((module) => module[name]);

        expect(methods.length).toBeGreaterThan(0);
        expect(
          methods.every((method) => method === 'get' || reads.includes(name))
        ).toBe(true);
      }
    });
  });

  describe('createQueryApi', () => {
    test('maps the module clients and the custom routes of a client', () => {
      const { api } = createClient();

      expect(Object.keys(api).sort()).toEqual([
        'auth',
        'files',
        'getReports',
        'health',
        'post',
        'postReports',
        'sensor',
        'twoFactor'
      ]);
      expect(api.post.pathKey()).toEqual(['post']);
      expect(Object.keys(api.post.find).sort()).toEqual([
        'pathKey',
        'queryKey',
        'queryOptions'
      ]);
      expect(Object.keys(api.post.create).sort()).toEqual([
        'mutationKey',
        'mutationOptions'
      ]);
    });

    test('makes queries of the reading operations and mutations of the others', () => {
      const { api } = createClient();
      const modules: Record<string, Record<string, object>> = api;

      const queries = Object.entries(modules).flatMap(([name, module]) =>
        Object.entries(module)
          .filter(
            ([, operation]) =>
              typeof operation === 'object' && 'queryOptions' in operation
          )
          .map(([operation]) => `${name}.${operation}`)
      );

      expect(queries.sort()).toEqual([
        'auth.listSessions',
        'auth.me',
        'health.check',
        'health.live',
        'health.metrics',
        'health.ready',
        'post.aggregate',
        'post.fileVersions',
        'post.find',
        'post.query',
        'post.queryManySeries',
        'post.querySeries',
        'sensor.aggregate',
        'sensor.fileVersions',
        'sensor.find',
        'sensor.query',
        'sensor.queryManySeries',
        'sensor.querySeries',
        'twoFactor.listDevices',
        'twoFactor.listMethods'
      ]);
      expect('queryOptions' in api.getReports).toBe(true);
      expect('mutationOptions' in modules.files.public).toBe(true);
      expect('mutationOptions' in modules.auth.login).toBe(true);
      expect('mutationOptions' in api.postReports).toBe(true);
    });

    test('prefixes every key with the key prefix', () => {
      const { client } = createClient();
      const api = createQueryApi(client, {
        queries: ['getReports'],
        keyPrefix: 'cms'
      });

      expect(api.post.pathKey()).toEqual(['cms', 'post']);
      expect(api.post.find.queryKey(1)).toEqual(['cms', 'post', 'find', 1]);
      expect(api.post.create.mutationKey()).toEqual(['cms', 'post', 'create']);
      expect(api.getReports.pathKey()).toEqual(['cms', 'getReports']);
    });

    describe('queryOptions', () => {
      test('reads the operation called with the arguments', async () => {
        const { api, lastRequest } = createClient({ id: 1, title: 'Hello' });
        const queryClient = createQueryClient();

        const options = api.post.find.queryOptions(1);
        const post = await queryClient.fetchQuery(options);
        // The key types the data of the cache
        const cached: Post | undefined = queryClient.getQueryData(
          api.post.find.queryKey(1)
        );

        expect(options.queryKey).toEqual(['post', 'find', 1]);
        expect(post.title).toBe('Hello');
        expect(cached).toEqual(post);
        expect(lastRequest().method).toBe('GET');
        expect(path(lastRequest())).toBe('/api/posts/1');
      });

      test('keys a call by its arguments, without the trailing ones left out', () => {
        const { api } = createClient();
        const options = { headers: { 'X-Tenant': 'a' } };

        expect(api.post.find.queryKey(1, undefined)).toEqual(
          api.post.find.queryKey(1)
        );
        expect(api.post.find.queryKey(1, options)).toEqual([
          'post',
          'find',
          1,
          options
        ]);
        expect(api.post.find.pathKey()).toEqual(['post', 'find']);
        expect(api.sensor.querySeries.queryKey(3, { fields: 'a' })).toEqual([
          'sensor',
          'querySeries',
          3,
          { fields: 'a' }
        ]);
      });

      test('aborts the request of every reading operation with its query', async () => {
        const { api, requests } = createClient();
        const calls: [string, { queryFn?: unknown }][] = [
          ['find', api.sensor.find.queryOptions(1)],
          ['query', api.sensor.query.queryOptions({})],
          ['aggregate', api.sensor.aggregate.queryOptions({})],
          ['fileVersions', api.sensor.fileVersions.queryOptions(1, 'a.png')],
          ['querySeries', api.sensor.querySeries.queryOptions(1)],
          ['queryManySeries', api.sensor.queryManySeries.queryOptions({})],
          ['me', api.auth.me.queryOptions()],
          ['listSessions', api.auth.listSessions.queryOptions()],
          ['listMethods', api.twoFactor.listMethods.queryOptions()],
          ['listDevices', api.twoFactor.listDevices.queryOptions()],
          ['check', api.health.check.queryOptions()],
          ['live', api.health.live.queryOptions()],
          ['ready', api.health.ready.queryOptions()],
          ['metrics', api.health.metrics.queryOptions()],
          ['getReports', api.getReports.queryOptions()]
        ];

        expect(calls.map(([name]) => name)).toEqual([
          ...QUERY_OPERATIONS,
          'getReports'
        ]);
        for (const [name, options] of calls) {
          const controller = new AbortController();
          await runQuery(options, controller.signal);
          const request = requests[requests.length - 1];

          expect([name, request.signal.aborted]).toEqual([name, false]);
          controller.abort();
          expect([name, request.signal.aborted]).toEqual([name, true]);
        }
      });

      test('keeps the signal of the request options of a call', async () => {
        const { api, lastRequest } = createClient();
        const own = new AbortController();
        const query = new AbortController();

        await runQuery(
          api.post.find.queryOptions(1, { signal: own.signal }),
          query.signal
        );
        query.abort();
        expect(lastRequest().signal.aborted).toBe(false);

        await runQuery(
          api.getReports.queryOptions({ signal: own.signal }),
          query.signal
        );
        expect(lastRequest().signal.aborted).toBe(false);
        own.abort();
        expect(lastRequest().signal.aborted).toBe(true);
      });

      test('reads a custom route with its request options', async () => {
        const { api, lastRequest } = createClient({ total: 7 });
        const queryClient = createQueryClient();

        const options = api.getReports.queryOptions({
          params: { query: { year: 2026 } }
        });
        const report = await queryClient.fetchQuery(options);
        const total: number = report.total;

        expect(options.queryKey).toEqual([
          'getReports',
          { params: { query: { year: 2026 } } }
        ]);
        expect(total).toBe(7);
        expect(lastRequest().url).toBe(
          'https://api.test/api/reports?year=2026'
        );
      });
    });

    describe('infiniteQueryOptions', () => {
      test('reads every page with the cursor of the page before it', async () => {
        const { api, requests } = createClient({
          items: [{ id: 1, title: 'Hello' }],
          nextCursor: 'next',
          prevCursor: null
        });
        const queryClient = createQueryClient();

        const options = api.post.query.infiniteQueryOptions({ size: 1 });
        const first = await queryClient.fetchInfiniteQuery(options);
        const second = await queryClient.fetchInfiniteQuery({
          ...options,
          pages: 2
        });
        const title: string = second.pages[0].items[0].title;

        expect(options.queryKey).toEqual([
          'post',
          'query',
          'infinite',
          { size: 1 }
        ]);
        expect(options.queryKey).toEqual(
          api.post.query.infiniteQueryKey({ size: 1 })
        );
        expect(first.pageParams).toEqual([null]);
        expect(second.pageParams).toEqual([null, 'next']);
        expect(title).toBe('Hello');
        expect(await requests[0].json()).toEqual({ size: 1 });
        expect(await requests[2].json()).toEqual({ size: 1, cursor: 'next' });
      });

      test('ends with the page naming no cursor', () => {
        const { api } = createClient();
        const options = api.post.query.infiniteQueryOptions({});
        const page = (cursors: Partial<PostPage>): PostPage => ({
          items: [],
          nextCursor: null,
          prevCursor: null,
          ...cursors
        });
        const pages: [PostPage[], null, null[]] = [[], null, []];

        expect(
          options.getNextPageParam(page({ nextCursor: 'n' }), ...pages)
        ).toBe('n');
        expect(options.getNextPageParam(page({}), ...pages)).toBeNull();
        expect(
          options.getPreviousPageParam?.(page({ prevCursor: 'p' }), ...pages)
        ).toBe('p');
        expect(options.getPreviousPageParam?.(page({}), ...pages)).toBeNull();
        expect(
          options.getNextPageParam(undefined as unknown as PostPage, ...pages)
        ).toBeNull();
      });

      test('is offered by the query of a resource only', () => {
        const { api } = createClient();

        expect('infiniteQueryOptions' in api.post.query).toBe(true);
        expect('infiniteQueryOptions' in api.post.find).toBe(false);
        expect('infiniteQueryOptions' in api.getReports).toBe(false);
      });
    });

    describe('mutationOptions', () => {
      test('calls the operation with the variables as its arguments', async () => {
        const { api, lastRequest } = createClient({ id: 2, title: 'New' });
        const queryClient = createQueryClient();

        const options = api.post.create.mutationOptions();
        const created: Post = await mutate(queryClient, options, [
          { title: 'New' }
        ]);

        expect(options.mutationKey).toEqual(['post', 'create']);
        expect(api.post.create.mutationKey()).toEqual(['post', 'create']);
        expect(created).toEqual({ id: 2, title: 'New' });
        expect(lastRequest().method).toBe('POST');
        expect(await lastRequest().json()).toEqual({ title: 'New' });
      });

      test('calls an operation without arguments without variables', async () => {
        const { api, lastRequest } = createClient();
        const queryClient = createQueryClient();

        await mutate(queryClient, api.auth.logout.mutationOptions());

        expect(path(lastRequest())).toBe('/auth/logout');
      });

      test('invalidates the queries of its module client once it succeeds', async () => {
        const { api } = createClient({ id: 1, title: 'Hello' });
        const queryClient = createQueryClient();
        await queryClient.fetchQuery(api.post.find.queryOptions(1));
        await queryClient.fetchQuery(api.sensor.find.queryOptions(1));
        const onSuccess = jest.fn();

        await mutate(
          queryClient,
          api.post.update.mutationOptions({ onSuccess }),
          [{ id: 1, title: 'Updated' }]
        );

        expect(
          queryClient.getQueryState(api.post.find.queryKey(1))?.isInvalidated
        ).toBe(true);
        expect(
          queryClient.getQueryState(api.sensor.find.queryKey(1))?.isInvalidated
        ).toBe(false);
        expect(onSuccess).toHaveBeenCalledWith(
          { id: 1, title: 'Hello' },
          [{ id: 1, title: 'Updated' }],
          undefined,
          expect.objectContaining({ client: queryClient })
        );
      });

      test('invalidates the queries once its callback has run', async () => {
        const { api, requests } = createClient({ id: 1, title: 'Hello' });
        const queryClient = createQueryClient();
        await queryClient.fetchQuery(api.post.find.queryOptions(1));
        const observer = new QueryObserver(
          queryClient,
          api.post.find.queryOptions(1)
        );
        const unsubscribe = observer.subscribe(() => undefined);
        const sent = requests.length;
        let sentBeforeCallback = -1;

        await mutate(
          queryClient,
          api.post.update.mutationOptions({
            onSuccess: async () => {
              await Promise.resolve();
              sentBeforeCallback = requests.length - sent;
            }
          }),
          [{ id: 1, title: 'Updated' }]
        );
        unsubscribe();

        // Only the request of the mutation was sent before the callback, the query being fetched again after it
        expect(sentBeforeCallback).toBe(1);
        expect(requests.length - sent).toBe(2);
      });

      test('invalidates every query of the client once the signed-in user changes', async () => {
        const { client } = createClient({ id: 1, title: 'Hello' });
        const queryClient = createQueryClient();
        const other = createQueryApi(client, { keyPrefix: 'other' });
        const api = createQueryApi(client, { keyPrefix: 'cms' });
        await queryClient.fetchQuery(api.post.find.queryOptions(1));
        await queryClient.fetchQuery(other.post.find.queryOptions(1));
        const invalidated = () => [
          queryClient.getQueryState(api.post.find.queryKey(1))?.isInvalidated,
          queryClient.getQueryState(other.post.find.queryKey(1))?.isInvalidated
        ];

        await mutate(queryClient, api.auth.refresh.mutationOptions());
        expect(invalidated()).toEqual([false, false]);

        await mutate(queryClient, api.auth.login.mutationOptions(), [{}]);
        expect(invalidated()).toEqual([true, false]);

        const { api: unprefixed } = createClient();
        await mutate(
          queryClient,
          unprefixed.auth.exchangeToken.mutationOptions(),
          [{}]
        );
        expect(invalidated()).toEqual([true, true]);
      });

      test('resets every query of the client once the user signs out', async () => {
        const { client } = createClient({ id: 1, title: 'Hello' });
        const queryClient = createQueryClient();
        const other = createQueryApi(client, { keyPrefix: 'other' });
        const api = createQueryApi(client, { keyPrefix: 'cms' });
        const data = () => [
          queryClient.getQueryData(api.post.find.queryKey(1))?.title,
          queryClient.getQueryData(other.post.find.queryKey(1))?.title
        ];
        await queryClient.fetchQuery(api.post.find.queryOptions(1));
        await queryClient.fetchQuery(other.post.find.queryOptions(1));

        await mutate(
          queryClient,
          api.auth.logout.mutationOptions({ invalidate: [api.post.pathKey()] })
        );
        expect(data()).toEqual(['Hello', 'Hello']);

        await mutate(queryClient, api.auth.logout.mutationOptions());
        expect(data()).toEqual([undefined, 'Hello']);
      });

      test('invalidates no queries with `invalidate: false`', async () => {
        const { api } = createClient({ id: 1, title: 'Hello' });
        const queryClient = createQueryClient();
        await queryClient.fetchQuery(api.post.find.queryOptions(1));

        await mutate(
          queryClient,
          api.post.create.mutationOptions({ invalidate: false }),
          [{ title: 'New' }]
        );

        expect(
          queryClient.getQueryState(api.post.find.queryKey(1))?.isInvalidated
        ).toBe(false);
      });

      test('invalidates the queries of the given keys instead', async () => {
        const { api } = createClient({ id: 1, title: 'Hello' });
        const queryClient = createQueryClient();
        await queryClient.fetchQuery(api.post.find.queryOptions(1));
        await queryClient.fetchQuery(api.sensor.find.queryOptions(1));

        await mutate(
          queryClient,
          api.postReports.mutationOptions({
            invalidate: [api.sensor.pathKey()]
          }),
          [{ body: { year: 2026 } }]
        );

        expect(
          queryClient.getQueryState(api.post.find.queryKey(1))?.isInvalidated
        ).toBe(false);
        expect(
          queryClient.getQueryState(api.sensor.find.queryKey(1))?.isInvalidated
        ).toBe(true);
      });

      test('invalidates no queries by default for a custom route and a download', async () => {
        const { api } = createClient({ id: 1, title: 'Hello' });
        const queryClient = createQueryClient();
        const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

        await mutate(queryClient, api.postReports.mutationOptions(), [
          { body: { year: 2026 } }
        ]);
        await mutate(queryClient, api.sensor.export.mutationOptions(), [{}]);
        await mutate(queryClient, api.files.public.mutationOptions(), [
          'avatars/1.png'
        ]);

        expect(invalidate).not.toHaveBeenCalled();
      });
    });

    describe('types', () => {
      test('types the queries and the mutations by the operations of the client', () => {
        const { api } = createClient();
        const typed: QueryApi<TestClient, 'getReports'> = api;

        typed.post.find.queryOptions(1);
        typed.post.update.mutationOptions({
          onSuccess: (post, [update]) => [post.title, update.id]
        });
        const logout: UseMutationOptions<unknown, Error, void> =
          typed.auth.logout.mutationOptions();

        // @ts-expect-error The id of a record is a string or a number
        typed.post.find.queryKey({ id: 1 });
        // @ts-expect-error An operation the resource client omits
        expect(typed.post.delete).toBeDefined();
        // @ts-expect-error A reading operation has no mutation
        expect(typed.post.find.mutationOptions).toBeUndefined();
        // @ts-expect-error A writing operation has no query
        expect(typed.post.create.queryOptions).toBeUndefined();
        // @ts-expect-error A custom route not named a query is a mutation
        expect(typed.postReports.queryOptions).toBeUndefined();
        // @ts-expect-error The realtime client has no queries
        expect(typed.realtime).toBeUndefined();
        // @ts-expect-error The methods of the client itself are no operations
        expect(typed.sendRequest).toBeUndefined();
        // @ts-expect-error The query parameters of the route are typed
        typed.getReports.queryKey({ params: { query: { year: 'now' } } });
        expect(typed.post.pathKey()).toEqual(['post']);
        expect(logout.mutationKey).toEqual(['auth', 'logout']);
      });

      test('types the file versions of a resource by its file record', () => {
        type Image = { name: string; version: number };
        class PhotoClient extends FetchClient {
          public photo = this.resourceClient<{
            single: { id: number };
            files: { cover?: Image | null; gallery: Image[] };
          }>('/api/photos');
          public album = this.resourceClient<
            { single: { id: number }; files: { cover: Image } },
            { only: ['fileVersions', 'deleteFiles'] }
          >('/api/albums');
        }
        const api = createQueryApi(
          new PhotoClient({ baseUrl: 'https://api.test' })
        );
        const queryClient = createQueryClient();

        const versions = queryClient
          .getQueryData(api.photo.fileVersions.queryKey(1, 'a.png'))
          ?.map((file) => file.version);
        const names = queryClient
          .getQueryData(api.album.fileVersions.queryKey(1, 'a.png'))
          ?.map((file) => file.name);
        const deleted: UseMutationOptions<Image[], Error, any> =
          api.photo.deleteFileVersions.mutationOptions();

        expect([versions, names]).toEqual([undefined, undefined]);
        expect(deleted.mutationKey).toEqual(['photo', 'deleteFileVersions']);
      });
    });
  });

  describe('createReactClient', () => {
    const config: ClientConfig = { baseUrl: 'https://api.test' };

    /** Renders a component reading the client and its queries inside a provider with the properties. */
    const render = (
      bindings: ReturnType<typeof createBindings>['bindings'],
      props: { client: TestClient } | { config: ClientConfig }
    ) => {
      const seen: { client?: TestClient; api?: unknown } = {};
      const Reader = () => {
        seen.client = bindings.useClient();
        seen.api = bindings.useApi();
        return createElement('p', null, seen.client.getConfig().baseUrl);
      };
      const html = renderToString(
        createElement(bindings.ClientProvider, props, createElement(Reader))
      );
      return { html, ...seen };
    };

    const createBindings = () => {
      const create = jest.fn((config: ClientConfig) => new TestClient(config));
      const bindings = createReactClient(create, { queries: ['getReports'] });
      return { create, bindings };
    };

    test('provides the client created from the configuration', () => {
      const { create, bindings } = createBindings();

      const { html, client, api } = render(bindings, { config });

      expect(html).toBe('<p>https://api.test</p>');
      expect(create).toHaveBeenCalledTimes(1);
      expect(client).toBe(create.mock.results[0].value);
      expect(api).toBe(bindings.createApi(client!));
    });

    test('provides the given client', () => {
      const { create, bindings } = createBindings();
      const given = new TestClient(config);

      const { client, api } = render(bindings, { client: given });

      expect(create).not.toHaveBeenCalled();
      expect(client).toBe(given);
      expect(api).toBe(bindings.createApi(given));
    });

    test('creates the queries of a client once', () => {
      const { bindings } = createBindings();
      const first = new TestClient(config);

      const api = bindings.createApi(first);

      expect(bindings.createApi(first)).toBe(api);
      expect(bindings.createApi(new TestClient(config))).not.toBe(api);
      expect(api.getReports.queryKey()).toEqual(['getReports']);
    });

    test('fails with what to do in a server component', async () => {
      await jest.isolateModulesAsync(async () => {
        // The React of a server component has no state
        jest.doMock('react', () => ({ createContext: () => ({}) }));
        const serverModule = await import('../../clients/react-client');
        const bindings = serverModule.createReactClient(
          (config: ClientConfig) => new TestClient(config)
        );

        expect(() => bindings.ClientProvider({ config })).toThrow(
          "ClientProvider is used in a React Server Component: use it in a module marked 'use client'."
        );
        expect(() => bindings.useApi()).toThrow(
          'useClient is used in a React Server Component'
        );
        // The client is one of another copy of the library, the isolated one being loaded beside it
        const api = bindings.createApi(new TestClient(config));
        expect(api.post.find.queryOptions(1).queryKey).toEqual([
          'post',
          'find',
          1
        ]);
        expect(Object.keys(api.auth).sort()).toEqual([
          'changePassword',
          'endOtherSessions',
          'endSession',
          'exchangeToken',
          'listSessions',
          'login',
          'logout',
          'me',
          'pathKey',
          'refresh'
        ]);
        expect('realtime' in api).toBe(false);
      });
      jest.dontMock('react');
    });

    test('fails outside the provider of the client', () => {
      const { bindings } = createBindings();
      const Reader = () => createElement('p', null, typeof bindings.useApi());

      expect(() => renderToString(createElement(Reader))).toThrow(
        'No client is provided'
      );
    });
  });
});
