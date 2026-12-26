import {
  createLogger,
  ErrorCode,
  HealthCheckResult,
  LockError,
  Memory,
  MessageChannel,
  MessageChannelCapability
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { prismaError, resetContext } from '@appweaver/testing';
import { registerMessageChannel } from '../../channel/channel-registry';
import { memoryMailbox } from '../../channel/memory-channel';
import { MESSAGING_QUEUE } from '../../inbox/messaging-inbox';
import {
  onMessage,
  removeMessageListener
} from '../../service/message-handlers';
import {
  clearMessagingOverrides,
  MessagingApp,
  useMessaging
} from '../fixtures/messaging-app';

const logger = createLogger('messaging');

/** The memory channel reading every message of its mailbox. */
const FROM_START = { memory: { startFrom: 'beginning' } };

class StubChannel extends MessageChannel {
  static watch: jest.Mock = jest.fn();
  static stop: jest.Mock = jest.fn(async () => undefined);
  static capabilities: MessageChannelCapability[] = [];

  readonly capabilities = StubChannel.capabilities;

  async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }

  async pull() {
    return { messages: [], cursor: '1' };
  }

  async watch(onChange: () => void) {
    await StubChannel.watch(onChange);
    return StubChannel.stop;
  }
}

describe('MessagingInbox', () => {
  let app: MessagingApp;
  let handled: { subject?: string; attempt: number }[];

  const use = (
    overrides: Record<string, unknown> = {},
    options: Parameters<typeof useMessaging>[1] = {}
  ) => {
    app = useMessaging(
      { MESSAGING_CHANNELS: FROM_START, ...overrides },
      options
    );
    handled = [];
    return app;
  };

  /** A listener taking the emails with `order` in their subject. */
  const listen = (
    options: Partial<Parameters<typeof onMessage>[0]> = {},
    handler?: Parameters<typeof onMessage>[1]
  ) =>
    onMessage(
      { name: 'orders', filter: { subject: 'order' }, ...options },
      handler ??
        ((message, { attempt }) => {
          handled.push({ subject: message.subject, attempt });
        })
    );

  const stubChannel = (capabilities: MessageChannelCapability[]) => {
    StubChannel.capabilities = capabilities;
    StubChannel.watch = jest.fn();
    StubChannel.stop = jest.fn(async () => undefined);
    registerMessageChannel('stub', StubChannel);
  };

  beforeEach(() => {
    jest.spyOn(logger, 'debug').mockImplementation();
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
  });

  afterEach(async () => {
    await app?.inbox?.onShutdown();
    await app?.inbox?.idle();
    jest.useRealTimers();
    jest.restoreAllMocks();
    registerMessageChannel('stub', undefined);
    clearMessagingOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('sync', () => {
    test('stores the messages of the listeners and hands them to their handlers', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'Your order was shipped', text: 'Hi' });
      app.mailbox.deliver({ subject: 'Newsletter' });

      await expect(app.inbox.sync('memory')).resolves.toBe(1);
      await app.inbox.idle();

      expect(handled).toEqual([
        { subject: 'Your order was shipped', attempt: 1 }
      ]);
      expect(app.tables.InboundMessage.rows).toHaveLength(1);
      expect(app.tables.InboundMessage.one()).toMatchObject({
        channel: 'memory',
        kind: 'email',
        providerMessageId: 'memory-1',
        fromAddress: 'sender@example.com',
        recipients: [{ address: 'inbox@example.com' }],
        bodyText: 'Hi',
        status: 'processed'
      });
      expect(app.tables.InboundMessageDelivery.one()).toMatchObject({
        listener: 'orders',
        channel: 'memory',
        status: 'processed',
        attempts: 1
      });
      expect(app.tables.MessageCursor.one()).toMatchObject({
        channel: 'memory',
        cursor: '2'
      });
    });

    test('hands the stored message to its handler with its ID', async () => {
      use();
      const received: unknown[] = [];
      listen({}, (message) => void received.push(message));
      app.mailbox.deliver({
        subject: 'order',
        from: { address: 'shop@example.com', name: 'Shop' },
        attachments: [{ contentType: 'text/plain', content: 'abc' }]
      });

      await app.inbox.sync('memory');
      await app.inbox.idle();

      expect(received).toEqual([
        expect.objectContaining({
          id: app.tables.InboundMessage.one()!.id,
          from: { address: 'shop@example.com', name: 'Shop' },
          attachments: [{ id: '1', contentType: 'text/plain', size: 3 }]
        })
      ]);
    });

    test('starts from the newest message of a channel set to', async () => {
      use({ MESSAGING_CHANNELS: { memory: { startFrom: 'now' } } });
      listen();
      app.mailbox.deliver({ subject: 'order 1' });

      await expect(app.inbox.sync('memory')).resolves.toBe(0);
      app.mailbox.deliver({ subject: 'order 2' });
      await expect(app.inbox.sync('memory')).resolves.toBe(1);
      await app.inbox.idle();

      expect(handled).toEqual([{ subject: 'order 2', attempt: 1 }]);
    });

    test('reads a channel in rounds of the batch size', async () => {
      use({ MESSAGING_BATCH_SIZE: 1 });
      listen();
      for (const subject of ['order 1', 'order 2', 'order 3']) {
        app.mailbox.deliver({ subject });
      }

      await expect(app.inbox.sync('memory')).resolves.toBe(3);
      await app.inbox.idle();

      expect(handled.map(({ subject }) => subject)).toEqual([
        'order 1',
        'order 2',
        'order 3'
      ]);
      expect(app.tables.MessageCursor.one()!.cursor).toBe('3');
    });

    test('hands a message to every listener taking it', async () => {
      use();
      const other = jest.fn();
      listen();
      listen({ name: 'audit', channel: ['memory'], filter: undefined }, other);
      listen({ name: 'elsewhere', channel: 'other', filter: undefined }, other);
      app.mailbox.deliver({ subject: 'order' });

      await app.inbox.sync('memory');
      await app.inbox.idle();

      expect(handled).toHaveLength(1);
      expect(other).toHaveBeenCalledTimes(1);
      expect(
        app.tables.InboundMessageDelivery.rows.map((row) => row.listener)
      ).toEqual(['orders', 'audit']);
    });

    test('does what the afterReceive of the channel tells with a stored message', async () => {
      use({
        MESSAGING_CHANNELS: {
          memory: { startFrom: 'beginning', afterReceive: 'seen' },
          archive: {
            driver: 'memory',
            startFrom: 'beginning',
            afterReceive: 'move:Archive'
          },
          trash: {
            driver: 'memory',
            startFrom: 'beginning',
            afterReceive: 'delete'
          }
        }
      });
      listen();
      for (const channel of ['memory', 'archive', 'trash']) {
        memoryMailbox(channel).deliver({ subject: 'order' });
        memoryMailbox(channel).deliver({ subject: 'other' });
        await app.inbox.sync(channel);
      }
      await app.inbox.idle();

      expect(app.mailbox.messages().map(({ seen }) => seen)).toEqual([
        true,
        false
      ]);
      expect(
        memoryMailbox('archive')
          .messages()
          .map(({ mailbox }) => mailbox)
      ).toEqual(['Archive', 'INBOX']);
      expect(memoryMailbox('trash').messages()).toHaveLength(1);
      expect(handled).toHaveLength(3);
    });

    test('handles a message whose afterReceive failed', async () => {
      use({
        MESSAGING_CHANNELS: {
          memory: { startFrom: 'beginning', afterReceive: 'seen' }
        }
      });
      listen();
      const first = app.mailbox.deliver({ subject: 'order 1' });
      const second = app.mailbox.deliver({ subject: 'order 2' });
      const driver = await app.service.driver('memory');
      const acknowledge = jest
        .spyOn(driver, 'acknowledge')
        .mockRejectedValue(new Error('down'));

      await app.inbox.sync('memory');
      await app.inbox.idle();

      expect(handled).toHaveLength(2);
      // The messages of a read in one call of the provider
      expect(acknowledge.mock.calls).toEqual([
        [[first.providerMessageId, second.providerMessageId], { seen: true }]
      ]);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'memory' }),
        "The 'seen' of the received messages failed"
      );
    });

    test('stores the ID and the mailbox a moved message has at its provider', async () => {
      use({
        MESSAGING_CHANNELS: {
          memory: { startFrom: 'beginning', afterReceive: 'move:Archive' }
        }
      });
      const received: { id: string; mailbox?: string }[] = [];
      listen({}, (message) => {
        received.push({
          id: message.providerMessageId,
          mailbox: message.email?.mailbox
        });
      });
      const first = app.mailbox.deliver({
        subject: 'order 1',
        email: { mailbox: 'INBOX' }
      });
      const second = app.mailbox.deliver({
        subject: 'order 2',
        email: { mailbox: 'INBOX' }
      });
      const third = app.mailbox.deliver({ subject: 'order 3' });
      const driver = await app.service.driver('memory');
      jest.spyOn(driver, 'acknowledge').mockResolvedValue({
        [first.providerMessageId]: 'moved-1',
        [third.providerMessageId]: 'moved-3'
      });

      await app.inbox.sync('memory');
      await app.inbox.idle();

      // The second one keeps its ID, as the provider told none
      expect(received).toEqual([
        { id: 'moved-1', mailbox: 'Archive' },
        { id: second.providerMessageId, mailbox: 'INBOX' },
        { id: 'moved-3', mailbox: undefined }
      ]);
      expect(
        app.tables.InboundMessage.rows.map((row) => row.providerMessageId)
      ).toEqual(['moved-1', second.providerMessageId, 'moved-3']);
    });

    test('starts from the unseen messages of a channel configured so', async () => {
      use({ MESSAGING_CHANNELS: { memory: { startFrom: 'unseen' } } });
      listen();
      const { providerMessageId } = app.mailbox.deliver({ subject: 'order 1' });
      app.mailbox.deliver({ subject: 'order 2' });
      await app.service.acknowledge('memory', providerMessageId, {
        seen: true
      });

      await expect(app.inbox.sync('memory')).resolves.toBe(1);
      await app.inbox.idle();

      expect(handled).toEqual([{ subject: 'order 2', attempt: 1 }]);
    });

    test('leaves out only the listener whose filter throws', async () => {
      use();
      listen();
      onMessage(
        {
          name: 'broken',
          filter: {
            match: () => {
              throw new Error('broken rule');
            }
          }
        },
        jest.fn()
      );
      app.mailbox.deliver({ subject: 'order' });

      await expect(app.inbox.sync('memory')).resolves.toBe(1);
      await app.inbox.idle();
      removeMessageListener('broken');

      expect(handled).toHaveLength(1);
      expect(
        app.tables.InboundMessageDelivery.rows.map(({ listener }) => listener)
      ).toEqual(['orders']);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'memory', listener: 'broken' }),
        'The filter of a message listener failed, the message is not handed to it'
      );
    });

    test('reads a channel once more for a call made while it is read', async () => {
      use();
      listen();
      const driver = await app.service.driver('memory');
      const pull = jest.spyOn(driver, 'pull');
      app.mailbox.deliver({ subject: 'order 1' });

      const first = app.inbox.sync('memory');
      const second = app.inbox.sync('memory');
      const third = app.inbox.sync('memory');
      app.mailbox.deliver({ subject: 'order 2' });

      expect(third).toBe(second);
      expect(await first).toBeGreaterThanOrEqual(1);
      expect((await first) + (await second)).toBe(2);
      await app.inbox.idle();
      expect(handled).toHaveLength(2);
      expect(pull.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    test('reads again after a read that failed', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order' });
      app.mailbox.failure = new Error('connection lost');

      const first = app.inbox.sync('memory');
      const second = app.inbox.sync('memory');

      await expect(first).rejects.toThrow('connection lost');
      await expect(second).resolves.toBe(1);
    });

    test('leaves a channel another instance reads to that one', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order' });
      const lock = jest
        .spyOn(inject(Memory), 'lock')
        .mockRejectedValueOnce(
          new LockError(ErrorCode.LockNotAcquired, 'held')
        );

      await expect(app.inbox.sync('memory')).resolves.toBe(0);
      expect(app.tables.InboundMessage.rows).toEqual([]);

      // A memory that is down is not a channel read elsewhere
      lock.mockRejectedValueOnce(new Error('down'));
      await expect(app.inbox.sync('memory')).rejects.toThrow('down');
    });

    test('reads without a lock when the application has no memory', async () => {
      use({}, { memory: false });
      listen();
      app.mailbox.deliver({ subject: 'order' });

      await expect(app.inbox.sync('memory')).resolves.toBe(1);
    });

    test('stops when another instance moved the cursor', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order' });
      jest
        .spyOn(app.tables.MessageCursor, 'updateMany')
        .mockResolvedValueOnce({ count: 0 });

      await expect(app.inbox.sync('memory')).resolves.toBe(0);

      expect(app.tables.InboundMessage.rows).toEqual([]);
    });

    test('uses the cursor another instance created meanwhile', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order' });
      const cursor = { id: 'c1', channel: 'memory', cursor: '' };
      app.tables.MessageCursor.rows.push(cursor);
      jest
        .spyOn(app.tables.MessageCursor, 'findFirst')
        .mockResolvedValueOnce(null);

      await expect(app.inbox.sync('memory')).resolves.toBe(1);
      expect(app.tables.MessageCursor.rows).toHaveLength(1);
    });

    test('fails when the cursor of a channel cannot be created', async () => {
      use();
      listen();
      app.tables.MessageCursor.failures.create = new Error('no table');

      await expect(app.inbox.sync('memory')).rejects.toThrow();
    });

    test('rolls the messages of a round back when storing one fails', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order' });
      app.tables.InboundMessageDelivery.failures.create = new Error('full');

      await expect(app.inbox.sync('memory')).rejects.toThrow();

      expect(app.tables.InboundMessage.rows).toEqual([]);
      expect(app.tables.MessageCursor.one()!.cursor).toBe('');
      await expect(app.inbox.sync('memory')).resolves.toBe(1);
    });

    test('stores a round again when another run stored one of its messages meanwhile', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order' });
      app.tables.InboundMessage.failures.create = prismaError(
        'P2002',
        'Unique constraint failed'
      );

      await expect(app.inbox.sync('memory')).resolves.toBe(1);

      expect(app.tables.InboundMessage.rows).toHaveLength(1);
      expect(app.tables.InboundMessageDelivery.rows).toHaveLength(1);
      expect(logger.warn).not.toHaveBeenCalled();
    });

    test('reads nothing without the tables of the inbox or a polled driver', async () => {
      use({ MESSAGING_INBOX_ENABLED: false });
      listen();
      app.mailbox.deliver({ subject: 'order' });

      expect(app.inbox.enabled()).toBe(false);
      await expect(app.inbox.sync('memory')).resolves.toBe(0);
      await expect(app.inbox.poll()).resolves.toBe(0);

      use({ MESSAGING_CHANNELS: { hook: { driver: 'stub' } } });
      stubChannel(['webhook']);
      listen();
      await expect(app.inbox.sync('hook')).resolves.toBe(0);
    });
  });

  describe('poll', () => {
    test('reads the polled and the watched channels a listener listens on', async () => {
      use({
        MESSAGING_CHANNELS: {
          ...FROM_START,
          polled: { driver: 'memory', receive: 'poll', startFrom: 'beginning' },
          hooked: {
            driver: 'memory',
            receive: 'webhook',
            startFrom: 'beginning'
          },
          unheard: { driver: 'memory', startFrom: 'beginning' }
        }
      });
      listen({ channel: ['memory', 'polled', 'hooked'] });
      for (const channel of ['memory', 'polled', 'hooked', 'unheard']) {
        memoryMailbox(channel).deliver({ subject: `order of ${channel}` });
      }

      expect(app.inbox.listenedChannels()).toEqual([
        'memory',
        'polled',
        'hooked'
      ]);
      await expect(app.inbox.poll()).resolves.toBe(2);
      await app.inbox.idle();

      expect(handled.map(({ subject }) => subject)).toEqual([
        'order of memory',
        'order of polled'
      ]);
    });

    test('reads the other channels when one fails', async () => {
      use({
        MESSAGING_CHANNELS: {
          broken: { driver: 'memory', startFrom: 'beginning' },
          ...FROM_START
        }
      });
      listen();
      memoryMailbox('broken').failure = new Error('refused');
      app.mailbox.deliver({ subject: 'order' });

      await expect(app.inbox.poll()).resolves.toBe(1);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'broken' }),
        'Reading the messages of a channel failed'
      );
    });
  });

  describe('receiveMode', () => {
    test('resolves auto by what the driver of a channel can do', async () => {
      use({
        MESSAGING_CHANNELS: {
          stub: {},
          fixed: { driver: 'stub', receive: 'none' }
        }
      });

      await expect(app.inbox.receiveMode('memory')).resolves.toBe('watch');
      await expect(app.inbox.receiveMode('fixed')).resolves.toBe('none');

      for (const [capabilities, mode] of [
        [['webhook', 'poll'], 'webhook'],
        [['poll'], 'poll'],
        [['watch'], 'none']
      ] as const) {
        use({ MESSAGING_CHANNELS: { stub: {} } });
        stubChannel([...capabilities]);
        await expect(app.inbox.receiveMode('stub')).resolves.toBe(mode);
      }
    });
  });

  describe('receiveWebhook', () => {
    const request = (body: unknown, headers: Record<string, string> = {}) => ({
      method: 'POST',
      url: 'http://localhost/messaging/webhooks/memory',
      headers,
      query: {},
      body: Buffer.from(JSON.stringify(body))
    });

    test('stores the messages of a request and hands them out', async () => {
      use({
        MESSAGING_CHANNELS: {
          memory: { afterReceive: 'seen', webhookSecret: 'hook-secret' }
        }
      });
      listen({ filter: { kind: 'sms' } }, (message) => {
        handled.push({ subject: message.text, attempt: 1 });
      });

      const response = await app.inbox.receiveWebhook(
        'memory',
        request(
          {
            messages: [
              { kind: 'sms', from: '+385911234567', text: 'STOP' },
              { kind: 'email', subject: 'ignored' }
            ]
          },
          { 'x-messaging-secret': 'hook-secret' }
        )
      );
      await app.inbox.idle();

      expect(response).toBeUndefined();
      expect(handled).toEqual([{ subject: 'STOP', attempt: 1 }]);
      expect(app.tables.InboundMessage.rows).toHaveLength(1);
      expect(app.tables.MessageCursor.rows).toEqual([]);
      expect(app.mailbox.messages().map(({ seen }) => seen)).toEqual([
        true,
        false
      ]);
    });

    test('stores a message a provider posts again once', async () => {
      use();
      listen();
      const body = { providerMessageId: 'SM1', subject: 'order' };

      await app.inbox.receiveWebhook('memory', request(body));
      await app.inbox.receiveWebhook('memory', request(body));
      await app.inbox.idle();

      expect(app.tables.InboundMessage.rows).toHaveLength(1);
      expect(handled).toHaveLength(1);
    });

    test('stores nothing without a listener, and refuses a request that is not of the provider', async () => {
      use({ MESSAGING_CHANNELS: { memory: { webhookSecret: 'hook-secret' } } });

      await expect(
        app.inbox.receiveWebhook('memory', request({ subject: 'order' }))
      ).rejects.toMatchObject({ code: 'MESSAGING_WEBHOOK_INVALID' });

      await app.inbox.receiveWebhook(
        'memory',
        request({ subject: 'order' }, { 'x-messaging-secret': 'hook-secret' })
      );
      expect(app.tables.InboundMessage.rows).toEqual([]);
    });
  });

  describe('deliver', () => {
    test('queues a job per delivery when the application has a queue', async () => {
      use({}, { queue: true });
      listen({ attempts: 2 });
      listen({ name: 'bulk', queue: 'bulk-messages', concurrency: 1 });
      await app.inbox.onShutdown();
      await app.inbox.onReady();
      app.mailbox.deliver({ subject: 'order' });

      await app.inbox.sync('memory');

      expect(handled).toEqual([]);
      expect(app.queue!.sent).toEqual([
        {
          queue: MESSAGING_QUEUE,
          name: 'orders',
          options: {
            attempts: 2,
            backoff: { type: 'exponential', delay: 2000 }
          }
        },
        {
          queue: 'bulk-messages',
          name: 'bulk',
          options: {
            attempts: 5,
            backoff: { type: 'exponential', delay: 2000 }
          }
        }
      ]);
      expect([...app.queue!.concurrency]).toEqual([
        ['messaging-send', 4],
        [MESSAGING_QUEUE, 4],
        ['bulk-messages', 1]
      ]);

      await expect(app.queue!.run()).resolves.toEqual([]);
      expect(handled).toHaveLength(2);
      expect(app.tables.InboundMessage.one()!.status).toBe('processed');
    });

    test('runs the handler of a direct listener although the application has a queue', async () => {
      use({}, { queue: true });
      listen({ delivery: 'direct' });
      app.mailbox.deliver({ subject: 'order' });

      await app.inbox.sync('memory');
      await app.inbox.idle();

      expect(app.queue!.sent).toEqual([]);
      expect(handled).toHaveLength(1);
    });

    test('lets the queue retry a failing handler until the attempts of the listener', async () => {
      use({}, { queue: true });
      listen({ attempts: 2 }, () => {
        throw new Error('database down');
      });
      app.mailbox.deliver({ subject: 'order' });
      await app.inbox.sync('memory');
      const { id } = app.tables.InboundMessageDelivery.one()!;

      const errors = await app.queue!.run();

      expect(errors.map((error) => error.message)).toEqual(['database down']);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ job: { deliveryId: id } }),
        'Handling a message failed, tried again'
      );
      expect(app.tables.InboundMessageDelivery.one()).toMatchObject({
        status: 'pending',
        attempts: 1,
        lastError: 'database down'
      });

      await expect(app.inbox.deliver(id)).resolves.toBeUndefined();

      expect(app.tables.InboundMessageDelivery.one()).toMatchObject({
        status: 'failed',
        attempts: 2
      });
      expect(app.tables.InboundMessage.one()).toMatchObject({
        status: 'failed'
      });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ listener: 'orders' }),
        'Handling a message failed, its delivery is marked as failed'
      );
      // A settled delivery is not handled again
      await app.inbox.deliver(id);
      expect(app.tables.InboundMessageDelivery.one()!.attempts).toBe(2);
    });

    test('keeps a message as received while another listener has it pending', async () => {
      use({ MESSAGING_INBOX_MAX_ATTEMPTS: 1 });
      let fail = true;
      listen({}, () => {
        if (fail) {
          throw new Error('not yet');
        }
      });
      listen({ name: 'gone' });
      app.mailbox.deliver({ subject: 'order' });
      // The second listener is removed before its delivery runs
      jest
        .spyOn(app.tables.InboundMessageDelivery, 'findFirst')
        .mockImplementationOnce(async (args) => {
          removeMessageListener('gone');
          return app.tables.InboundMessageDelivery.findFirst(args);
        });

      await app.inbox.sync('memory');
      await app.inbox.idle();

      expect(
        app.tables.InboundMessageDelivery.rows.map((row) => row.status)
      ).toEqual(['failed', 'pending']);
      expect(app.tables.InboundMessage.one()!.status).toBe('received');
      fail = false;
    });

    test('ignores an unknown delivery and fails the one of a deleted message', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order' });
      // Stored without being handed out
      jest
        .spyOn(app.inbox as never, 'dispatchAll' as never)
        .mockResolvedValueOnce(undefined as never);
      await app.inbox.sync('memory');
      const { id } = app.tables.InboundMessageDelivery.one()!;
      app.tables.InboundMessage.rows = [];

      await expect(app.inbox.deliver('unknown')).resolves.toBeUndefined();
      await app.inbox.processJob({ data: { deliveryId: id } } as never);

      expect(handled).toEqual([]);
      expect(app.tables.InboundMessageDelivery.one()).toMatchObject({
        status: 'failed',
        attempts: 1,
        lastError: expect.stringContaining('is not stored')
      });
    });

    test('hands a delivery out again later when its job cannot be queued', async () => {
      use({}, { queue: true });
      listen();
      app.mailbox.deliver({ subject: 'order' });
      app.queue!.sendError = new Error('redis down');

      await expect(app.inbox.sync('memory')).resolves.toBe(1);

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ listener: 'orders' }),
        'Queueing a received message failed, handed out again later'
      );
      const later = new Date(Date.now() + 61_000);
      await expect(app.inbox.redeliver(later, 10)).resolves.toBe(1);
      await app.queue!.run();
      expect(handled).toHaveLength(1);
    });
  });

  describe('lease', () => {
    test('holds a delivery while its handler runs, so a second worker leaves it', async () => {
      use();
      let finish: () => void = () => undefined;
      listen({}, async (message) => {
        await new Promise<void>((resolve) => (finish = resolve));
        handled.push({ subject: message.subject, attempt: 1 });
      });
      app.mailbox.deliver({ subject: 'order' });
      jest.useFakeTimers();
      await app.inbox.sync('memory');
      await jest.advanceTimersByTimeAsync(0);
      const delivery = app.tables.InboundMessageDelivery.one()!;
      const taken = delivery.leasedUntil.getTime();
      expect(taken).toBe(Date.now() + 60_000);

      // The same delivery handed out again, i.e. while its job waited in a busy queue
      await app.inbox.deliver(delivery.id);
      delivery.updatedAt = new Date(Date.now() - 120_000);
      await expect(app.inbox.redeliver(new Date(), 10)).resolves.toBe(0);

      // Renewed while the handler runs, however long it takes
      await jest.advanceTimersByTimeAsync(20_000);
      expect(delivery.leasedUntil.getTime()).toBe(taken + 20_000);

      finish();
      await jest.advanceTimersByTimeAsync(0);
      await app.inbox.idle();
      expect(handled).toHaveLength(1);
      expect(delivery).toMatchObject({
        status: 'processed',
        attempts: 1,
        leasedUntil: null
      });
    });

    test('takes the delivery of a worker that stopped, once its lease ran out', async () => {
      use({}, { queue: true });
      listen();
      app.mailbox.deliver({ subject: 'order' });
      await app.inbox.sync('memory');
      const delivery = app.tables.InboundMessageDelivery.one()!;

      delivery.leasedUntil = new Date(Date.now() + 30_000);
      await app.inbox.deliver(delivery.id);
      expect(handled).toEqual([]);

      delivery.leasedUntil = new Date(Date.now() - 1000);
      await app.inbox.deliver(delivery.id);
      expect(handled).toHaveLength(1);
      expect(delivery.leasedUntil).toBeNull();
    });

    test('takes no delivery whose message cannot be read', async () => {
      use({}, { queue: true });
      listen();
      app.mailbox.deliver({ subject: 'order' });
      await app.inbox.sync('memory');
      const delivery = app.tables.InboundMessageDelivery.one()!;
      // The first read is the one of the delivery, the second the one of its message
      const findFirst = app.tables.InboundMessage.findFirst;
      app.tables.InboundMessage.findFirst = async () => {
        app.tables.InboundMessage.findFirst = findFirst;
        throw prismaError('P1001', 'Database down');
      };

      await expect(app.inbox.deliver(delivery.id)).rejects.toThrow();
      expect(delivery.leasedUntil ?? null).toBeNull();

      await app.inbox.deliver(delivery.id);
      expect(handled).toHaveLength(1);
    });

    test('frees a delivery whose handler failed, for the next attempt', async () => {
      use({}, { queue: true });
      listen({}, () => {
        throw new Error('not yet');
      });
      app.mailbox.deliver({ subject: 'order' });
      await app.inbox.sync('memory');
      const delivery = app.tables.InboundMessageDelivery.one()!;

      await expect(app.inbox.deliver(delivery.id)).rejects.toThrow('not yet');

      expect(delivery).toMatchObject({
        status: 'pending',
        attempts: 1,
        leasedUntil: null
      });
    });
  });

  describe('redeliver', () => {
    test('hands the deliveries no handler finished to their listeners again', async () => {
      use();
      let fail = true;
      listen({}, (message, { attempt }) => {
        if (fail) {
          throw new Error('not yet');
        }
        handled.push({ subject: message.subject, attempt });
      });
      app.mailbox.deliver({ subject: 'order' });
      await app.inbox.sync('memory');
      await app.inbox.idle();

      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ listener: 'orders' }),
        'Handling a message failed, handed out again later'
      );
      // Left to its handler for a minute
      await expect(app.inbox.redeliver(new Date(), 10)).resolves.toBe(0);

      fail = false;
      const later = new Date(Date.now() + 61_000);
      await expect(app.inbox.redeliver(later, 10)).resolves.toBe(1);
      await app.inbox.idle();

      expect(handled).toEqual([{ subject: 'order', attempt: 2 }]);
      expect(app.tables.InboundMessage.one()!.status).toBe('processed');
    });

    test('hands nothing out without a listener', async () => {
      use();

      await expect(app.inbox.redeliver(new Date(), 10)).resolves.toBe(0);
    });
  });

  describe('replay', () => {
    test('hands the failed deliveries out again with their attempts counted from the start', async () => {
      use({ MESSAGING_INBOX_MAX_ATTEMPTS: 1 });
      let fail = true;
      listen({}, (message, { attempt }) => {
        if (fail) {
          throw new Error('bug');
        }
        handled.push({ subject: message.subject, attempt });
      });
      app.mailbox.deliver({ subject: 'order 1' });
      app.mailbox.deliver({ subject: 'order 2' });
      await app.inbox.sync('memory');
      await app.inbox.idle();
      expect(app.tables.InboundMessage.rows.map((row) => row.status)).toEqual([
        'failed',
        'failed'
      ]);

      fail = false;
      const [first] = app.tables.InboundMessage.rows;
      await expect(app.inbox.replay(first.id)).resolves.toBe(1);
      await app.inbox.idle();

      expect(handled).toEqual([{ subject: 'order 1', attempt: 1 }]);
      expect(app.tables.InboundMessage.rows.map((row) => row.status)).toEqual([
        'processed',
        'failed'
      ]);

      await expect(app.inbox.replay()).resolves.toBe(1);
      await app.inbox.idle();
      expect(handled).toHaveLength(2);
      await expect(app.inbox.replay()).resolves.toBe(0);
    });

    test('skips a delivery another call replayed first', async () => {
      use({ MESSAGING_INBOX_MAX_ATTEMPTS: 1 });
      listen({}, () => {
        throw new Error('bug');
      });
      app.mailbox.deliver({ subject: 'order' });
      await app.inbox.sync('memory');
      await app.inbox.idle();
      jest
        .spyOn(app.tables.InboundMessageDelivery, 'updateMany')
        .mockResolvedValueOnce({ count: 0 });

      await expect(app.inbox.replay()).resolves.toBe(0);
    });

    test('replays nothing without the tables of the inbox', async () => {
      use({ MESSAGING_INBOX_ENABLED: false });

      await expect(app.inbox.replay()).resolves.toBe(0);
    });
  });

  describe('prune', () => {
    test('deletes the handled messages older than the retention with their deliveries', async () => {
      use({ MESSAGING_INBOX_RETENTION: '1d' });
      listen();
      app.mailbox.deliver({ subject: 'order 1' });
      app.mailbox.deliver({ subject: 'order 2' });
      await app.inbox.sync('memory');
      await app.inbox.idle();
      const [old] = app.tables.InboundMessage.rows;
      old.processedAt = new Date(Date.now() - 2 * 86_400_000);

      const findMany = jest.spyOn(app.tables.InboundMessage, 'findMany');

      await expect(app.inbox.prune(new Date())).resolves.toBe(2);

      expect(app.tables.InboundMessage.rows).toHaveLength(1);
      expect(app.tables.InboundMessageDelivery.rows).toHaveLength(1);
      // Only the IDs are read, in rounds until none is left
      expect(findMany).toHaveBeenCalledTimes(2);
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ select: { id: true }, take: 1000 })
      );
      await expect(app.inbox.prune(new Date())).resolves.toBe(0);
    });

    test('keeps every message without a retention', async () => {
      use({ MESSAGING_INBOX_RETENTION: 0 });

      await expect(app.inbox.prune(new Date())).resolves.toBe(0);
    });
  });

  describe('onReady', () => {
    test('watches the listened channels and reads the messages they tell of', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order 1' });

      await app.inbox.onReady();
      await app.inbox.sync('memory');
      await app.inbox.idle();
      expect(handled).toHaveLength(1);

      app.mailbox.deliver({ subject: 'order 2' });
      await app.inbox.sync('memory');
      await app.inbox.idle();
      expect(handled).toHaveLength(2);

      // Watched once, also when started again
      await app.inbox.onReady();
      await app.inbox.onShutdown();
      app.mailbox.deliver({ subject: 'order 3' });
      await app.inbox.idle();
      expect(handled).toHaveLength(2);
    });

    test('watches nothing in an instance that does not receive', async () => {
      use({ MESSAGING_RECEIVE_ENABLED: false });
      listen();
      const driver = await app.service.driver('memory');
      const watch = jest.spyOn(driver, 'watch');

      await app.inbox.onReady();

      expect(watch).not.toHaveBeenCalled();
    });

    test('watches only the channels received by a connection', async () => {
      use({
        MESSAGING_CHANNELS: { memory: { receive: 'poll' } }
      });
      listen();
      const driver = await app.service.driver('memory');
      const watch = jest.spyOn(driver, 'watch');

      await app.inbox.onReady();

      expect(watch).not.toHaveBeenCalled();
    });

    test('tries a channel that cannot be watched again later', async () => {
      jest.useFakeTimers();
      use({ MESSAGING_CHANNELS: { stub: { receive: 'watch' } } });
      stubChannel(['watch', 'poll']);
      StubChannel.watch.mockRejectedValueOnce(new Error('refused'));
      listen({ channel: 'stub' });

      await app.inbox.onReady();

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'stub' }),
        'Watching a messaging channel failed, tried again later'
      );
      await jest.advanceTimersByTimeAsync(30_000);
      expect(StubChannel.watch).toHaveBeenCalledTimes(2);

      // A failed read of a watched channel is logged
      const [onChange] = StubChannel.watch.mock.calls[1];
      jest
        .spyOn(app.inbox as never, 'runSync' as never)
        .mockRejectedValueOnce(new Error('lost') as never);
      onChange();
      await jest.advanceTimersByTimeAsync(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'stub' }),
        'Reading the messages of a watched channel failed'
      );
    });

    test('does not retry a channel once the application stops', async () => {
      jest.useFakeTimers();
      use({ MESSAGING_CHANNELS: { stub: { receive: 'watch' } } });
      stubChannel(['watch', 'poll']);
      StubChannel.watch.mockRejectedValueOnce(new Error('refused'));
      listen({ channel: 'stub' });

      await app.inbox.onReady();
      await app.inbox.onShutdown();
      await jest.advanceTimersByTimeAsync(60_000);

      expect(StubChannel.watch).toHaveBeenCalledTimes(1);
    });

    test('closes a connection opened while the application stopped', async () => {
      use({ MESSAGING_CHANNELS: { stub: { receive: 'watch' } } });
      stubChannel(['watch', 'poll']);
      StubChannel.watch.mockImplementationOnce(() => app.inbox.onShutdown());
      listen({ channel: 'stub' });

      await app.inbox.onReady();

      expect(StubChannel.stop).toHaveBeenCalledTimes(1);
    });
  });

  describe('onShutdown', () => {
    test('closes the watched channels, a failing one logged', async () => {
      use({ MESSAGING_CHANNELS: { stub: { receive: 'watch' } } });
      stubChannel(['watch', 'poll']);
      StubChannel.stop.mockRejectedValueOnce(new Error('socket closed'));
      listen({ channel: 'stub' });
      await app.inbox.onReady();

      await app.inbox.onShutdown();
      await app.inbox.onDestroy();

      expect(StubChannel.stop).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        'Closing a watched channel failed'
      );
    });

    test('closes the watched channels at once, leaving one that does not close in time', async () => {
      use({
        MESSAGING_CHANNELS: {
          stub: { receive: 'watch' },
          other: { driver: 'stub', receive: 'watch' }
        }
      });
      stubChannel(['watch', 'poll']);
      // A provider that went silent
      StubChannel.stop.mockReturnValueOnce(new Promise(() => undefined));
      listen({ channel: ['stub', 'other'] });
      await app.inbox.onReady();
      jest.useFakeTimers();

      let stopped = false;
      const stopping = app.inbox.onShutdown().then(() => (stopped = true));
      await jest.advanceTimersByTimeAsync(4900);
      expect(StubChannel.stop).toHaveBeenCalledTimes(2);
      expect(stopped).toBe(false);
      await jest.advanceTimersByTimeAsync(100);
      await stopping;

      expect(logger.warn).toHaveBeenCalledWith(
        { channel: 'stub' },
        'A watched channel did not close in time, left to the end of the process'
      );
    });

    test('starts no read once it stops', async () => {
      use();
      listen();
      app.mailbox.deliver({ subject: 'order 1' });
      await app.inbox.onShutdown();

      await expect(app.inbox.sync('memory')).resolves.toBe(0);
      await expect(app.inbox.poll()).resolves.toBe(0);

      expect(app.tables.InboundMessage.rows).toEqual([]);
    });
  });

  describe('onDestroy', () => {
    test('leaves a read that does not end in time to the next start', async () => {
      use();
      listen();
      const driver = await app.service.driver('memory');
      // A provider that went silent
      jest.spyOn(driver, 'pull').mockReturnValue(new Promise(() => undefined));
      void app.inbox.sync('memory');
      await new Promise((resolve) => setImmediate(resolve));
      await app.inbox.onShutdown();
      jest.useFakeTimers();

      let destroyed = false;
      const destroying = app.inbox.onDestroy().then(() => (destroyed = true));
      await jest.advanceTimersByTimeAsync(4900);
      expect(destroyed).toBe(false);
      await jest.advanceTimersByTimeAsync(100);
      await destroying;

      expect(logger.warn).toHaveBeenCalledWith(
        { channels: ['memory'] },
        'The read of a messaging channel did not end in time, left to the next start'
      );
    });

    test('waits for the running read and handler, the waiting messages left to the next start', async () => {
      use({ MESSAGING_INBOX_DELIVERY: 'direct' });
      let finish: () => void = () => undefined;
      listen({}, async (message) => {
        await new Promise<void>((resolve) => (finish = resolve));
        handled.push({ subject: message.subject, attempt: 1 });
      });
      app.mailbox.deliver({ subject: 'order 1' });
      app.mailbox.deliver({ subject: 'order 2' });
      await app.inbox.sync('memory');
      // The first handler runs, the second message waits for it
      await new Promise((resolve) => setImmediate(resolve));
      await app.inbox.onShutdown();

      let destroyed = false;
      const destroy = app.inbox.onDestroy().then(() => (destroyed = true));
      await new Promise((resolve) => setImmediate(resolve));
      expect(destroyed).toBe(false);
      finish();
      await destroy;

      expect(handled).toEqual([{ subject: 'order 1', attempt: 1 }]);
      expect(
        app.tables.InboundMessageDelivery.rows.map(({ status }) => status)
      ).toEqual(['processed', 'pending']);
    });
  });
});
