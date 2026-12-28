import { RealtimeClient } from '../../../clients/modules/realtime-client';
import { createStubClient } from '../../fixtures/stub-client';

describe('RealtimeClient', () => {
  const FakeWebSocket = class {} as unknown as typeof WebSocket;

  const realtime = (
    transport?: 'auto' | 'websocket' | 'sse',
    serverTransports?: ('websocket' | 'sse')[],
    WebSocketClass: typeof WebSocket | undefined = FakeWebSocket
  ) =>
    new RealtimeClient(
      createStubClient().client,
      '/api/realtime',
      { transport, WebSocket: WebSocketClass },
      serverTransports
    );

  describe('transport', () => {
    test('chooses the WebSocket the runtime has and the server enables', () => {
      expect(realtime().transport).toBe('websocket');
      expect(realtime('auto', ['sse', 'websocket']).transport).toBe(
        'websocket'
      );
    });

    test('chooses SSE on a server without the WebSocket', () => {
      expect(realtime('auto', ['sse']).transport).toBe('sse');
    });

    test('chooses SSE in a runtime without a WebSocket', () => {
      const withoutWebSocket = new RealtimeClient(
        createStubClient().client,
        '/api/realtime',
        { WebSocket: undefined },
        ['sse', 'websocket']
      );
      const global = globalThis as { WebSocket?: typeof WebSocket };
      const original = global.WebSocket;
      global.WebSocket = undefined;
      try {
        expect(withoutWebSocket.transport).toBe('sse');
      } finally {
        global.WebSocket = original;
      }
    });

    test('keeps the WebSocket of a server enabling only it', () => {
      expect(realtime('auto', ['websocket']).transport).toBe('websocket');
    });

    test('keeps the transport of the options', () => {
      expect(realtime('sse', ['websocket']).transport).toBe('sse');
    });
  });

  describe('a connection given up while it opens', () => {
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
    const settled = (promise: Promise<unknown>) =>
      Promise.race([
        promise.then(
          () => 'open',
          (e: Error) => e.message
        ),
        tick().then(() => 'pending')
      ]);

    describe('over the WebSocket', () => {
      class Socket extends EventTarget {
        static all: Socket[] = [];
        readonly OPEN = 1;
        readyState = 0;
        sent: any[] = [];

        constructor() {
          super();
          Socket.all.push(this);
        }

        send(data: string) {
          this.sent.push(JSON.parse(data));
        }

        close() {
          this.readyState = 3;
          queueMicrotask(() =>
            this.dispatchEvent(
              Object.assign(new Event('close'), { code: 1000 })
            )
          );
        }

        welcome() {
          this.readyState = 1;
          this.dispatchEvent(
            Object.assign(new Event('message'), {
              data: JSON.stringify({ type: 'welcome', connectionId: 'c1' })
            })
          );
        }
      }

      const create = () =>
        new RealtimeClient<any>(
          createStubClient({ data: { ticket: 't' } }).client,
          '/api/realtime',
          { transport: 'websocket', WebSocket: Socket as never }
        );

      beforeEach(() => {
        Socket.all = [];
      });

      test('opens the connection of reconnect() for everyone waiting', async () => {
        const client = create();
        const errors: Error[] = [];
        client.onError((error) => errors.push(error));
        client.subscribe('news', () => undefined);
        const first = client.connect();
        await tick();

        const next = client.reconnect();
        await tick();
        expect(Socket.all).toHaveLength(2);
        Socket.all[1].welcome();

        await expect(settled(first)).resolves.toBe('open');
        await expect(settled(next)).resolves.toBe('open');
        await expect(settled(client.connect())).resolves.toBe('open');
        expect(Socket.all[1].sent).toMatchObject([
          { type: 'subscribe', channel: 'news' }
        ]);
        expect(errors).toEqual([]);
      });

      test('ignores the messages of the socket given up', async () => {
        const client = create();
        const first = client.connect();
        await tick();
        client.disconnect();

        await expect(settled(first)).resolves.toBe(
          'Realtime connection closed'
        );
        Socket.all[0].welcome();
        expect(client.state).toBe('idle');

        const next = client.connect();
        await tick();
        Socket.all[1].welcome();
        await expect(settled(next)).resolves.toBe('open');
      });

      test('opens no socket once disconnected while the ticket was requested', async () => {
        const client = create();
        const errors: Error[] = [];
        client.onError((error) => errors.push(error));
        client.subscribe('news', () => undefined);
        client.disconnect();
        await tick();

        expect(Socket.all).toHaveLength(0);
        expect(client.state).toBe('idle');
        expect(errors).toEqual([]);
      });

      test('sends no action of a call failed by the reconnection', async () => {
        const client = create();
        const call = client.call('ask', {});
        await tick();
        void client.reconnect();
        await tick();
        Socket.all[1].welcome();

        await expect(call.result).rejects.toThrow('Realtime connection closed');
        expect(Socket.all[1].sent).toEqual([]);
      });
    });

    describe('over SSE', () => {
      type Request = {
        url: URL;
        signal: AbortSignal;
        respond: () => ReadableStreamDefaultController;
      };
      let requests: Request[];

      const create = () => {
        const { client } = createStubClient({ data: { ticket: 't' } });
        const fetch = (url: string, { signal }: { signal: AbortSignal }) =>
          new Promise((resolve, reject) => {
            signal.addEventListener('abort', () =>
              reject(signal.reason as Error)
            );
            requests.push({
              url: new URL(url),
              signal,
              respond: () => {
                let controller!: ReadableStreamDefaultController;
                const body = new ReadableStream({
                  start: (c) => {
                    controller = c;
                    signal.addEventListener('abort', () =>
                      c.error(signal.reason)
                    );
                  }
                });
                resolve(new Response(body));
                return controller;
              }
            });
          });
        return new RealtimeClient<any>(
          Object.assign(client, {
            getConfig: () => ({ baseUrl: 'http://localhost', fetch })
          }),
          '/api/realtime',
          { transport: 'sse' }
        );
      };

      const welcome = (request: Request) =>
        request
          .respond()
          .enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({ type: 'welcome', connectionId: 'c1' })}\n\n`
            )
          );

      beforeEach(() => {
        requests = [];
      });

      test.each([
        ['while the request is sent', () => undefined],
        [
          'before the welcome of its response',
          (request: Request) => void request.respond()
        ]
      ])(
        'opens the stream of a subscription added %s',
        async (_, interrupt) => {
          const client = create();
          const errors: Error[] = [];
          client.onError((error) => errors.push(error));
          client.subscribe('news', () => undefined);
          await tick();
          const first = client.connect();
          interrupt(requests[0]);
          await tick();

          client.subscribe('alerts', () => undefined);
          await tick();
          expect(requests).toHaveLength(2);
          expect(requests[0].signal.aborted).toBe(true);
          welcome(requests[1]);
          await tick();

          expect(client.state).toBe('open');
          await expect(settled(first)).resolves.toBe('open');
          expect(
            JSON.parse(requests[1].url.searchParams.get('subscriptions')!)
          ).toHaveLength(2);
          expect(errors).toEqual([]);
          client.disconnect();
        }
      );

      test('closes the stream losing its last subscription as it opens', async () => {
        const client = create();
        const subscription = client.subscribe('news', () => undefined);
        await tick();
        const first = client.connect();
        subscription.unsubscribe();

        await expect(settled(first)).resolves.toBe(
          'Realtime connection closed'
        );
        expect(client.state).toBe('idle');
        expect(requests[0].signal.aborted).toBe(true);
      });
    });
  });
});
