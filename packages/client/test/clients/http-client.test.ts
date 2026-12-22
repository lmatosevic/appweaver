import {
  HttpClient,
  serializeBody,
  serializePath,
  serializeQuery
} from '../../clients/http-client';
import { FetchClient } from '../../clients/fetch-client';
import { Middleware } from '../../types/http';

type Problem<Code extends string> = {
  headers: { [name: string]: unknown };
  content: { 'application/problem+json': { status: number; code: Code } };
};

type Json<T> = {
  headers: { [name: string]: unknown };
  content: { 'application/json': T };
};

/** The paths of a generated client. */
type Paths = {
  '/posts': {
    get: {
      parameters: { query?: { year?: number } };
      responses: { 200: Json<{ total: number }> };
    };
    post: {
      requestBody: { content: { 'application/json': { title: string } } };
      responses: { 201: Json<{ id: number }> } & { 409: Problem<'CONFLICT'> };
    };
  };
  '/posts/{id}': {
    get: {
      parameters: { path: { id: number } };
      responses: {
        200: Json<{ id: number; position: [number, number] }>;
        404: Problem<'NOT_FOUND'>;
        default: Problem<'UNKNOWN'>;
      };
    };
    patch: {
      parameters: { path: { id: number } };
      requestBody?: { content: { 'application/json': { title?: string } } };
      responses: { 204: { headers: {}; content?: never } };
    };
  };
};

const BASE_URL = 'https://api.test';

/** Creates a client recording its requests, answered with the response. */
function createClient<P extends {} = { [key: string]: any }>(
  respond: (request: Request) => Response | Promise<Response> = () =>
    Response.json({ ok: true })
) {
  const requests: Request[] = [];
  const client = new HttpClient<P>({
    baseUrl: BASE_URL,
    fetch: async (request) => {
      requests.push(request);
      return respond(request);
    }
  });
  return { client, requests, last: () => requests[requests.length - 1] };
}

