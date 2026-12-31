import { ClientConfig, createTraceparent } from '../../clients/base-client';
import { FetchClient } from '../../clients/fetch-client';
import { ClientError } from '../../errors';

class TestClient extends FetchClient {
  public auth = this.authClient<any>('/auth');
  public post = this.resourceClient<any>('/api/posts');
  public tag = this.resourceClient<any>('/api/tags', {
    query: 'get',
    aggregate: 'get'
  });
  public files = this.filesClient('/files');
  public payments = this.paymentsClient<
    {
      setupRequest: { country?: string };
      setupResponse: { nextAction: { type: string } };
      subscribeRequest: { plan: string };
      checkoutRequest: never;
      subscriptionResponse: {
        subscription: Record<string, unknown>;
        nextAction: { type: string };
      };
      cancelSubscriptionRequest: never;
      changePlanRequest: never;
      portalRequest: never;
      portalResponse: never;
      refundRequest: never;
      captureRequest: never;
      payment: Record<string, unknown>;
      paymentMethod: Record<string, unknown>;
      subscription: { id: string; status: string };
      transaction: Record<string, unknown>;
    },
    ['refund', 'capture', 'cancel', 'accept', 'sync']
  >('/api');
  public note = this.resourceClient<
    { single: { id: number }; create: { title: string } },
    { only: ['find', 'create', 'uploadFiles'] }
  >('/api/notes');
  public photo = this.resourceClient<
    { single: { id: number }; files: { image: string }; seriesQuery: never },
    ['delete']
  >('/api/photos');
}

type Headers = { [name: string]: unknown };

/** The paths of a generated client: a custom route, and a resource route written with the response helpers. */
type TypedPaths = {
  '/api/reports': {
    get: {
      parameters: { query?: { year?: number } };
      responses: {
        200: { content: { 'application/json': { total: number } } };
      };
    };
  };
  '/api/posts/{id}': {
    get: {
      parameters: { path: { id: number } };
      responses: {
        200: {
          headers: Headers;
          content: { 'application/json': { id: number } };
        };
        404: {
          headers: Headers;
          content: {
            'application/problem+json': {
              status: number;
              code: 'RESOURCE_NOT_FOUND';
            };
          };
        };
      };
    };
  };
};

class TypedClient extends FetchClient<TypedPaths> {}

