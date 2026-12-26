import {
  configOverrides,
  createLogger,
  HealthCheckResult,
  MessageChannel,
  MessageChannelCapability
} from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import { registerMessageChannel } from '../../channel/channel-registry';
import { onMessage } from '../../service/message-handlers';
import {
  clearMessagingOverrides,
  MessagingApp,
  useMessaging
} from '../fixtures/messaging-app';

const logger = createLogger('messaging');

class StubChannel extends MessageChannel {
  static capabilities: MessageChannelCapability[] = ['webhook'];
  static health: HealthCheckResult = { success: true };
  static closed = jest.fn();

  readonly capabilities = StubChannel.capabilities;

  async checkHealth(): Promise<HealthCheckResult> {
    return StubChannel.health;
  }

  async close(): Promise<void> {
    StubChannel.closed(this.config.name);
  }
}

describe('MessagingService', () => {
  let app: MessagingApp;

  const use = (
    overrides: Record<string, unknown> = {},
    options: Parameters<typeof useMessaging>[1] = {}
  ) => {
    app = useMessaging(overrides, options);
    return app;
  };

  beforeEach(() => {
    jest.spyOn(logger, 'debug').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
    StubChannel.capabilities = ['webhook'];
    StubChannel.health = { success: true };
    StubChannel.closed.mockClear();
    registerMessageChannel('stub', StubChannel);
  });

  afterEach(async () => {
    await app?.inbox?.idle();
    jest.restoreAllMocks();
    registerMessageChannel('stub', undefined);
    clearMessagingOverrides();
    delete configOverrides.APP_ENV;
  });

  afterAll(() => {
    resetContext();
  });

  describe('onInit', () => {
    const errors = async (): Promise<string[]> => {
      try {
        await app.service.onInit();
      } catch (e) {
        return (e as { details: { errors: string[] } }).details.errors;
      }
      return [];
    };

    test('accepts the channels and the listeners of a valid application', async () => {
      use({
        MESSAGING_CHANNELS: {
          hook: { driver: 'stub', receive: 'webhook' },
          auto: { driver: 'stub' },
          off: { driver: 'stub', receive: 'none' },
          unheard: { driver: 'missing' }
        }
      });
      onMessage({ name: 'all', channel: ['hook', 'auto', 'off'] }, jest.fn());
      onMessage({ name: 'memory', channel: 'memory' }, jest.fn());

      await expect(app.service.onInit()).resolves.toBeUndefined();

      expect(app.service.channels()).toEqual([
        'hook',
        'auto',
        'off',
        'unheard',
        'memory'
      ]);
    });

    test('accepts an application without a listener or a database', async () => {
      use({}, { database: false });

      await expect(app.service.onInit()).resolves.toBeUndefined();
    });

    test('fails with every invalid channel and listener', async () => {
      use({
        MESSAGING_CHANNELS: {
          inbox: { driver: 'stub', receive: 'watch', afterReceive: 'archive' },
          sms: { driver: 'unknown' }
        },
        MESSAGING_INBOX_DELIVERY: 'queue'
      });
      onMessage({ name: 'orders', channel: ['inbox', 'gone'] }, jest.fn());
      onMessage({ name: 'codes', channel: 'sms' }, jest.fn());

      await expect(app.service.onInit()).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message: expect.stringContaining('Invalid messaging config: ')
      });
      expect(await errors()).toEqual([
        "The afterReceive 'archive' of the messaging channel 'inbox' is none of: none, seen, delete, move:<mailbox>",
        "The message listener 'orders' listens on the channel 'gone', which is not configured",
        "The message listener 'orders' is delivered by the queue, which has no provider",
        "The message listener 'codes' is delivered by the queue, which has no provider",
        "The messaging channel 'inbox' cannot receive by 'watch', its driver 'stub' lacking: watch, poll",
        "No enabled module provides the messaging driver 'unknown' of the channel 'sms'"
      ]);
    });

    test('accepts the listeners of the queue with a queue', async () => {
      use({ MESSAGING_INBOX_DELIVERY: 'queue' }, { queue: true });
      onMessage({ name: 'orders' }, jest.fn());

      expect(await errors()).toEqual([]);
    });

    test('needs the stored inbox for a listener', async () => {
      const expected = [
        'The listeners of onMessage need the @appweaver/data module and messaging.inbox.enabled (MESSAGING_INBOX_ENABLED)'
      ];

      use({}, { database: false });
      onMessage({ name: 'orders' }, jest.fn());
      expect(await errors()).toEqual(expected);

      use({ MESSAGING_INBOX_ENABLED: false });
      onMessage({ name: 'orders' }, jest.fn());
      expect(await errors()).toEqual(expected);
    });
  });

  describe('onDestroy', () => {
    test('closes the drivers of the channels', async () => {
      use({ MESSAGING_CHANNELS: { hook: { driver: 'stub' } } });
      await app.service.driver('hook');

      await app.service.onDestroy();

      expect(StubChannel.closed).toHaveBeenCalledWith('hook');
    });
  });

  describe('checkHealth', () => {
    test('checks the channels of the health check config', async () => {
      use({
        MESSAGING_CHANNELS: { hook: { driver: 'stub' } },
        MESSAGING_HEALTH_CHECK_CHANNELS: ['memory', 'hook']
      });

      await expect(app.service.checkHealth()).resolves.toEqual({
        success: true
      });
      expect(app.service.checkHealthConfig()).toEqual({ name: 'messaging' });

      StubChannel.health = { success: false, message: 'refused' };
      await expect(app.service.checkHealth()).resolves.toEqual({
        success: false,
        message: 'hook: refused'
      });
      StubChannel.health = { success: false };
      await expect(app.service.checkHealth()).resolves.toEqual({
        success: false,
        message: 'hook: failed'
      });
    });

    test('checks no channel by default', async () => {
      use();

      await expect(app.service.checkHealth()).resolves.toEqual({
        success: true
      });
    });
  });

  describe('fetch', () => {
    test('reads the messages of a channel from its provider', async () => {
      use({}, { database: false });
      app.mailbox.deliver({ from: 'orders@amazon.com', subject: 'Shipped' });
      app.mailbox.deliver({ from: 'news@example.com', subject: 'News' });

      const all = await app.service.fetch('memory');
      const amazon = await app.service.fetch('memory', { from: 'amazon.com' });

      expect(all.items.map(({ subject }) => subject)).toEqual([
        'News',
        'Shipped'
      ]);
      expect(amazon.items.map(({ subject }) => subject)).toEqual(['Shipped']);
    });

    test('throws for an unknown channel and for a channel that only receives', async () => {
      use({ MESSAGING_CHANNELS: { hook: { driver: 'stub' } } });

      await expect(app.service.fetch('sms')).rejects.toMatchObject({
        code: 'MESSAGING_CHANNEL_UNKNOWN'
      });
      await expect(app.service.fetch('hook')).rejects.toMatchObject({
        code: 'MESSAGING_CAPABILITY_UNSUPPORTED',
        details: { channel: 'hook', capability: 'fetch' }
      });
    });
  });

  describe('get', () => {
    test('reads a message, and throws for one the provider does not have', async () => {
      use();
      const { providerMessageId } = app.mailbox.deliver({ subject: 'Hi' });

      await expect(
        app.service.get('memory', providerMessageId)
      ).resolves.toMatchObject({ subject: 'Hi' });
      await expect(app.service.get('memory', 'gone')).rejects.toMatchObject({
        code: 'MESSAGING_MESSAGE_NOT_FOUND',
        message: "No message 'gone' on the messaging channel 'memory'",
        details: { id: 'gone', channel: 'memory' }
      });
    });
  });

  describe('attachment', () => {
    test('reads the content of a file, and throws for a missing one', async () => {
      use();
      const { providerMessageId } = app.mailbox.deliver({
        attachments: [{ contentType: 'text/csv', content: 'a,b' }]
      });

      await expect(
        app.service.attachment('memory', providerMessageId, '1')
      ).resolves.toMatchObject({ content: Buffer.from('a,b') });
      await expect(
        app.service.attachment('memory', providerMessageId, '9')
      ).rejects.toMatchObject({ code: 'MESSAGING_MESSAGE_NOT_FOUND' });
    });
  });

  describe('acknowledge', () => {
    test('marks a message at its provider', async () => {
      use();
      const { providerMessageId } = app.mailbox.deliver();

      await app.service.acknowledge('memory', providerMessageId, {
        seen: true
      });

      expect(app.mailbox.messages()[0].seen).toBe(true);
    });
  });

  describe('sync', () => {
    test('reads one channel, or every listened one', async () => {
      use({
        MESSAGING_CHANNELS: {
          memory: { startFrom: 'beginning' },
          other: { driver: 'memory', startFrom: 'beginning' }
        }
      });
      const handler = jest.fn();
      onMessage({ name: 'all' }, handler);
      app.mailbox.deliver();

      await expect(app.service.sync('other')).resolves.toBe(0);
      await expect(app.service.sync()).resolves.toBe(1);
      await app.inbox.idle();

      expect(handler).toHaveBeenCalledTimes(1);
    });

    test('needs the stored inbox', async () => {
      use({}, { database: false });

      await expect(app.service.sync()).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message:
          'The stored messages need the @appweaver/data module and messaging.inbox.enabled (MESSAGING_INBOX_ENABLED)'
      });
    });
  });

  describe('send', () => {
    test('sends a message on a channel through the queue', async () => {
      use({}, { queue: true });

      await app.service.send({ channel: 'memory', to: 'a', text: 'One' });
      await app.service.sendBulk([
        { channel: 'memory', to: 'b', text: 'Two' },
        { channel: 'memory', to: 'c', text: 'Three' }
      ]);

      expect(app.mailbox.sent()).toEqual([]);
      expect(app.queue!.sent.map(({ queue }) => queue)).toEqual([
        'messaging-send',
        'messaging-send',
        'messaging-send'
      ]);

      await app.queue!.run();

      expect(app.mailbox.sent().map(({ to, text }) => ({ to, text }))).toEqual([
        { to: 'a', text: 'One' },
        { to: 'b', text: 'Two' },
        { to: 'c', text: 'Three' }
      ]);
    });

    test('sends at once and answers the result without a queue', async () => {
      use();

      await expect(
        app.service.sendAndWait({ channel: 'memory', to: 'a', text: 'One' })
      ).resolves.toEqual({
        providerMessageId: 'memory-sent-1',
        status: 'sent'
      });
      await expect(
        app.service.sendBulkAndWait([
          { channel: 'memory', to: 'b', text: 'Two' },
          { channel: 'missing', to: 'c', text: 'Three' }
        ])
      ).resolves.toEqual([
        {
          success: true,
          result: { providerMessageId: 'memory-sent-2', status: 'sent' }
        },
        {
          success: false,
          error: expect.objectContaining({ code: 'MESSAGING_CHANNEL_UNKNOWN' })
        }
      ]);
    });

    test('renders a template message with the template engine', async () => {
      use();

      await expect(
        app.service.renderTemplateMessage({
          channel: 'memory',
          to: 'a',
          template: 'messages/hello'
        })
      ).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message: "Message template 'messages/hello' requires a template engine"
      });
    });
  });

  describe('idle', () => {
    test('waits for the handlers of the direct listeners', async () => {
      use({ MESSAGING_INBOX_DELIVERY: 'direct' });
      const handled: string[] = [];
      onMessage({ name: 'all' }, async (message) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        handled.push(message.text!);
      });
      app.mailbox.deliver({ text: 'first' });

      await app.service.sync('memory');
      await app.service.idle();

      expect(handled).toEqual(['first']);
    });

    test('has nothing to wait for without the stored inbox', async () => {
      await expect(
        use({}, { database: false }).service.idle()
      ).resolves.toBeUndefined();
    });
  });

  describe('replay', () => {
    test('hands the failed messages out again', async () => {
      use({
        MESSAGING_CHANNELS: { memory: { startFrom: 'beginning' } },
        MESSAGING_INBOX_MAX_ATTEMPTS: 1
      });
      const handler = jest.fn().mockRejectedValueOnce(new Error('bug'));
      onMessage({ name: 'all' }, handler);
      app.mailbox.deliver();
      await app.service.sync('memory');
      await app.inbox.idle();

      await expect(app.service.replay()).resolves.toBe(1);
      await app.inbox.idle();

      expect(handler).toHaveBeenCalledTimes(2);
      expect(() => use({}, { database: false }).service.replay()).toThrow(
        'The stored messages need'
      );
    });
  });
});
