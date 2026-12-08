import { Type } from 'typebox';
import {
  FetchClient,
  ClientConfig,
  RealtimeClientOptions
} from '@appweaver/client';
import { configOverrides, Events } from '@appweaver/common';
import { inject } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { createModel } from '@appweaver/data';
import { linkModels, recordTelemetry, resetContext } from '@appweaver/testing';
import { createRealtimeAction } from '../../action';
import { createChannel } from '../../channel';
import { createStream } from '../../stream/create-stream';
import { Channel, RealtimeCloseCode } from '../../types';
import {
  RealtimeServer,
  startRealtimeServer
} from '../fixtures/realtime-server';

type Realtime = {
  channels: {
    news: { payload: { title: string }; params: { topic?: string } };
  };
  resources: { Post: { actions: 'create' | 'update'; record: { id: number } } };
  actions: {
    double: { payload: { a: number }; response: { double: number } };
    note: { payload: { text: string }; response: void };
    assistant: {
      payload: { prompt: string };
      response: { tokens: number };
      chunk: string;
    };
    echo: { payload: { slow?: boolean }; response: string[]; input: string };
    bytes: { payload: object; response: number; input: Uint8Array };
  };
  streams: {
    room: { chunk: string; params: undefined };
    radio: { chunk: Uint8Array; params: undefined };
  };
};

class TestClient extends FetchClient {
  public realtime = this.realtimeClient<Realtime>('/api/realtime');
}

const user = { id: 1, email: 'user@test.com', enabled: true, roles: [] };

