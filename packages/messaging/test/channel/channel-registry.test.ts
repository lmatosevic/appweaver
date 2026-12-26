import {
  configOverrides,
  createLogger,
  defineModule,
  Mailer,
  MessageChannel,
  SmsSender
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { resetContext } from '@appweaver/testing';
import {
  ChannelRegistry,
  channelRegistry,
  EMAIL_CHANNEL,
  MEMORY_CHANNEL,
  messageChannelToken,
  registerMessageChannel,
  setMessageChannelTokenProvider,
  SMS_CHANNEL
} from '../../channel/channel-registry';
import { EmailMessageChannel } from '../../channel/email-channel';
import { MemoryMessageChannel } from '../../channel/memory-channel';
import { SmsMessageChannel } from '../../channel/sms-channel';
import { clearMessagingOverrides } from '../fixtures/messaging-app';

const logger = createLogger('messaging');

class AcmeChannel extends MemoryMessageChannel {
  static created = 0;
  closed = jest.fn(async () => undefined);

  constructor(config: ConstructorParameters<typeof MemoryMessageChannel>[0]) {
    super(config);
    AcmeChannel.created++;
  }

  override close = () => this.closed();
}

describe('channel registry', () => {
  let registry: ChannelRegistry;

  beforeEach(() => {
    resetContext();
    clearMessagingOverrides();
    jest.spyOn(logger, 'debug').mockImplementation();
    jest.spyOn(logger, 'warn').mockImplementation();
    AcmeChannel.created = 0;
    registry = new ChannelRegistry();
  });

  afterEach(() => {
    clearMessagingOverrides();
    delete configOverrides.APP_ENV;
    delete configOverrides.APP_HOSTNAME;
    registerMessageChannel('acme', undefined);
    registerMessageChannel('imap', undefined);
    setMessageChannelTokenProvider('inbox', undefined);
    jest.restoreAllMocks();
  });

  afterAll(() => {
    resetContext();
  });

  describe('names', () => {
    test('lists the configured channels and the memory one outside of production', () => {
      expect(registry.names()).toEqual([MEMORY_CHANNEL]);

      configOverrides.MESSAGING_CHANNELS = { inbox: {}, memory: {} };
      expect(registry.names()).toEqual(['inbox', 'memory']);

      configOverrides.MESSAGING_CHANNELS = { inbox: {} };
      expect(registry.names()).toEqual(['inbox', 'memory']);
      configOverrides.APP_ENV = 'prod';
      expect(registry.names()).toEqual(['inbox']);
    });

    test('lists the email channel with a mailer and the sms one with an SMS sender', () => {
      define({}, Mailer as never);
      expect(registry.names()).toEqual([MEMORY_CHANNEL, EMAIL_CHANNEL]);

      define({}, SmsSender as never);
      expect(registry.names()).toEqual([
        MEMORY_CHANNEL,
        EMAIL_CHANNEL,
        SMS_CHANNEL
      ]);

      // A configured channel of the name is the one used
      configOverrides.MESSAGING_CHANNELS = { sms: { driver: 'twilio' } };
      expect(registry.names()).toEqual(['sms', MEMORY_CHANNEL, EMAIL_CHANNEL]);
      expect(registry.channel('sms').driver).toBe('twilio');
      expect(registry.channel('email')).toMatchObject({
        name: 'email',
        driver: 'email',
        startFrom: 'now'
      });
    });
  });

  describe('channel', () => {
    test('completes a channel with the defaults of the config', () => {
      configOverrides.APP_HOSTNAME = 'https://app.example.com/';
      configOverrides.MESSAGING_TIMEOUT = 5000;
      configOverrides.MESSAGING_CHANNELS = { 'my inbox': {} };

      expect(registry.channel('my inbox')).toEqual({
        name: 'my inbox',
        driver: 'my inbox',
        timeout: 5000,
        options: {},
        webhookUrl: 'https://app.example.com/messaging/webhooks/my%20inbox',
        receive: 'auto',
        startFrom: 'now',
        afterReceive: 'none',
        storeSent: false,
        sentHistoryRetention: 30 * 24 * 60 * 60_000,
        sentHistoryMaxMessages: 0
      });
    });

    test('returns the values of a configured channel', () => {
      configOverrides.MESSAGING_WEBHOOKS_PUBLIC_URL =
        'https://hooks.example.com';
      configOverrides.MESSAGING_CHANNELS = {
        inbox: {
          driver: 'imap',
          host: 'imap.example.com',
          port: 993,
          secure: true,
          username: 'me@example.com',
          password: 'secret',
          token: 'token',
          webhookSecret: 'hook',
          address: 'me@example.com',
          mailbox: 'Orders',
          receive: 'poll',
          startFrom: 'unseen',
          afterReceive: 'seen',
          timeout: 1000,
          storeSent: true,
          sentHistoryRetention: '7d',
          sentHistoryMaxMessages: 100,
          options: { tlsRejectUnauthorized: false }
        }
      };

      expect(registry.channel('inbox')).toEqual({
        name: 'inbox',
        driver: 'imap',
        host: 'imap.example.com',
        port: 993,
        secure: true,
        username: 'me@example.com',
        password: 'secret',
        token: 'token',
        webhookSecret: 'hook',
        address: 'me@example.com',
        mailbox: 'Orders',
        receive: 'poll',
        startFrom: 'unseen',
        afterReceive: 'seen',
        timeout: 1000,
        storeSent: true,
        sentHistoryRetention: 7 * 24 * 60 * 60_000,
        sentHistoryMaxMessages: 100,
        options: { tlsRejectUnauthorized: false },
        webhookUrl: 'https://hooks.example.com/messaging/webhooks/inbox'
      });
    });

    test('starts a memory channel at its beginning, holding only what the process gave it', () => {
      configOverrides.MESSAGING_CHANNELS = {
        test: { driver: 'memory' },
        late: { driver: 'memory', startFrom: 'now' }
      };

      expect(registry.channel('memory').startFrom).toBe('beginning');
      expect(registry.channel('test').startFrom).toBe('beginning');
      expect(registry.channel('late').startFrom).toBe('now');
    });

    test('throws for a channel that is not configured', () => {
      expect(() => registry.channel('sms')).toThrow(
        expect.objectContaining({
          code: 'MESSAGING_CHANNEL_UNKNOWN',
          message:
            "No messaging channel 'sms' configured, the channels are: memory",
          details: { channel: 'sms' }
        })
      );
      // A name only the prototype of an object has is no channel
      for (const name of ['constructor', 'toString']) {
        expect(() => registry.channel(name)).toThrow(
          expect.objectContaining({ code: 'MESSAGING_CHANNEL_UNKNOWN' })
        );
      }

      configOverrides.APP_ENV = 'prod';
      expect(() => registry.channel('memory')).toThrow(
        "No messaging channel 'memory' configured, the channels are: none"
      );
    });
  });

  describe('driver', () => {
    test('creates the driver of a channel once', async () => {
      configOverrides.MESSAGING_CHANNELS = { support: { driver: 'acme' } };
      registerMessageChannel('acme', AcmeChannel);

      const driver = await registry.driver('support');

      expect(driver).toBeInstanceOf(AcmeChannel);
      expect(driver.config).toMatchObject({ name: 'support', driver: 'acme' });
      expect(await registry.driver('support')).toBe(driver);
      expect(AcmeChannel.created).toBe(1);
    });

    test('creates the built-in memory driver without its module', async () => {
      expect(await registry.driver('memory')).toBeInstanceOf(
        MemoryMessageChannel
      );
    });

    test('creates the built-in email and sms drivers of the mailer and the SMS sender', async () => {
      define({}, Mailer as never);
      define({}, SmsSender as never);
      configOverrides.MESSAGING_CHANNELS = { news: { driver: 'email' } };

      expect(await registry.driver('email')).toBeInstanceOf(
        EmailMessageChannel
      );
      expect(await registry.driver('news')).toBeInstanceOf(EmailMessageChannel);
      expect(await registry.driver('sms')).toBeInstanceOf(SmsMessageChannel);
    });

    test('has no email or sms channel without their providers, and fails a configured one', async () => {
      configOverrides.MESSAGING_CHANNELS = { alerts: { driver: 'sms' } };

      await expect(registry.driver('email')).rejects.toMatchObject({
        code: 'MESSAGING_CHANNEL_UNKNOWN'
      });
      await expect(registry.driver('alerts')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message: expect.stringContaining('which has no provider (SMS_PROVIDER)')
      });
    });

    test('loads the driver an enabled module provides', async () => {
      configOverrides.MESSAGING_CHANNELS = { support: { driver: 'acme' } };
      context.modules.enabled = [
        defineModule({ name: 'other' }),
        defineModule({
          name: 'acme-module',
          providers: [
            {
              contract: class Mailer {},
              name: 'acme',
              load: async () => ({})
            },
            {
              contract: MessageChannel,
              name: 'acme',
              load: async () => ({ helper: () => 1, AcmeChannel })
            }
          ]
        })
      ];

      expect(await registry.driver('support')).toBeInstanceOf(AcmeChannel);
    });

    test('prefers a registered driver over the one of a module', async () => {
      configOverrides.MESSAGING_CHANNELS = { support: { driver: 'acme' } };
      const load = jest.fn();
      context.modules.enabled = [
        defineModule({
          name: 'acme-module',
          providers: [{ contract: MessageChannel, name: 'acme', load }]
        })
      ];
      registerMessageChannel('acme', AcmeChannel);

      await registry.driver('support');

      expect(load).not.toHaveBeenCalled();
    });

    test('names the package of a known driver that is not installed', async () => {
      configOverrides.MESSAGING_CHANNELS = {
        inbox: { driver: 'imap' },
        chat: { driver: 'whatsapp' }
      };

      await expect(registry.driver('inbox')).rejects.toMatchObject({
        code: 'CONFIGURATION_INVALID',
        message:
          "No enabled module provides the messaging driver 'imap' of the channel 'inbox', install @appweaver/imap"
      });
      await expect(registry.driver('chat')).rejects.toThrow(
        "No enabled module provides the messaging driver 'whatsapp' of the channel 'chat'"
      );

      // A failed driver is created again once it is there
      registerMessageChannel('imap', AcmeChannel);
      await expect(registry.driver('inbox')).resolves.toBeInstanceOf(
        AcmeChannel
      );
    });

    test('has no memory driver in production', async () => {
      configOverrides.MESSAGING_CHANNELS = { test: { driver: 'memory' } };
      configOverrides.APP_ENV = 'prod';

      await expect(registry.driver('test')).rejects.toThrow(
        "No enabled module provides the messaging driver 'memory'"
      );
    });
  });

  describe('validate', () => {
    test('accepts a valid config', () => {
      configOverrides.MESSAGING_CHANNELS = {
        a: {},
        b: { afterReceive: 'seen' },
        c: { afterReceive: 'delete' },
        d: { afterReceive: 'move:Archive/Done' }
      };
      configOverrides.MESSAGING_HEALTH_CHECK_CHANNELS = ['a'];

      expect(registry.validate()).toEqual([]);
    });

    test('refuses a channel storing its sent messages without their table', () => {
      configOverrides.MESSAGING_CHANNELS = {
        a: { storeSent: true },
        b: {}
      };
      configOverrides.MESSAGING_SENT_HISTORY_ENABLED = true;
      expect(registry.validate()).toEqual([]);

      configOverrides.MESSAGING_SENT_HISTORY_ENABLED = false;
      expect(registry.validate()).toEqual([
        "The messaging channel 'a' stores its sent messages (storeSent), which needs messaging.sentHistory.enabled (MESSAGING_SENT_HISTORY_ENABLED)"
      ]);
    });

    test('lists the invalid values of the channels and of the health check', () => {
      configOverrides.MESSAGING_CHANNELS = {
        inbox: { afterReceive: 'archive' },
        other: { afterReceive: 'move:' }
      };
      configOverrides.MESSAGING_HEALTH_CHECK_CHANNELS = ['sms'];

      expect(registry.validate()).toEqual([
        "The afterReceive 'archive' of the messaging channel 'inbox' is none of: none, seen, delete, move:<mailbox>",
        "The afterReceive 'move:' of the messaging channel 'other' is none of: none, seen, delete, move:<mailbox>",
        "No messaging channel 'sms' configured, the channels are: inbox, other, memory"
      ]);
    });

    test('refuses a channel whose name is longer than its column', () => {
      const name = 'c'.repeat(65);
      configOverrides.MESSAGING_CHANNELS = { [name]: {}, ['c'.repeat(64)]: {} };

      expect(registry.validate()).toEqual([
        `The name of the messaging channel '${name}' is longer than 64 characters`
      ]);
    });
  });

  describe('close', () => {
    test('closes every created driver, a failing one logged', async () => {
      configOverrides.MESSAGING_CHANNELS = {
        one: { driver: 'acme' },
        two: { driver: 'acme' }
      };
      registerMessageChannel('acme', AcmeChannel);
      const one = (await registry.driver('one')) as AcmeChannel;
      const two = (await registry.driver('two')) as AcmeChannel;
      one.closed.mockRejectedValueOnce(new Error('socket'));

      await registry.close();

      expect(one.closed).toHaveBeenCalledTimes(1);
      expect(two.closed).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        'Closing a messaging channel failed'
      );
      // Created again after it was closed
      expect(await registry.driver('one')).not.toBe(one);
    });
  });

  describe('channelRegistry', () => {
    test('returns the one registry of the application', () => {
      expect(channelRegistry()).toBe(channelRegistry());
      expect(channelRegistry()).toBeInstanceOf(ChannelRegistry);
    });
  });

  describe('messageChannelToken', () => {
    test('returns the token of the provider of a channel, else its config', async () => {
      await expect(
        messageChannelToken({ name: 'inbox' })
      ).resolves.toBeUndefined();
      await expect(
        messageChannelToken({ name: 'inbox', token: 'configured' })
      ).resolves.toBe('configured');

      const provider = jest.fn(async () => 'refreshed');
      setMessageChannelTokenProvider('inbox', provider);

      await expect(
        messageChannelToken({ name: 'inbox', token: 'configured' })
      ).resolves.toBe('refreshed');
      expect(provider).toHaveBeenCalledWith('inbox');
      await expect(
        messageChannelToken({ name: 'other', token: 'configured' })
      ).resolves.toBe('configured');
    });
  });
});