describe('http-client', () => {
  describe('serializeQuery', () => {
    test.each<[string, Record<string, unknown>, string]>([
      [
        'encodes the values',
        { a: 1, b: 'x y&z', c: false },
        'a=1&b=x%20y%26z&c=false'
      ],
      ['repeats an array', { id: [1, null, 2] }, 'id=1&id=2'],
      ['writes an object by its keys', { f: { a: 'b', c: null } }, 'f[a]=b'],
      [
        'encodes the names',
        { 'a&b': 1, f: { 'c=d': 2 } },
        'a%26b=1&f[c%3Dd]=2'
      ],
      [
        'leaves the empty values out',
        { a: undefined, b: null, c: [], d: {} },
        ''
      ],
      ['keeps an empty string', { a: '' }, 'a=']
    ])('%s', (_, query, expected) => {
      expect(serializeQuery(query)).toBe(expected);
    });

    test('rejects a nested value', () => {
      expect(() => serializeQuery({ f: { a: { b: 1 } } })).toThrow(/nested/);
      expect(() => serializeQuery({ f: [[1]] })).toThrow(/nested/);
    });
  });

  describe('serializePath', () => {
    test.each<[string, Record<string, unknown>, string]>([
      ['/posts/{id}', { id: 7 }, '/posts/7'],
      ['/a/{x}/b/{y}', { x: 'q/w?', y: "$&$1'" }, "/a/q%2Fw%3F/b/%24%26%241'"],
      ['/a/{x}', { x: [1, 'b,c'] }, '/a/1,b%2Cc'],
      ['/files/{*}', { '*': 'a/b.png' }, '/files/a%2Fb.png'],
      ['/a/{x}', {}, '/a/{x}']
    ])('writes the parameters of %s from %j', (path, params, expected) => {
      expect(serializePath(path, params)).toBe(expected);
    });

    test('rejects an object', () => {
      expect(() => serializePath('/a/{x}', { x: { a: 1 } })).toThrow(/nested/);
    });
  });

  describe('serializeBody', () => {
    test('writes JSON, a form, or the form data as it is', () => {
      const form = new FormData();
      const urlEncoded = new Headers({
        'content-type': 'application/x-www-form-urlencoded'
      });

      expect(serializeBody({ a: 1 }, new Headers())).toBe('{"a":1}');
      expect(serializeBody({ a: '1 2' }, urlEncoded)).toBe('a=1+2');
      expect(serializeBody(form, new Headers())).toBe(form);
    });
  });

  describe('request', () => {
    test('sends the method, the URL and the body', async () => {
      const { client, last } = createClient();

      await client.request('post', '/posts/{id}', {
        params: { path: { id: 1 }, query: { draft: true } },
        body: { title: 'First' }
      });

      expect(last().method).toBe('POST');
      expect(last().url).toBe(`${BASE_URL}/posts/1?draft=true`);
      expect(last().headers.get('Content-Type')).toBe('application/json');
      expect(await last().json()).toEqual({ title: 'First' });
    });

    test('sends no content type without a body', async () => {
      const { client, last } = createClient();

      await client.request('post', '/posts');

      expect(last().headers.has('Content-Type')).toBe(false);
    });

    test('leaves the content type of a form to its boundary', async () => {
      const { client, last } = createClient();
      const body = new FormData();
      body.append('title', 'First');

      await client.request('post', '/posts', { body });

      expect(last().headers.get('Content-Type')).toMatch(
        /^multipart\/form-data; ?boundary=/
      );
    });

    test('merges the headers, the ones of the parameters winning', async () => {
      const { client, last } = createClient();

      await client.request('post', '/posts', {
        body: {},
        headers: { A: '1', B: ['x', 'y'], C: undefined, 'Content-Type': null },
        params: { header: { a: 2 } }
      });
      expect(last().headers.get('A')).toBe('2');
      expect(last().headers.get('B')).toBe('x, y');
      expect(last().headers.has('C')).toBe(false);
      expect(last().headers.get('Content-Type')).not.toBe('application/json');

      await client.request('get', '/posts', { headers: [['A', '1']] });
      expect(last().headers.get('A')).toBe('1');

      await client.request('get', '/posts', {
        headers: new Headers({ A: '3' })
      });
      expect(last().headers.get('A')).toBe('3');
    });

    test('takes the base URL, the fetch and the serializers of a request', async () => {
      const { client, requests } = createClient();
      const urls: string[] = [];

      await client.request('post', '/posts', {
        baseUrl: 'https://other.test/',
        body: 1,
        params: { path: {}, query: {} },
        pathSerializer: (path: string) => `${path}/own`,
        querySerializer: () => '?q=own',
        bodySerializer: (body: number) => `own ${body}`,
        fetch: async (request: Request) => {
          urls.push(request.url, await request.text());
          return Response.json({});
        }
      });

      expect(requests).toEqual([]);
      expect(urls).toEqual(['https://other.test/posts/own?q=own', 'own 1']);
    });

    test('passes the options of the request on to fetch', async () => {
      const { client, last } = createClient();
      const controller = new AbortController();

      await client.request('get', '/posts', {
        credentials: 'include',
        next: { revalidate: 60 },
        signal: controller.signal
      });
      controller.abort();

      expect(last().credentials).toBe('include');
      expect(last()).toHaveProperty('next', { revalidate: 60 });
      expect(last().signal.aborted).toBe(true);
    });

    test('sends with the global fetch by default', async () => {
      const fetch = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(Response.json({ id: 1 }));

      const client = new HttpClient();
      const { data } = await client.GET(`${BASE_URL}/posts`);

      expect(data).toEqual({ id: 1 });
      expect(fetch).toHaveBeenCalledTimes(1);
      fetch.mockRestore();
    });

    test.each([
      ['/posts/{id}', '..'],
      ['/posts/{id}/comments', '..'],
      ['/posts/{id}', '.'],
      ['/files/public/../protected/a.png', ''],
      ['/files/public/%2E%2e/a.png', ''],
      ['/files/public/a\\..\\b.png', ''],
      ['/files/public/.\t./a.png', '']
    ])(
      'rejects a request of %s reaching another route with "%s"',
      async (path, id) => {
        const { client, requests } = createClient();

        await expect(
          client.request('get', path, { params: { path: { id } } })
        ).rejects.toThrow(/dot segment/);
        expect(requests).toEqual([]);
      }
    );

    test.each([
      ['/posts/{id}', '...', '/posts/...'],
      ['/posts/{id}', '../a', '/posts/..%2Fa'],
      ['/posts/{id}.json', '..', '/posts/...json'],
      ['/files/a..b/.env?path=../c', '', '/files/a..b/.env?path=../c']
    ])('sends %s with "%s"', async (path, id, expected) => {
      const { client, last } = createClient();

      await client.request('get', path, { params: { path: { id } } });

      expect(last().url).toBe(BASE_URL + expected);
    });
  });

  describe('methods', () => {
    test.each([
      'GET',
      'PUT',
      'POST',
      'DELETE',
      'OPTIONS',
      'HEAD',
      'PATCH'
    ] as const)('%s sends its method', async (method) => {
      const { client, last } = createClient();
      const send = client[method];

      await send('/posts/{id}', { params: { path: { id: 1 } } });

      expect(last().method).toBe(method);
      expect(last().url).toBe(`${BASE_URL}/posts/1`);
    });

    test('types the request and the response by the route', async () => {
      const { client } = createClient<Paths>(() =>
        Response.json({ id: 1, position: [1, 2] })
      );

      const { data, error } = await client.GET('/posts/{id}', {
        params: { path: { id: 1 } }
      });
      const position: [number, number] | undefined = data?.position;
      const code: 'NOT_FOUND' | 'UNKNOWN' | undefined = error?.code;
      // @ts-expect-error The code is not any
      const wrong: 'OTHER' | undefined = error?.code;
      expect([position, code, wrong]).toEqual([[1, 2], undefined, undefined]);

      const blob = await client.GET('/posts/{id}', {
        params: { path: { id: 1 } },
        parseAs: 'blob'
      });
      const size: number | undefined = blob.data?.size;
      expect(size).toBeGreaterThan(0);

      await client.GET('/posts');
      await client.POST('/posts', { body: { title: 'First' } });
      await client.PATCH('/posts/{id}', { params: { path: { id: 1 } } });

      // @ts-expect-error The path parameters of the route are required
      await client.GET('/posts/{id}');
      // @ts-expect-error The body of the route is required
      await client.POST('/posts');
      // @ts-expect-error The title is a string
      await client.POST('/posts', { body: { title: 1 } });
      // @ts-expect-error The year is a number
      await client.GET('/posts', { params: { query: { year: '2026' } } });
      // @ts-expect-error The route has no such method
      await client.PUT('/posts');
      // @ts-expect-error The API has no such route
      await client.GET('/tags');
    });
  });

  describe('response', () => {
    const respond = (body: BodyInit | null, init: ResponseInit = {}) =>
      createClient(() => new Response(body, init)).client;

    test.each<[string, BodyInit | null, ResponseInit, unknown]>([
      [
        'JSON',
        '{"id":1}',
        { headers: { 'Content-Type': 'application/json' } },
        { id: 1 }
      ],
      ['a text', '<p>', { headers: { 'Content-Type': 'text/html' } }, '<p>'],
      [
        'an XML',
        '<a/>',
        { headers: { 'Content-Type': 'application/xml' } },
        '<a/>'
      ],
      [
        'an SVG',
        '<svg/>',
        { headers: { 'Content-Type': 'image/svg+xml' } },
        '<svg/>'
      ],
      ['a body without a content type', new Blob(['[1]']), {}, [1]],
      ['an empty body', new Blob([]), {}, undefined],
      ['no content', null, { status: 204 }, undefined],
      ['no length', '', { headers: { 'Content-Length': '0' } }, undefined]
    ])('reads %s', async (_, body, init, expected) => {
      const { data, error, response } = await respond(body, init).GET('/');

      expect(data).toEqual(expected);
      expect(error).toBeUndefined();
      expect(response.ok).toBe(true);
    });

    test('reads the body as the parseAs', async () => {
      const client = respond('{"id":1}', {
        headers: { 'Content-Type': 'text/plain' }
      });

      const json = await client.GET('/', { parseAs: 'json' });
      const text = await client.GET('/', { parseAs: 'text' });
      const buffer = await client.GET('/', { parseAs: 'arrayBuffer' });
      const stream = await client.GET('/', { parseAs: 'stream' });

      expect(json.data).toEqual({ id: 1 });
      expect(text.data).toBe('{"id":1}');
      expect(buffer.data?.byteLength).toBe(8);
      expect(stream.data).toBe(stream.response.body);
      expect(stream.response.bodyUsed).toBe(false);
    });

    test('reads nothing of a HEAD response', async () => {
      const { client } = createClient(() => new Response(null));

      expect((await client.HEAD('/')).data).toBeUndefined();
    });

    test.each<[string, BodyInit | null, ResponseInit, unknown]>([
      ['a problem', '{"code":"X"}', { status: 404 }, { code: 'X' }],
      ['a text', 'Bad Gateway', { status: 502 }, 'Bad Gateway'],
      [
        'no length',
        '',
        { status: 502, headers: { 'Content-Length': '0' } },
        undefined
      ]
    ])('reads the error of %s', async (_, body, init, expected) => {
      const { data, error } = await respond(body, init).GET('/', {
        parseAs: 'blob'
      });

      expect(data).toBeUndefined();
      expect(error).toEqual(expected);
    });
  });

  describe('use', () => {
    /** Creates a middleware recording its calls. */
    const recorder = (
      calls: string[],
      name: string,
      hooks: Middleware = {}
    ): Middleware => ({
      onRequest: (context) => {
        calls.push(`${name} request`);
        return hooks.onRequest?.(context);
      },
      onResponse: (context) => {
        calls.push(`${name} response ${context.response.status}`);
        return hooks.onResponse?.(context);
      },
      onError: (context) => {
        calls.push(`${name} error ${(context.error as Error).message}`);
        return hooks.onError?.(context);
      }
    });

    const failing = () => createClient(() => Promise.reject(new Error('down')));

    test('calls the middlewares in order, and in reverse for the response', async () => {
      const { client } = createClient();
      const calls: string[] = [];
      client.use(recorder(calls, 'a'), recorder(calls, 'b'));

      await client.GET('/', { middleware: [recorder(calls, 'own')] });

      expect(calls).toEqual([
        'a request',
        'b request',
        'own request',
        'own response 200',
        'b response 200',
        'a response 200'
      ]);
    });

    test('describes the request to the middlewares', async () => {
      const { client } = createClient();
      const onRequest = jest.fn();
      client.use({ onRequest });

      await client.GET('/posts/{id}', {
        baseUrl: `${BASE_URL}/`,
        params: { path: { id: 1 } },
        parseAs: 'text'
      });

      expect(onRequest).toHaveBeenCalledWith({
        request: expect.any(Request),
        schemaPath: '/posts/{id}',
        params: { path: { id: 1 } },
        id: expect.any(String),
        options: expect.objectContaining({
          baseUrl: BASE_URL,
          parseAs: 'text'
        })
      });
    });

    test('sends the request and answers with the response they return', async () => {
      const { client, last } = createClient();
      client.use({
        onRequest: () => new Request('https://other.test/'),
        onResponse: () => Response.json({ replaced: true })
      });

      const { data } = await client.GET('/');

      expect(last().url).toBe('https://other.test/');
      expect(data).toEqual({ replaced: true });
    });

    test('answers with the response of a request hook without sending', async () => {
      const { client, requests } = createClient();
      const calls: string[] = [];
      client.use(
        recorder(calls, 'a', {
          onRequest: () => Response.json({ cached: true })
        }),
        recorder(calls, 'b')
      );

      const { data } = await client.GET('/');

      expect(data).toEqual({ cached: true });
      expect(requests).toEqual([]);
      expect(calls).toEqual(['a request']);
    });

    test('throws the error of a request, or the one a hook returns', async () => {
      const { client } = failing();
      await expect(client.GET('/')).rejects.toThrow('down');

      const calls: string[] = [];
      client.use(
        recorder(calls, 'a'),
        recorder(calls, 'b', { onError: () => new Error('replaced') })
      );

      await expect(client.GET('/')).rejects.toThrow('replaced');
      expect(calls.slice(2)).toEqual(['b error down', 'a error replaced']);
    });

    test('answers with the response of an error hook', async () => {
      const { client } = failing();
      const calls: string[] = [];
      client.use(
        recorder(calls, 'a'),
        recorder(calls, 'b', { onError: () => Response.json({ offline: 1 }) })
      );

      const { data } = await client.GET('/');

      expect(data).toEqual({ offline: 1 });
      expect(calls.slice(2)).toEqual([
        'b error down',
        'b response 200',
        'a response 200'
      ]);
    });
  });

  describe('eject', () => {
    test('removes a middleware', async () => {
      const { client } = createClient();
      const removed: Middleware = { onRequest: jest.fn() };
      const kept: Middleware = { onRequest: jest.fn() };
      client.use(removed, kept);

      client.eject(removed, { onRequest: jest.fn() });
      await client.GET('/');

      expect(removed.onRequest).not.toHaveBeenCalled();
      expect(kept.onRequest).toHaveBeenCalledTimes(1);
    });
  });

  describe('getClient', () => {
    test('sends through the middlewares of the client', async () => {
      const requests: Request[] = [];
      const client = new FetchClient<Paths>({
        baseUrl: BASE_URL,
        auth: { jwt: 'token' },
        fetch: async (request) => {
          requests.push(request as Request);
          return Response.json({ total: 3 });
        }
      });

      const { data } = await client.getClient().GET('/posts');
      const total: number | undefined = data?.total;

      expect(total).toBe(3);
      expect(requests[0].headers.get('Authorization')).toBe('Bearer token');
    });
  });
});