const waitFor = async (check: () => boolean, timeout = 2000) => {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('Condition not met');
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

describe('RealtimeClient', () => {
  let app: RealtimeServer;
  let client: TestClient;
  let news: Channel;
  let notes: string[];

  const createClient = (
    realtime: RealtimeClientOptions = {},
    options: Partial<ClientConfig> = {}
  ) => {
    const config: ClientConfig = {
      ...options,
      baseUrl: app.url.replace('/api/realtime', ''),
      middlewares: [
        {
          onRequest: ({ request }) => {
            request.headers.set('x-user', JSON.stringify(user));
            request.headers.set('authorization', 'Bearer test');
            return request;
          }
        }
      ],
      realtime: { reconnectDelay: 50, ...realtime }
    };
    return new TestClient(config);
  };

  beforeEach(async () => {
    resetContext();
    notes = [];
    createModel({ name: 'Post', scalars: { title: { type: 'string' } } });
    linkModels();
    context.resource.routes.set('Post', {
      config: { modelName: 'Post', events: { actions: ['create', 'update'] } },
      basePath: 'posts',
      handler: () => undefined
    } as never);
    context.resource.services.set('Post', {
      checkEventAccess: async () => true
    } as never);
    news = createChannel({
      name: 'news',
      payload: Type.Object({ title: Type.String() }),
      params: Type.Object({ topic: Type.Optional(Type.String()) })
    });
    createRealtimeAction({
      name: 'double',
      payload: Type.Object({ a: Type.Integer() }),
      handler: ({ a }) => ({ double: a * 2 })
    });
    createRealtimeAction({
      name: 'note',
      payload: Type.Object({ text: Type.String() }),
      handler: ({ text }) => {
        notes.push(text);
      }
    });
    app = await startRealtimeServer();
    await app.gateway.onReady();
  });

  afterEach(async () => {
    client?.realtime.disconnect();
    await app.close();
  });

  test('sends the traceparent of the client with its WebSocket actions', async () => {
    const telemetry = recordTelemetry();
    client = createClient(
      { transport: 'websocket' },
      {
        traceparent: () =>
          '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'
      }
    );

    await client.realtime.send('double', { a: 1 });
    client.realtime.emit('note', { text: 'hello' });
    await waitFor(() => notes.length === 1);

    for (const name of ['double', 'note']) {
      expect(
        telemetry.span(`realtime action ${name}`).parentSpanContext?.spanId
      ).toBe('b7ad6b7169203331');
    }
    await telemetry.stop();
  });

  describe.each(['websocket', 'sse'] as const)('over %s', (transport) => {
    beforeEach(() => {
      client = createClient({ transport });
    });

    test('receives the events of its subscriptions', async () => {
      const received: unknown[] = [];
      const subscription = client.realtime.subscribe('news', (payload, meta) =>
        received.push([payload, meta.channel])
      );
      const posts: unknown[] = [];
      const postSubscription = client.realtime.on(
        'Post',
        (event) => posts.push([event.action, event.current]),
        { action: 'update' }
      );

      await Promise.all([subscription.ready, postSubscription.ready]);
      await news.publish({ title: 'Hello' });
      inject(Events).emitResourceEvent('Post', 'create', {
        current: { id: 1, title: 'A' }
      });
      inject(Events).emitResourceEvent('Post', 'update', {
        current: { id: 1, title: 'B' }
      });
      await waitFor(() => received.length === 1 && posts.length === 1);

      expect(client.realtime.transport).toBe(transport);
      expect(client.realtime.state).toBe('open');
      expect(received).toEqual([[{ title: 'Hello' }, 'news']]);
      expect(posts).toEqual([['update', { id: 1, title: 'B' }]]);
    });

    test('stops receiving after unsubscribing', async () => {
      const received: unknown[] = [];
      const subscription = client.realtime.subscribe('news', (payload) =>
        received.push(payload)
      );
      const kept: unknown[] = [];
      const keptSubscription = client.realtime.subscribe('news', (payload) =>
        kept.push(payload)
      );
      await Promise.all([subscription.ready, keptSubscription.ready]);

      subscription.unsubscribe();
      // The server drops the subscription, over SSE on a restarted stream
      await waitFor(
        () =>
          client.realtime.state === 'open' &&
          app.gateway.connections.size === 1 &&
          [...app.gateway.connections.values()][0].subscriptions.size === 1
      );
      await news.publish({ title: 'Ignored' });
      // Delivered on the same connection, so the removed one had it by now
      await waitFor(() => kept.length === 1);

      expect(received).toEqual([]);
    });

    test('rejects a refused subscription', async () => {
      const errors: string[] = [];
      client.realtime.onError((e) => errors.push(e.code));

      const subscription = client.realtime.subscribe(
        'missing' as 'news',
        () => undefined
      );

      await expect(subscription.ready).rejects.toMatchObject({
        status: 404,
        code: 'REALTIME_CHANNEL_UNKNOWN'
      });
      expect(errors).toContain('REALTIME_CHANNEL_UNKNOWN');
    });

    test('calls the actions with and without their results', async () => {
      const result = await client.realtime.send('double', { a: 21 });
      client.realtime.emit('note', { text: 'hello' });
      await waitFor(() => notes.length === 1);

      expect(result).toEqual({ double: 42 });
      expect(notes).toEqual(['hello']);
      await expect(
        client.realtime.send('double', { a: 'x' as never })
      ).rejects.toMatchObject({ code: 'REALTIME_PAYLOAD_INVALID' });
    });

    test('reconnects with its subscriptions', async () => {
      const received: unknown[] = [];
      const states: string[] = [];
      client.realtime.onStateChange((state) => states.push(state));
      await client.realtime.subscribe('news', (payload) =>
        received.push(payload)
      ).ready;
      const first = client.realtime.connectionId;

      app.gateway.closeAll(RealtimeCloseCode.Reauthenticate, 'Expired');
      await waitFor(
        () =>
          client.realtime.state === 'open' &&
          client.realtime.connectionId !== first &&
          app.gateway.connections.size === 1 &&
          [...app.gateway.connections.values()][0].subscriptions.size === 1
      );
      await news.publish({ title: 'Again' });
      await waitFor(() => received.length === 1);

      expect(states).toContain('reconnecting');
      expect(received).toEqual([{ title: 'Again' }]);
    });
  });

  describe.each(['websocket', 'sse'] as const)(
    'restarting servers over %s',
    (transport) => {
      afterEach(() => {
        jest.restoreAllMocks();
      });

      test('reconnects at once to a restarting server', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0);
        client = createClient({ transport, reconnectDelay: 10000 });
        const received: unknown[] = [];
        await client.realtime.subscribe('news', (payload) =>
          received.push(payload)
        ).ready;
        const first = client.realtime.connectionId;

        app.gateway.closeAll(RealtimeCloseCode.ServiceRestart, 'Restarting');
        await waitFor(
          () =>
            client.realtime.state === 'open' &&
            client.realtime.connectionId !== first &&
            [...app.gateway.connections.values()][0]?.subscriptions.size === 1
        );
        await news.publish({ title: 'Back' });
        await waitFor(() => received.length === 1);

        expect(received).toEqual([{ title: 'Back' }]);
      });

      test('waits a randomized backoff after a lost connection', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0);
        client = createClient({ transport, reconnectDelay: 100 });
        await client.realtime.subscribe('news', () => undefined).ready;
        const first = client.realtime.connectionId;
        const lost = Date.now();

        app.gateway.closeAll(RealtimeCloseCode.GoingAway, 'Gone');
        await waitFor(
          () =>
            client.realtime.state === 'open' &&
            client.realtime.connectionId !== first
        );

        // Half the delay, with the lowest random value
        expect(Date.now() - lost).toBeGreaterThanOrEqual(45);
      });
    }
  );

  test('observes a channel', async () => {
    client = createClient();
    const received: unknown[] = [];

    const subscription = client.realtime
      .observe('news', { topic: 'a' })
      .subscribe({ next: (payload) => received.push(payload) });
    await waitFor(
      () => [...app.gateway.connections.values()][0]?.subscriptions.size === 1
    );
    await news.publish({ title: 'Observed' });
    await waitFor(() => received.length === 1);
    subscription.unsubscribe();

    expect(received).toEqual([{ title: 'Observed' }]);
  });

  test('reports a refused ticket', async () => {
    client = new TestClient({
      baseUrl: app.url.replace('/api/realtime', ''),
      realtime: { reconnect: false }
    });

    await expect(client.realtime.connect()).rejects.toMatchObject({
      status: 401
    });
  });

  test('rejects the pending actions when disconnected', async () => {
    let started = false;
    createRealtimeAction({
      name: 'slow',
      payload: Type.Object({}),
      handler: () => {
        started = true;
        return new Promise((resolve) => setTimeout(resolve, 1000));
      }
    });
    client = createClient();
    await client.realtime.connect();

    const pending = client.realtime.send('slow' as 'double', {} as never);
    await waitFor(() => started);
    client.realtime.disconnect();

    await expect(pending).rejects.toMatchObject({ code: 'REQUEST_FAILED' });
    expect(client.realtime.state).toBe('idle');
  });

  describe('streams', () => {
    let gate: Promise<void>;
    let release: () => void;
    let signals: AbortSignal[];

    beforeEach(() => {
      gate = new Promise((resolve) => (release = resolve));
      signals = [];
      createRealtimeAction({
        name: 'assistant',
        payload: Type.Object({ prompt: Type.String() }),
        stream: { codec: 'text' },
        async *handler({ prompt }, { signal }) {
          signals.push(signal!);
          if (prompt === 'fail') {
            throw new Error('failed');
          }
          yield 'Hello';
          if (prompt === 'wait') {
            await gate;
          }
          yield ' world';
          return { tokens: 2 };
        }
      });
    });

    describe.each(['websocket', 'sse'] as const)('over %s', (transport) => {
      beforeEach(() => {
        client = createClient({ transport });
      });

      test('reads the chunks and the result of a streaming action', async () => {
        const call = client.realtime.call('assistant', { prompt: 'p' });
        const listened: string[] = [];
        call.onChunk((chunk) => listened.push(chunk));
        const chunks: string[] = [];

        for await (const chunk of call) {
          chunks.push(chunk);
        }

        expect(chunks).toEqual(['Hello', ' world']);
        expect(listened).toEqual(['Hello', ' world']);
        await expect(call.result).resolves.toEqual({ tokens: 2 });
        expect(call.stream).toMatchObject({ codec: 'text' });
        expect(await call[Symbol.asyncIterator]().next()).toEqual({
          done: true,
          value: undefined
        });
      });

      test('cancels a streaming action', async () => {
        const call = client.realtime.call('assistant', { prompt: 'wait' });
        const iterator = call[Symbol.asyncIterator]();
        await iterator.next();

        await iterator.return!();
        call.cancel();
        await waitFor(() => signals[0]?.aborted === true);

        await expect(call.result).rejects.toMatchObject({
          code: 'REQUEST_FAILED'
        });
        expect(await iterator.next()).toEqual({ done: true, value: undefined });
      });

      test('throws the error of a streaming action', async () => {
        const call = client.realtime.call('assistant', { prompt: 'fail' });

        await expect(
          (async () => {
            for await (const _ of call) {
              // Fails before a chunk
            }
          })()
        ).rejects.toMatchObject({ status: 500 });
        await expect(call.result).rejects.toMatchObject({ status: 500 });
      });

      test('rejects a refused streaming action', async () => {
        const call = client.realtime.call('assistant', { prompt: 1 } as never);

        await expect(call.result).rejects.toMatchObject({
          status: 400,
          code: 'REALTIME_PAYLOAD_INVALID'
        });
      });

      test('receives the streams of a key', async () => {
        const radio = createStream({ name: 'radio', codec: 'binary' });
        const events: unknown[] = [];
        const subscription = client.realtime.stream(
          'radio',
          {
            onStart: (stream) => events.push(['start', stream.key]),
            onChunk: (chunk, meta) => events.push([chunk, meta.sync]),
            onEnd: (result) => events.push(['end', result])
          },
          { key: 'jazz' }
        );
        await subscription.ready;

        radio.open('rock').write(new Uint8Array([9]));
        const writer = radio.open('jazz');
        writer.write(new Uint8Array([1, 2]), { sync: true });
        writer.end('done');
        await waitFor(() => events.length === 3);

        expect(events).toEqual([
          ['start', 'jazz'],
          [new Uint8Array([1, 2]), true],
          ['end', 'done']
        ]);
      });
    });

    describe('inputs', () => {
      beforeEach(() => {
        createRealtimeAction({
          name: 'echo',
          payload: Type.Object({ slow: Type.Optional(Type.Boolean()) }),
          input: { codec: 'text' },
          async handler({ slow }, { input }) {
            const chunks: string[] = [];
            for await (const chunk of input!) {
              chunks.push(chunk);
              if (slow) {
                await new Promise((resolve) => setTimeout(resolve, 5));
              }
            }
            return chunks;
          }
        });
        createRealtimeAction({
          name: 'bytes',
          payload: Type.Object({}),
          input: { codec: 'binary' },
          async handler(_, { input }) {
            let total = 0;
            for await (const chunk of input!) {
              total += chunk.length;
            }
            return total;
          }
        });
      });

      test('streams an input written by the client, paced by the server', async () => {
        configOverrides.REALTIME_STREAM_INPUT_WINDOW = '200B';
        client = createClient();
        const call = client.realtime.call('echo', { slow: true });

        const chunks = Array.from({ length: 8 }, (_, i) =>
          String(i).repeat(40)
        );
        await Promise.all(chunks.map((chunk) => call.input.write(chunk)));
        call.input.end();

        await expect(call.result).resolves.toEqual(chunks);
        await expect(call.input.write('late')).rejects.toMatchObject({
          code: 'REQUEST_FAILED'
        });
        delete configOverrides.REALTIME_STREAM_INPUT_WINDOW;
      });

      test('pipes an iterable of bytes as the input', async () => {
        client = createClient();
        async function* microphone() {
          yield new Uint8Array([1, 2]);
          yield new Uint8Array([3]);
        }

        const call = client.realtime.call('bytes', {}, { input: microphone() });

        await expect(call.result).resolves.toBe(3);
      });

      test('pipes a readable stream as the input', async () => {
        client = createClient();
        const source = new ReadableStream<string>({
          start(controller) {
            controller.enqueue('a');
            controller.enqueue('b');
            controller.close();
          }
        });

        const call = client.realtime.call('echo', {}, { input: source });

        await expect(call.result).resolves.toEqual(['a', 'b']);
      });

      test('cancels the call of a failing source', async () => {
        client = createClient();
        // eslint-disable-next-line require-yield
        async function* failing(): AsyncGenerator<string> {
          throw new Error('Microphone lost');
        }

        const call = client.realtime.call('echo', {}, { input: failing() });

        await expect(call.result).rejects.toMatchObject({
          code: 'REQUEST_FAILED'
        });
      });

      test('refuses a chunk larger than the window', async () => {
        configOverrides.REALTIME_STREAM_INPUT_WINDOW = '100B';
        client = createClient();
        const call = client.realtime.call('echo', {});

        await expect(call.input.write('x'.repeat(200))).rejects.toMatchObject({
          code: 'REQUEST_FAILED'
        });
        call.cancel();
        delete configOverrides.REALTIME_STREAM_INPUT_WINDOW;
      });

      test('fails a call whose input is streaming when the connection is lost', async () => {
        client = createClient();
        const call = client.realtime.call('echo', {});
        await call.input.write('a');
        const first = client.realtime.connectionId;

        app.gateway.closeAll(RealtimeCloseCode.Reauthenticate, 'Expired');

        await expect(call.result).rejects.toMatchObject({
          code: 'REQUEST_FAILED'
        });
        await waitFor(
          () =>
            client.realtime.state === 'idle' ||
            client.realtime.connectionId !== first
        );
      });

      test('refuses an input over SSE', async () => {
        client = createClient({ transport: 'sse' });
        async function* source() {
          yield 'a';
        }

        const piped = client.realtime.call('echo', {}, { input: source() });
        const written = client.realtime.call('assistant', { prompt: 'p' });

        await expect(piped.result).rejects.toMatchObject({
          code: 'REQUEST_FAILED'
        });
        await expect(written.input.write('a')).rejects.toMatchObject({
          code: 'REQUEST_FAILED'
        });
        await written.result;
      });
    });

    test('reports the error of a stream of a key', async () => {
      client = createClient();
      const room = createStream({ name: 'room' });
      const errors: unknown[] = [];
      await client.realtime.stream('room', {
        onError: (error) => errors.push(error.status)
      }).ready;

      room.open('').error(new Error('failed'));
      await waitFor(() => errors.length === 1);

      expect(errors).toEqual([500]);
    });

    test('resumes a streaming action after a reconnection', async () => {
      client = createClient();
      const call = client.realtime.call('assistant', { prompt: 'wait' });
      const chunks: string[] = [];
      call.onChunk((chunk) => chunks.push(chunk));
      await waitFor(() => chunks.length === 1);
      const first = client.realtime.connectionId;

      app.gateway.closeAll(RealtimeCloseCode.Reauthenticate, 'Expired');
      await waitFor(
        () =>
          client.realtime.state === 'open' &&
          client.realtime.connectionId !== first &&
          [...app.gateway.connections.values()][0]?.subscriptions.size === 1
      );
      release();

      await expect(call.result).resolves.toEqual({ tokens: 2 });
      expect(chunks).toEqual(['Hello', ' world']);
    });

    test('resumes a stream of a key after a reconnection', async () => {
      client = createClient();
      const room = createStream({ name: 'room' });
      const chunks: unknown[] = [];
      await client.realtime.stream('room', {
        onChunk: (chunk, meta) => chunks.push([chunk, meta.gap])
      }).ready;
      const writer = room.open('');
      writer.write('a');
      await waitFor(() => chunks.length === 1);
      const first = client.realtime.connectionId;

      app.gateway.closeAll(RealtimeCloseCode.Reauthenticate, 'Expired');
      writer.write('b');
      await waitFor(
        () =>
          client.realtime.state === 'open' &&
          client.realtime.connectionId !== first
      );
      await waitFor(() => chunks.length === 2);
      writer.write('c');
      await waitFor(() => chunks.length === 3);

      expect(chunks).toEqual([
        ['a', false],
        ['b', false],
        ['c', false]
      ]);
    });

    test('fails a streaming action when the connection is lost without reconnecting', async () => {
      client = createClient({ reconnect: false });
      await client.realtime.connect();
      const call = client.realtime.call('assistant', { prompt: 'wait' });
      await waitFor(() => signals.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 20));

      app.gateway.closeAll(RealtimeCloseCode.GoingAway, 'Bye');

      await expect(call.result).rejects.toMatchObject({
        code: 'REQUEST_FAILED'
      });
    });

    test('fails the streaming actions when disconnected', async () => {
      client = createClient();
      const call = client.realtime.call('assistant', { prompt: 'wait' });
      await waitFor(() => signals.length === 1);

      client.realtime.disconnect();

      await expect(call.result).rejects.toMatchObject({
        code: 'REQUEST_FAILED'
      });
    });

    test('fails a streaming action whose connection fails', async () => {
      client = new TestClient({
        baseUrl: app.url.replace('/api/realtime', ''),
        realtime: { reconnect: false }
      });

      await expect(
        client.realtime.call('assistant', { prompt: 'p' }).result
      ).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('anonymous connections', () => {
    beforeEach(() => {
      configOverrides.REALTIME_ANONYMOUS_ENABLED = true;
      createChannel({
        name: 'prices',
        payload: Type.Object({ price: Type.Number() }),
        public: true
      });
    });

    afterEach(() => {
      delete configOverrides.REALTIME_ANONYMOUS_ENABLED;
    });

    test('connects anonymously until the user logs in', async () => {
      let loggedIn = false;
      client = new TestClient({
        baseUrl: app.url.replace('/api/realtime', ''),
        middlewares: [
          {
            onRequest: ({ request }) => {
              if (loggedIn) {
                request.headers.set('x-user', JSON.stringify(user));
                request.headers.set('authorization', 'Bearer test');
              }
              return request;
            }
          }
        ],
        realtime: { anonymous: 'auto' }
      });
      const prices: unknown[] = [];

      await client.realtime.subscribe('prices' as 'news', (payload) =>
        prices.push(payload)
      ).ready;
      const anonymous = client.realtime.authenticated;
      const denied = client.realtime.subscribe('news', () => undefined).ready;
      await expect(denied).rejects.toMatchObject({
        code: 'REALTIME_SUBSCRIPTION_DENIED'
      });

      loggedIn = true;
      await client.realtime.reconnect();
      await client.realtime.subscribe('news', () => undefined).ready;
      const connection = [...app.gateway.connections.values()][0];

      expect(anonymous).toBe(false);
      expect(client.realtime.authenticated).toBe(true);
      expect(app.gateway.connections.size).toBe(1);
      expect(connection.user).toMatchObject({ id: 1 });
      expect(connection.subscriptions.size).toBe(2);
    });

    test('fails to connect when the ticket is refused otherwise', async () => {
      client = new TestClient({
        baseUrl: app.url.replace('/api/realtime', ''),
        realtime: { reconnect: false }
      });

      await expect(client.realtime.connect()).rejects.toMatchObject({
        status: 401
      });
      expect(client.realtime.authenticated).toBe(false);
    });

    test('fails on a refused ticket of another status', async () => {
      client = new TestClient({
        baseUrl: 'http://127.0.0.1:1',
        realtime: { anonymous: 'auto', reconnect: false }
      });

      await expect(client.realtime.connect()).rejects.toBeDefined();
    });
  });

  describe.each(['websocket', 'sse'] as const)(
    'recovery over %s',
    (transport) => {
      test('retries a connection failing for a while', async () => {
        let failures = 1;
        const errors: string[] = [];
        client = new TestClient({
          baseUrl: app.url.replace('/api/realtime', ''),
          fetch: (input, init) => {
            if (failures > 0) {
              failures--;
              return Promise.reject(new TypeError('Network down'));
            }
            const request = new Request(input, init);
            request.headers.set('x-user', JSON.stringify(user));
            request.headers.set('authorization', 'Bearer test');
            return fetch(request);
          },
          realtime: { transport, reconnectDelay: 20 }
        });
        client.realtime.onError((e) => errors.push(e.message));

        await client.realtime.subscribe('news', () => undefined).ready;

        expect(client.realtime.state).toBe('open');
        expect(errors).toEqual(['Network down']);
      });

      test('fails the subscriptions of a refused connection', async () => {
        client = new TestClient({
          baseUrl: app.url.replace('/api/realtime', ''),
          fetch: async () =>
            new Response(
              JSON.stringify({
                status: 404,
                code: 'REALTIME_TRANSPORT_DISABLED'
              }),
              { status: 404 }
            ),
          realtime: { transport, reconnectDelay: 20 }
        });

        const subscription = client.realtime.subscribe('news', () => undefined);

        await expect(subscription.ready).rejects.toMatchObject({
          status: 404
        });
        expect(client.realtime.state).toBe('idle');
      });
    }
  );
});
