import fastify from 'fastify';
import {
  createLogger,
  HealthCheckResult,
  MessageChannel,
  MessageWebhookRequest,
  ROUTE
} from '@appweaver/common';
import { injectAll } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { errorHandler, Server } from '@appweaver/web';
import { registerMessageChannel } from '../../channel/channel-registry';
import { onMessage } from '../../service/message-handlers';
import { registerMessagingRoutes } from '../../web/messaging-routes';
import {
  clearMessagingOverrides,
  MessagingApp,
  useMessaging
} from '../fixtures/messaging-app';

const logger = createLogger('messaging');

/** A provider answering its webhook with a body of its own. */
class ReplyingChannel extends MessageChannel {
  static requests: MessageWebhookRequest[] = [];

  readonly capabilities = ['webhook'] as const;

  async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }

  async handleWebhook(request: MessageWebhookRequest) {
    ReplyingChannel.requests.push(request);
    return {
      messages: [],
      response: {
        status: 202,
        headers: { 'content-type': 'text/xml' },
        body: '<Response/>'
      }
    };
  }
}

describe('messaging-routes', () => {
  let app: MessagingApp;
  let server: Server;
  let handled: string[];

  const start = async (
    overrides: Record<string, unknown> = {},
    options: Parameters<typeof useMessaging>[1] = {}
  ) => {
    app = useMessaging(
      {
        MESSAGING_CHANNELS: {
          hook: { driver: 'memory', webhookSecret: 'hook-secret' },
          reply: { driver: 'replying' }
        },
        ...overrides
      },
      options
    );
    handled = [];
    onMessage({ name: 'all' }, (message) => {
      handled.push(message.text ?? '');
    });
    registerMessagingRoutes();
    server = fastify();
    server.setErrorHandler(errorHandler);
    for (const route of injectAll<any>(ROUTE)) {
      server.register(route, {
        prefix: route.apiPrefix === false ? '' : '/api/'
      });
    }
    // A route of the application keeps its own body parser
    server.post('/echo', async (request) => request.body);
    await server.ready();
  };

  beforeEach(() => {
    jest.spyOn(logger, 'debug').mockImplementation();
    ReplyingChannel.requests = [];
    registerMessageChannel('replying', ReplyingChannel);
  });

  afterEach(async () => {
    await app?.inbox?.idle();
    await server?.close();
    jest.restoreAllMocks();
    registerMessageChannel('replying', undefined);
    clearMessagingOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('POST /messaging/webhooks/:channel', () => {
    test('stores the messages a provider posts and hands them out', async () => {
      await start();

      const response = await server.inject({
        method: 'POST',
        url: '/messaging/webhooks/hook',
        headers: {
          'content-type': 'application/json',
          'x-messaging-secret': 'hook-secret'
        },
        payload: JSON.stringify({ kind: 'sms', text: 'STOP' })
      });
      await app.inbox.idle();

      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('');
      expect(handled).toEqual(['STOP']);
      expect(app.tables.InboundMessage.one()).toMatchObject({
        channel: 'hook',
        kind: 'sms',
        status: 'processed'
      });
    });

    test('hands the driver the request as the provider signed it', async () => {
      await start({
        MESSAGING_WEBHOOKS_PUBLIC_URL: 'https://hooks.example.com/'
      });

      const response = await server.inject({
        method: 'POST',
        url: '/messaging/webhooks/reply?token=abc',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-twilio-signature': 'sig'
        },
        payload: 'From=%2B385911234567&Body=Hi'
      });

      expect(response.statusCode).toBe(202);
      expect(response.headers['content-type']).toBe('text/xml');
      expect(response.body).toBe('<Response/>');
      expect(ReplyingChannel.requests).toEqual([
        expect.objectContaining({
          method: 'POST',
          url: 'https://hooks.example.com/messaging/webhooks/reply?token=abc',
          query: { token: 'abc' },
          body: Buffer.from('From=%2B385911234567&Body=Hi')
        })
      ]);
      expect(ReplyingChannel.requests[0].headers['x-twilio-signature']).toBe(
        'sig'
      );
    });

    test('answers the check of a provider without a body', async () => {
      await start();

      const response = await server.inject({
        method: 'GET',
        url: '/messaging/webhooks/reply'
      });

      expect(response.statusCode).toBe(202);
      expect(ReplyingChannel.requests[0]).toMatchObject({
        method: 'GET',
        url: 'http://localhost:5000/messaging/webhooks/reply',
        body: Buffer.alloc(0)
      });
    });

    test('refuses a request that is not of the provider', async () => {
      await start();

      const response = await server.inject({
        method: 'POST',
        url: '/messaging/webhooks/hook',
        headers: { 'content-type': 'application/json' },
        payload: '{}'
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'MESSAGING_WEBHOOK_INVALID'
      });
      expect(app.tables.InboundMessage.rows).toEqual([]);
    });

    test('has no webhook for an unknown channel or the built-in memory one', async () => {
      await start();

      for (const channel of ['unknown', 'memory', 'constructor']) {
        const response = await server.inject({
          method: 'POST',
          url: `/messaging/webhooks/${channel}`,
          payload: '{}'
        });
        expect(response.statusCode).toBe(404);
      }
    });

    test('has no webhook for a channel that takes none, telling nothing of it', async () => {
      class SendingChannel extends MessageChannel {
        readonly capabilities = ['send'] as const;

        async checkHealth(): Promise<HealthCheckResult> {
          return { success: true };
        }
      }
      registerMessageChannel('sending', SendingChannel);
      jest.spyOn(logger, 'warn').mockImplementation();
      await start({
        MESSAGING_CHANNELS: {
          outbox: { driver: 'sending' },
          silent: { driver: 'replying', receive: 'none' },
          broken: { driver: 'missing' }
        }
      });

      for (const channel of ['outbox', 'silent', 'broken']) {
        const response = await server.inject({
          method: 'POST',
          url: `/messaging/webhooks/${channel}`,
          payload: 'a=1'
        });
        expect(response.statusCode).toBe(404);
        expect(response.body).not.toContain('driver');
      }
      expect(ReplyingChannel.requests).toEqual([]);
      registerMessageChannel('sending', undefined);
    });

    test('has no webhook without the stored inbox', async () => {
      await start({ MESSAGING_INBOX_ENABLED: false });
      expect(
        (
          await server.inject({
            method: 'POST',
            url: '/messaging/webhooks/reply',
            payload: 'a=1'
          })
        ).statusCode
      ).toBe(404);
      await server.close();

      await start({}, { database: false });
      expect(
        (
          await server.inject({
            method: 'POST',
            url: '/messaging/webhooks/reply',
            payload: 'a=1'
          })
        ).statusCode
      ).toBe(404);
    });

    test('refuses a body over the size of the config', async () => {
      await start({ MESSAGING_WEBHOOKS_BODY_MAX_SIZE: 16 });

      const response = await server.inject({
        method: 'POST',
        url: '/messaging/webhooks/reply',
        headers: { 'content-type': 'text/plain' },
        payload: 'x'.repeat(64)
      });

      expect(response.statusCode).toBe(413);
      expect(ReplyingChannel.requests).toEqual([]);
    });

    test('leaves the body parser of the other routes as it is', async () => {
      await start();

      const response = await server.inject({
        method: 'POST',
        url: '/echo',
        payload: { a: 1 }
      });

      expect(response.json()).toEqual({ a: 1 });
    });
  });
});