describe('base-client', () => {
  const jsonResponse = (body: any, status: number = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });

  /** Creates a client whose fetch handler records every outgoing request. */
  const createClient = (config: Partial<ClientConfig> = {}) => {
    const requests: Request[] = [];
    const client = new TestClient({
      baseUrl: 'https://api.test',
      fetch: async (input) => {
        requests.push(input as Request);
        return jsonResponse({ ok: true });
      },
      ...config
    });
    return {
      client,
      requests,
      lastRequest: () => requests[requests.length - 1]
    };
  };

  describe('resourceClient', () => {
    test('types only the selected operations the resource can have', () => {
      const { client } = createClient();
      type Note = keyof typeof client.note;
      type Photo = keyof typeof client.photo;
      const note: Note[] = ['find', 'create', 'basePath'];
      const photo: Photo[] = ['find', 'uploadFiles', 'fileVersions'];
      // @ts-expect-error A resource without files has no file operations
      const noteFiles: Note = 'uploadFiles';
      // @ts-expect-error An operation left out of the used ones
      const noteQuery: Note = 'query';
      // @ts-expect-error An omitted operation
      const photoDelete: Photo = 'delete';
      // @ts-expect-error A resource with a never series type has no series operations
      const photoSeries: Photo = 'querySeries';

      expect([
        note,
        photo,
        noteFiles,
        noteQuery,
        photoDelete,
        photoSeries
      ]).toHaveLength(6);
      expect(client.note.basePath).toBe('/api/notes');
    });

    test('types only the selected operations of the raw client', () => {
      const { client } = createClient();
      type Note = keyof typeof client.note.raw;
      type Post = keyof typeof client.post.raw;
      const note: Note[] = ['find', 'create'];
      const post: Post[] = ['find', 'query', 'export', 'bulkCreate'];
      // @ts-expect-error An operation left out of the used ones
      const noteQuery: Note = 'query';
      // @ts-expect-error The raw client has the operations only
      const postPath: Post = 'basePath';

      expect([note, post, noteQuery, postPath]).toHaveLength(4);
    });
  });

  describe('constructor', () => {
    test('prepends the base url to the request path', async () => {
      const { client, lastRequest } = createClient();

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().url).toBe('https://api.test/auth/me');
      expect(lastRequest().method).toBe('GET');
    });

    test('exposes the underlying client and the configuration', () => {
      const config: ClientConfig = {
        baseUrl: 'https://api.test',
        timeout: 100
      };
      const client = new TestClient(config);

      expect(client.getConfig()).toBe(config);
      expect(typeof client.getClient().request).toBe('function');
    });

    test('sends no authorization header without an auth config', async () => {
      const { client, lastRequest } = createClient();

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('Authorization')).toBeNull();
      expect(lastRequest().headers.get('X-Api-Key')).toBeNull();
    });
  });

  describe('jwt authentication', () => {
    test('attaches a bearer token from a string', async () => {
      const { client, lastRequest } = createClient({
        auth: { jwt: 'token123' }
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('Authorization')).toBe(
        'Bearer token123'
      );
    });

    test('attaches the access token from a config object', async () => {
      const { client, lastRequest } = createClient({
        auth: { jwt: { accessToken: 'access', refreshToken: 'refresh' } }
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('Authorization')).toBe('Bearer access');
    });

    test('uses the refresh token for the auth refresh path', async () => {
      const { client, lastRequest } = createClient({
        auth: { jwt: { accessToken: 'access', refreshToken: 'refresh' } }
      });

      await client.auth.refresh();

      expect(lastRequest().headers.get('Authorization')).toBe('Bearer refresh');
    });

    test('keeps the access token on the refresh path without a refresh token', async () => {
      const { client, lastRequest } = createClient({
        auth: { jwt: { accessToken: 'access' } }
      });

      await client.auth.refresh();

      expect(lastRequest().headers.get('Authorization')).toBe('Bearer access');
    });

    test('resolves the token from a function', async () => {
      const resolver = jest.fn(async (_request: Request) => 'dynamic');
      const { client, lastRequest } = createClient({ auth: { jwt: resolver } });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(resolver).toHaveBeenCalledTimes(1);
      expect(resolver.mock.calls[0][0]).toBeInstanceOf(Request);
      expect(lastRequest().headers.get('Authorization')).toBe('Bearer dynamic');
    });
  });

  describe('cookie authentication', () => {
    afterEach(() => {
      delete (globalThis as any).document;
    });

    test('sends the cookies and asks for the tokens as cookies', async () => {
      const { client, lastRequest } = createClient({
        auth: { cookies: true }
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().credentials).toBe('include');
      expect(lastRequest().headers.get('X-Auth-Cookies')).toBe('true');
      expect(lastRequest().headers.has('Authorization')).toBe(false);
      // A request reading something needs no CSRF token
      expect(lastRequest().headers.has('X-CSRF-Token')).toBe(false);
    });

    test('sends the CSRF token of the last tokens answered with a changing request', async () => {
      const requests: Request[] = [];
      const responses = [
        new Response(JSON.stringify({ accessToken: '', csrfToken: 'body' }), {
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': 'csrf-1'
          }
        }),
        new Response('done', { headers: { 'Content-Type': 'text/plain' } }),
        jsonResponse({ ok: true })
      ];
      const client = new TestClient({
        baseUrl: 'https://api.test',
        auth: { cookies: {} },
        fetch: async (input) => {
          requests.push(input as Request);
          return responses[requests.length - 1] ?? jsonResponse({ ok: true });
        }
      });

      await client.auth.login({ username: 'a', password: 'b' });
      expect(requests[0].headers.has('X-CSRF-Token')).toBe(false);

      // Kept over the answers that carry no token
      await client.sendRequestPromise('post', '/api/text', { parseAs: 'text' });
      await client.sendRequestPromise('post', '/api/posts', {});
      await client.auth.logout();

      for (const request of requests.slice(1)) {
        expect(request.headers.get('X-CSRF-Token')).toBe('csrf-1');
      }
    });

    test('reads the CSRF token of the cookie in a browser on the site of the API', async () => {
      (globalThis as any).document = { cookie: 'a=1; XSRF-TOKEN=from-cookie' };
      const { client, lastRequest } = createClient({
        auth: { cookies: true }
      });

      await client.auth.logout();

      expect(lastRequest().headers.get('X-CSRF-Token')).toBe('from-cookie');
    });

    test('prefers the cookie, which another tab signing in again replaces, to the token answered before', async () => {
      const requests: Request[] = [];
      const client = new TestClient({
        baseUrl: 'https://api.test',
        auth: { cookies: true },
        fetch: async (input) => {
          requests.push(input as Request);
          return new Response('{}', {
            headers: {
              'Content-Type': 'application/json',
              'X-CSRF-Token': 'answered'
            }
          });
        }
      });
      await client.auth.login({ username: 'a', password: 'b' });
      (globalThis as any).document = { cookie: 'XSRF-TOKEN=from-cookie' };

      await client.auth.logout();

      expect(requests[1].headers.get('X-CSRF-Token')).toBe('from-cookie');
    });

    test('sends the configured CSRF token, a value or the one a function resolves', async () => {
      const fixed = createClient({ auth: { cookies: { csrfToken: 'fixed' } } });
      await fixed.client.auth.logout();
      expect(fixed.lastRequest().headers.get('X-CSRF-Token')).toBe('fixed');

      const resolver = jest.fn(async (_request: Request) => 'dynamic');
      const dynamic = createClient({
        auth: { cookies: { csrfToken: resolver } }
      });
      await dynamic.client.auth.logout();
      expect(dynamic.lastRequest().headers.get('X-CSRF-Token')).toBe('dynamic');
    });
  });

  describe('api key authentication', () => {
    test('uses the default header for a string key', async () => {
      const { client, lastRequest } = createClient({
        auth: { apiKey: 'secret-key' }
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('X-Api-Key')).toBe('secret-key');
    });

    test('supports a custom header name', async () => {
      const { client, lastRequest } = createClient({
        auth: { apiKey: { key: 'secret-key', header: 'X-Custom-Key' } }
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('X-Custom-Key')).toBe('secret-key');
      expect(lastRequest().headers.get('X-Api-Key')).toBeNull();
    });

    test('resolves the key from a function', async () => {
      const { client, lastRequest } = createClient({
        auth: { apiKey: async () => ({ key: 'from-fn' }) }
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('X-Api-Key')).toBe('from-fn');
    });
  });

  describe('basic authentication', () => {
    test('encodes the credentials from a config object', async () => {
      const { client, lastRequest } = createClient({
        auth: { basic: { username: 'admin', password: 'secret' } }
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('Authorization')).toBe(
        `Basic ${btoa('admin:secret')}`
      );
    });

    test('uses an already encoded string as is', async () => {
      const encoded = btoa('admin:secret');
      const { client, lastRequest } = createClient({
        auth: { basic: encoded }
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('Authorization')).toBe(
        `Basic ${encoded}`
      );
    });
  });

  describe('middlewares', () => {
    test('applies the configured middlewares', async () => {
      const { client, lastRequest } = createClient({
        middlewares: [
          {
            onRequest: async ({ request }) => {
              const headers = new Headers(request.headers);
              headers.set('X-Trace-Id', 'trace-1');
              return new Request(request, { headers });
            }
          }
        ]
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('X-Trace-Id')).toBe('trace-1');
    });
  });

  describe('traceparent', () => {
    const traceparent =
      '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

    test('sends the trace context of the caller', async () => {
      const { client, lastRequest } = createClient({
        traceparent: () => traceparent
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.get('traceparent')).toBe(traceparent);
    });

    test('keeps the traceparent of a request', async () => {
      const { client, lastRequest } = createClient({
        traceparent: () => traceparent
      });

      await client.sendRequestPromise('get', '/auth/me', {
        headers: { traceparent: 'own' }
      });

      expect(lastRequest().headers.get('traceparent')).toBe('own');
    });

    test('sends no traceparent without a trace', async () => {
      const { client, lastRequest } = createClient({
        traceparent: () => undefined
      });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().headers.has('traceparent')).toBe(false);
    });
  });

  describe('createTraceparent', () => {
    test('creates the traceparent of a new sampled trace', () => {
      const first = createTraceparent();

      expect(first).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
      expect(createTraceparent()).not.toBe(first);
    });
  });

  describe('timeout', () => {
    // Keeps the pending request reachable, as a real fetch does: once it is garbage
    // collected, its signal never aborts
    const pending: Request[] = [];

    test('attaches an abort signal to the request', async () => {
      const { client, lastRequest } = createClient({ timeout: 1000 });

      await client.sendRequestPromise('get', '/auth/me', {});

      expect(lastRequest().signal).toBeDefined();
      expect(lastRequest().signal.aborted).toBe(false);
    });

    test('aborts a request that exceeds the timeout', async () => {
      const client = new TestClient({
        baseUrl: 'https://api.test',
        timeout: 20,
        fetch: (input) =>
          new Promise((_, reject) => {
            const request = input as Request;
            pending.push(request);
            const { signal } = request;
            signal.addEventListener('abort', () =>
              reject(new Error(signal.reason?.message ?? 'aborted'))
            );
          })
      });

      await expect(
        client.sendRequestPromise('get', '/auth/me', {})
      ).rejects.toThrow(/timed out|aborted/i);
    });
  });

  describe('sendRequestPromise', () => {
    test('returns the response data', async () => {
      const client = new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () => jsonResponse({ id: 1, title: 'First' })
      });

      await expect(
        client.sendRequestPromise('get', '/api/posts/1', {})
      ).resolves.toEqual({
        id: 1,
        title: 'First'
      });
    });

    test('throws a ClientError built from the error response body', async () => {
      const client = new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () =>
          jsonResponse(
            {
              type: 'urn:appweaver:error:resource-not-found',
              title: 'Resource not found',
              status: 404,
              code: 'RESOURCE_NOT_FOUND',
              detail: 'Post not found'
            },
            404
          )
      });

      await expect(
        client.sendRequestPromise('get', '/api/posts/1', {})
      ).rejects.toMatchObject({
        message: 'Post not found',
        status: 404,
        code: 'RESOURCE_NOT_FOUND'
      });
      await expect(
        client.sendRequestPromise('get', '/api/posts/1', {})
      ).rejects.toBeInstanceOf(ClientError);
    });

    test('falls back to the response status when the body has no problem details', async () => {
      const client = new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () =>
          new Response(JSON.stringify({}), {
            status: 500,
            statusText: 'Internal Server Error',
            headers: { 'Content-Type': 'application/json' }
          })
      });

      await expect(
        client.sendRequestPromise('get', '/api/posts/1', {})
      ).rejects.toMatchObject({
        message: 'Internal Server Error',
        status: 500,
        code: 'REQUEST_FAILED'
      });
    });
  });

  describe('response parsing', () => {
    /** Creates a client answering every request with the body and the headers. */
    const respondWith = (
      body: BodyInit | null,
      headers: Record<string, string> = {},
      status: number = 200
    ) =>
      new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () => new Response(body, { status, headers })
      });

    test.each([
      ['text/html; charset=utf-8', '<!DOCTYPE html><p>Hello</p>'],
      ['text/plain', '{"not":"parsed"}'],
      ['text/csv', 'id,title\n1,First'],
      ['application/xml', '<posts />'],
      ['Application/RSS+XML; charset=utf-8', '<rss version="2.0" />']
    ])('reads a %s response as text', async (contentType, body) => {
      const client = respondWith(body, { 'Content-Type': contentType });

      await expect(
        client.sendRequestPromise('get', '/api/page', {})
      ).resolves.toBe(body);
    });

    test.each([
      ['application/json; charset=utf-8'],
      ['application/problem+json'],
      ['application/octet-stream']
    ])('reads a %s response as JSON', async (contentType) => {
      const client = respondWith('{"id":1}', { 'Content-Type': contentType });

      await expect(
        client.sendRequestPromise('get', '/api/posts/1', {})
      ).resolves.toEqual({ id: 1 });
    });

    test('reads a response without a content type as JSON', async () => {
      const client = respondWith(new Blob(['{"id":1}']));

      const result = await client.sendRequestRawPromise(
        'get',
        '/api/posts/1',
        {}
      );

      expect(result.response.headers.get('Content-Type')).toBeNull();
      expect(result.data).toEqual({ id: 1 });
    });

    test('resolves the data, the headers and the status of a raw text response', async () => {
      const client = respondWith('<p>Hello</p>', {
        'Content-Type': 'text/html',
        ETag: '"1"'
      });

      const { data, error, response } = await client.sendRequestRawPromise(
        'get',
        '/api/page',
        {}
      );

      expect(data).toBe('<p>Hello</p>');
      expect(error).toBeUndefined();
      expect(response.status).toBe(200);
      expect(response.headers.get('ETag')).toBe('"1"');
    });

    test.each([
      ['an empty JSON body', '', { 'Content-Type': 'application/json' }, 200],
      ['no content', null, {}, 204],
      ['a zero content length', '', { 'Content-Length': '0' }, 200]
    ] as const)('resolves %s to no data', async (_, body, headers, status) => {
      const client = respondWith(body, headers, status);

      const result = await client.sendRequestRawPromise(
        'get',
        '/api/posts/1',
        {}
      );

      expect(result.data).toBeUndefined();
      expect(result.error).toBeUndefined();
      await expect(
        client.sendRequestPromise('get', '/api/posts/1', {})
      ).resolves.toBeUndefined();
    });

    test('rejects a JSON response that is not valid JSON', async () => {
      const client = respondWith('<!DOCTYPE html>', {
        'Content-Type': 'application/json'
      });

      await expect(
        client.sendRequestPromise('get', '/api/posts/1', {})
      ).rejects.toThrow(SyntaxError);
    });

    test('reads the response as the parseAs of the request', async () => {
      const json = respondWith('{"id":1}', { 'Content-Type': 'text/plain' });
      const text = respondWith('{"id":1}', {
        'Content-Type': 'application/json'
      });

      await expect(
        json.sendRequestPromise('get', '/api/posts/1', { parseAs: 'json' })
      ).resolves.toEqual({ id: 1 });
      await expect(
        text.sendRequestPromise('get', '/api/posts/1', { parseAs: 'text' })
      ).resolves.toBe('{"id":1}');
      const blob: Blob = await text.sendRequestPromise('get', '/api/posts/1', {
        parseAs: 'blob'
      });
      await expect(blob.text()).resolves.toBe('{"id":1}');
    });

    test.each([
      ['an empty body', {}],
      ['a zero content length', { 'Content-Length': '0' }]
    ])('throws the error of a failed response with %s', async (_, headers) => {
      const client = respondWith('', headers, 502);
      const expected = { status: 502, code: 'REQUEST_FAILED' };

      await expect(
        client.sendRequestPromise('get', '/api/posts/1', {})
      ).rejects.toMatchObject(expected);
      await expect(client.post.find(1)).rejects.toMatchObject(expected);
      await expect(client.post.export({})).rejects.toMatchObject(expected);
      await expect(client.files.public('a.png')).rejects.toMatchObject(
        expected
      );
    });

    test('throws the error of a failed text response', async () => {
      const client = respondWith(
        '<h1>Bad Gateway</h1>',
        { 'Content-Type': 'text/html' },
        502
      );

      const result = await client.sendRequestRawPromise('get', '/api/page', {});

      expect(result.data).toBeUndefined();
      expect(result.error).toBe('<h1>Bad Gateway</h1>');
      await expect(
        client.sendRequestPromise('get', '/api/page', {})
      ).rejects.toMatchObject({ status: 502, code: 'REQUEST_FAILED' });
    });
  });

  describe('sendRequest', () => {
    test('types the request of a route declared whole', async () => {
      const client = new TypedClient({
        baseUrl: 'https://api.test',
        fetch: async () => jsonResponse({ total: 3 })
      });

      const report = await client.sendRequest('get', '/api/reports', {
        params: { query: { year: 2026 } }
      });
      const total: number = report.total;

      expect(total).toBe(3);
    });

    test('types the request and the response of a resource route', async () => {
      const requests: Request[] = [];
      const client = new TypedClient({
        baseUrl: 'https://api.test',
        fetch: async (input) => {
          requests.push(input as Request);
          return new Response(
            JSON.stringify({ status: 404, code: 'RESOURCE_NOT_FOUND' }),
            {
              status: 404,
              headers: { 'Content-Type': 'application/problem+json' }
            }
          );
        }
      });

      const { data, error, response } = await client.sendRequestRaw(
        'get',
        '/api/posts/{id}',
        { params: { path: { id: 7 } } }
      );
      const id: number | undefined = data?.id;
      const code: 'RESOURCE_NOT_FOUND' | undefined = error?.code;

      expect(id).toBeUndefined();
      expect(code).toBe('RESOURCE_NOT_FOUND');
      expect(response.status).toBe(404);
      expect(requests[0].url).toBe('https://api.test/api/posts/7');
      await expect(
        client.sendRequest('get', '/api/posts/{id}', {
          params: { path: { id: 7 } }
        })
      ).rejects.toMatchObject({ code: 'RESOURCE_NOT_FOUND' });

      // @ts-expect-error The path parameters of the route are required
      await client.sendRequestRaw('get', '/api/posts/{id}');
      await client.sendRequestRaw('get', '/api/posts/{id}', {
        // @ts-expect-error The id of a post is a number
        params: { path: { id: 'seven' } }
      });
    });
  });

  describe('sendRequestRawPromise', () => {
    test('returns the data, error and response without throwing', async () => {
      const client = new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () => jsonResponse({ message: 'Forbidden' }, 403)
      });

      const result = await client.sendRequestRawPromise(
        'get',
        '/api/posts/1',
        {}
      );

      expect(result.data).toBeUndefined();
      expect(result.error).toEqual({ message: 'Forbidden' });
      expect(result.response.status).toBe(403);
    });
  });

  describe('module factories', () => {
    test('creates module clients bound to their base path', () => {
      const { client } = createClient();

      expect(client.auth.basePath).toBe('/auth');
      expect(client.post.basePath).toBe('/api/posts');
      expect(client.files.basePath).toBe('/files');
    });

    test('module clients send requests through the base client', async () => {
      const { client, lastRequest } = createClient();

      await client.post.find(5);

      expect(lastRequest().url).toBe('https://api.test/api/posts/5');
    });

    test('sends a GET query with the criteria URL-encoded as query parameters', async () => {
      const { client, lastRequest } = createClient();
      const filter = { name: { _contains: 'a&b=c d/ž' } };

      await client.tag.query({
        filter,
        sort: '-name,id',
        size: 5,
        cursor: null
      });

      const url = new URL(lastRequest().url);
      expect(lastRequest().method).toBe('GET');
      expect(lastRequest().body).toBeNull();
      expect(url.pathname).toBe('/api/tags/query');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        filter: JSON.stringify(filter),
        sort: '-name,id',
        size: '5'
      });
    });

    test('sends a GET aggregate with the selection as a JSON query parameter', async () => {
      const { client, lastRequest } = createClient();

      await client.tag.aggregate({
        select: { id: { count: true } },
        interval: '1d'
      });

      const url = new URL(lastRequest().url);
      expect(lastRequest().method).toBe('GET');
      expect(url.pathname).toBe('/api/tags/aggregate');
      expect(JSON.parse(url.searchParams.get('select')!)).toEqual({
        id: { count: true }
      });
      expect(url.searchParams.get('interval')).toBe('1d');
    });

    test('calls the payments routes, typed by the records of their resources', async () => {
      const { client, lastRequest } = createClient();
      type Operation = keyof typeof client.payments;
      const used: Operation[] = ['subscribe', 'portal', 'basePath'];
      // @ts-expect-error An omitted operation
      const omitted: Operation = 'refund';

      const { subscription, nextAction } = await client.payments.subscribe({
        plan: 'pro'
      });
      // The subscription is the record of its resource, not the one of the answer
      const status: string | undefined = subscription?.status;
      const next: string | undefined = nextAction?.type;

      expect(used).toHaveLength(3);
      expect(omitted).toBe('refund');
      expect([status, next]).toEqual([undefined, undefined]);
      expect(client.payments.basePath).toBe('/api');
      expect(lastRequest().method).toBe('POST');
      expect(lastRequest().url).toBe(
        'https://api.test/api/payment-subscriptions/subscribe'
      );
      expect(await lastRequest().json()).toEqual({ plan: 'pro' });
    });

    test('resolves the raw response of a resource operation', async () => {
      const client = new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () =>
          new Response(JSON.stringify({ id: 5 }), {
            headers: { 'Content-Type': 'application/json', ETag: '"3"' }
          })
      });

      const { data, error, response } = await client.note.raw.find(5);

      expect(data).toEqual({ id: 5 });
      expect(error).toBeUndefined();
      expect(response.status).toBe(200);
      expect(response.headers.get('ETag')).toBe('"3"');
    });

    test('resolves the error of a raw resource operation without throwing', async () => {
      const problem = {
        type: 'urn:appweaver:error:resource-not-found',
        title: 'Resource not found',
        status: 404,
        code: 'RESOURCE_NOT_FOUND',
        detail: 'Note not found'
      };
      const client = new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () => jsonResponse(problem, 404)
      });

      const { data, error, response } = await client.note.raw.find(5);

      expect(data).toBeUndefined();
      expect(error?.code).toBe('RESOURCE_NOT_FOUND');
      expect(response.status).toBe(404);
      await expect(client.note.find(5)).rejects.toBeInstanceOf(ClientError);
    });

    test('keeps sending the query of a POST resource in the body', async () => {
      const { client, lastRequest } = createClient();

      await client.post.query({ size: 5 });

      expect(lastRequest().method).toBe('POST');
      expect(lastRequest().url).toBe('https://api.test/api/posts/query');
      expect(await lastRequest().json()).toEqual({ size: 5 });
    });
  });

  describe('isRouteError', () => {
    const notFound = {
      type: 'urn:appweaver:error:resource-not-found',
      title: 'Resource not found',
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
      detail: 'Post not found'
    };

    /** Returns the error a failing request of the client throws. */
    const caught = async (client: TestClient): Promise<unknown> =>
      client.post.find(1).catch((e) => e);

    test('recognizes the error of a request of the route', async () => {
      const client = new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () => jsonResponse(notFound, 404)
      });

      const error = await caught(client);

      expect(error).toMatchObject({
        route: { method: 'get', path: '/api/posts/{id}' }
      });
      expect(
        client.isRouteError(error, 'get', '/api/posts/{id}' as never)
      ).toBe(true);
    });

    test('rejects the error of another route', async () => {
      const client = new TestClient({
        baseUrl: 'https://api.test',
        fetch: async () => jsonResponse(notFound, 404)
      });

      const error = await caught(client);

      expect(
        client.isRouteError(error, 'delete', '/api/posts/{id}' as never)
      ).toBe(false);
      expect(client.isRouteError(error, 'get', '/api/tags/{id}' as never)).toBe(
        false
      );
    });

    test('rejects an error that is not a ClientError', () => {
      const client = new TestClient({ baseUrl: 'https://api.test' });

      expect(
        client.isRouteError(new Error('x'), 'get', '/api/posts/{id}' as never)
      ).toBe(false);
    });
  });
});
