import {
  configOverrides,
  createLogger,
  HealthCheckResult,
  MessageChannel,
  MessageChannelCapability,
  MessageSendResult,
  OutboundMessage,
  Queue
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { context } from '@appweaver/core/internal';
import { prismaError, resetContext } from '@appweaver/testing';
import {
  channelRegistry,
  registerMessageChannel
} from '../../channel/channel-registry';
import { memoryMailbox } from '../../channel/memory-channel';
import { MessageSender } from '../../service/message-sender';
import { SentMessages } from '../../service/sent-messages';
import {
  clearMessagingOverrides,
  MemoryTable,
  TestQueue
} from '../fixtures/messaging-app';

const logger = createLogger('messaging');

/** A channel whose provider fails as the test tells. */
class FailingChannel extends MessageChannel {
  readonly capabilities: readonly MessageChannelCapability[] = ['send'];

  async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }

  async send(_message: OutboundMessage): Promise<MessageSendResult> {
    throw new Error('socket hang up');
  }
}

const DAY = 24 * 60 * 60_000;

describe('sent-messages', () => {
  let queue: TestQueue;
  let table: MemoryTable;
  let sender: MessageSender;
  let sent: SentMessages;

  /**
   * Creates the sender and the store, with a queue and the table of the sent messages unless told otherwise.
   * `willRetry` tells whether the queue tries a failed job again.
   */
  function use(
    options: {
      queue?: boolean;
      table?: boolean;
      willRetry?: () => boolean;
    } = {}
  ): void {
    resetContext();
    queue = new TestQueue();
    table = new MemoryTable('SentMessage');
    const { willRetry } = options;
    if (willRetry) {
      const get = queue.get.bind(queue);
      queue.get = (name) => ({ ...get(name), willRetry });
    }
    if (options.queue !== false) {
      define(queue, Queue);
    }
    if (options.table !== false) {
      context.resource.services.set('SentMessage', { client: table } as never);
    }
    sender = new MessageSender(channelRegistry());
    sent = new SentMessages();
  }

  const message = { channel: 'stored', to: '+385911234567', text: 'Hi' };

  beforeEach(() => {
    clearMessagingOverrides();
    configOverrides.MESSAGING_CHANNELS = {
      stored: {
        driver: 'memory',
        address: '+15005550006',
        storeSent: true
      },
      plain: { driver: 'memory' },
      broken: { driver: 'failing', storeSent: true }
    };
    registerMessageChannel('failing', FailingChannel);
    memoryMailbox('stored').reset();
    memoryMailbox('plain').reset();
    jest.spyOn(logger, 'error').mockImplementation();
    jest.spyOn(logger, 'warn').mockImplementation();
    use();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    registerMessageChannel('failing', undefined);
    clearMessagingOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('SentMessages', () => {
    describe('enabled', () => {
      test('tells whether the model has its table', () => {
        expect(sent.enabled()).toBe(true);

        use({ table: false });
        expect(sent.enabled()).toBe(false);
      });
    });

    describe('record', () => {
      test('stores a message of a storing channel before it is queued, then what its provider answered', async () => {
        await sender.send({
          ...message,
          subject: 'Order',
          providerOptions: { contentSid: 'HX1' }
        });

        expect(table.rows).toHaveLength(1);
        const [row] = table.rows;
        expect(row).toMatchObject({
          channel: 'stored',
          toAddress: '+385911234567',
          fromAddress: '+15005550006',
          subject: 'Order',
          bodyText: 'Hi',
          providerOptions: { contentSid: 'HX1' },
          status: 'queued',
          attempts: 0
        });
        expect(queue.jobs[0].data.sentId).toBe(row.id);

        await queue.run();

        expect(table.rows[0]).toMatchObject({
          status: 'sent',
          attempts: 1,
          providerMessageId: 'memory-sent-1',
          providerStatus: 'sent',
          lastError: null,
          sentAt: expect.any(Date)
        });
      });

      test('stores nothing of a channel that does not store, unless the message asks for it', async () => {
        await sender.send({ ...message, channel: 'plain' });
        expect(table.rows).toEqual([]);
        expect(queue.jobs[0].data).not.toHaveProperty('sentId');

        await sender.send({ ...message, channel: 'plain', store: true });
        expect(table.rows).toHaveLength(1);
        expect(queue.jobs[1].data.message).not.toHaveProperty('store');
      });

      test('leaves out a message that is not to be stored, i.e. one carrying a code', async () => {
        await sender.send({ ...message, text: 'Code: 123456', store: false });
        await queue.run();

        expect(table.rows).toEqual([]);
        expect(memoryMailbox('stored').sent()).toHaveLength(1);
      });

      test('stores the sender of the message, its bodies cut and its files without their content', async () => {
        configOverrides.MESSAGING_BODY_MAX_SIZE = 5;

        await sender.send({
          ...message,
          from: '+15005550001',
          text: 'A long text',
          html: '<p>A long text</p>',
          media: [
            { url: 'https://example.com/a.png', contentType: 'image/png' },
            { filename: 'a.txt', content: Buffer.from('hello') },
            { filename: 'b.txt', content: Buffer.from('hi').toString('base64') }
          ]
        });

        expect(table.rows[0]).toMatchObject({
          fromAddress: '+15005550001',
          bodyText: 'A lon',
          bodyHtml: '<p>A ',
          media: [
            { url: 'https://example.com/a.png', contentType: 'image/png' },
            { filename: 'a.txt', size: 5 },
            { filename: 'b.txt', size: 2 }
          ]
        });
      });

      test('stores the messages of a bulk send, and of a waited one', async () => {
        await sender.sendBulk([message, { ...message, to: '+385917654321' }]);
        const waited = sender.sendAndWait(message);
        await new Promise(setImmediate);
        await queue.run();
        await waited;

        expect(table.rows.map(({ status }) => status)).toEqual([
          'sent',
          'sent',
          'sent'
        ]);
      });

      test('stores a message sent without a queue provider', async () => {
        use({ queue: false });

        await sender.send(message);

        expect(table.rows[0]).toMatchObject({ status: 'sent', attempts: 1 });
      });

      test('sends a message whose record cannot be stored', async () => {
        table.failures.create = prismaError('P1001', 'Database down');

        await sender.send(message);
        await queue.run();

        expect(table.rows).toEqual([]);
        expect(memoryMailbox('stored').sent()).toHaveLength(1);
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'stored' }),
          'A sent message could not be stored, it is sent without its record'
        );
      });

      test('warns once of a storing channel without the table, and sends its messages', async () => {
        use({ table: false });

        await sender.send(message);
        await sender.send(message);
        await queue.run();

        expect(memoryMailbox('stored').sent()).toHaveLength(2);
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith(
          { channel: 'stored' },
          'The sent messages of the channel are not stored: the SentMessage model has no table'
        );
      });
    });

    describe('failed', () => {
      test('counts a failed attempt, the message failed once its job gave up', async () => {
        const willRetry = jest.fn(() => true);
        use({ willRetry });
        await sender.send({ ...message, channel: 'broken' });
        const [job] = queue.jobs;

        await queue.run();
        expect(table.rows[0]).toMatchObject({
          status: 'queued',
          attempts: 1,
          lastError: expect.stringContaining('socket hang up')
        });

        willRetry.mockReturnValue(false);
        queue.jobs.push(job);
        await queue.run();
        expect(table.rows[0]).toMatchObject({ status: 'failed', attempts: 2 });
      });

      test('fails a message at once without a queue provider', async () => {
        use({ queue: false });

        await expect(
          sender.send({ ...message, channel: 'broken' })
        ).rejects.toThrow('socket hang up');

        expect(table.rows[0]).toMatchObject({ status: 'failed', attempts: 1 });
        expect(table.rows[0].sentAt).toBeUndefined();
      });

      test('logs an update that fails, the outcome of the send kept', async () => {
        await sender.send(message);
        table.failures.updateMany = prismaError('P1001', 'Database down');

        await expect(queue.run()).resolves.toEqual([]);

        expect(table.rows[0].status).toBe('queued');
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ id: table.rows[0].id }),
          'A stored sent message could not be updated'
        );
      });
    });

    describe('gaveUp', () => {
      test('fails the stored messages the queue refused', async () => {
        queue.sendError = new Error('redis down');
        await expect(sender.send(message)).rejects.toThrow('redis down');

        queue.sendError = new Error('redis down');
        await expect(sender.sendBulk([message, message])).rejects.toThrow(
          'redis down'
        );

        expect(table.rows).toHaveLength(3);
        for (const row of table.rows) {
          expect(row).toMatchObject({
            status: 'failed',
            attempts: 0,
            lastError: 'redis down'
          });
        }
      });

      test('changes nothing for a message without a record', async () => {
        await expect(sent.gaveUp(undefined)).resolves.toBeUndefined();
        expect(table.rows).toEqual([]);
      });
    });

    describe('prune', () => {
      const now = new Date('2026-12-01T00:00:00.000Z');
      const add = async (channel: string, daysOld: number) => {
        const row = await table.create({
          data: { channel, toAddress: 'a' }
        });
        table.rows.at(-1)!.createdAt = new Date(now.getTime() - daysOld * DAY);
        return row.id as string;
      };

      test('deletes the messages past the retention of the config', async () => {
        await add('stored', 31);
        const kept = await add('stored', 29);

        await expect(sent.prune(now)).resolves.toBe(1);

        expect(table.rows.map(({ id }) => id)).toEqual([kept]);
      });

      test('follows the retention of a channel, and keeps the messages of one set to 0', async () => {
        configOverrides.MESSAGING_CHANNELS = {
          stored: { driver: 'memory', storeSent: true, sentRetention: '7d' },
          plain: { driver: 'memory', sentRetention: 0 }
        };
        await add('stored', 8);
        const kept = [await add('stored', 6), await add('plain', 400)];

        await expect(sent.prune(now)).resolves.toBe(1);

        expect(table.rows.map(({ id }) => id)).toEqual(kept);
      });

      test('keeps the newest messages of a channel up to its number', async () => {
        configOverrides.MESSAGING_SENT_RETENTION = 0;
        configOverrides.MESSAGING_SENT_MAX_MESSAGES = 3;
        configOverrides.MESSAGING_CHANNELS = {
          stored: { driver: 'memory', storeSent: true, sentMaxMessages: 2 },
          plain: { driver: 'memory' }
        };
        const stored = [];
        for (const age of [5, 4, 3, 2]) {
          stored.push(await add('stored', age));
        }
        const plain = [];
        for (const age of [9, 8, 7, 6]) {
          plain.push(await add('plain', age));
        }

        await expect(sent.prune(now)).resolves.toBe(3);

        expect(table.rows.map(({ id }) => id)).toEqual([
          ...stored.slice(2),
          ...plain.slice(1)
        ]);
        await expect(sent.prune(now)).resolves.toBe(0);
      });

      test('deletes the messages of a removed channel by the retention of the config', async () => {
        await add('removed', 31);
        const kept = await add('removed', 1);

        await expect(sent.prune(now)).resolves.toBe(1);
        expect(table.rows.map(({ id }) => id)).toEqual([kept]);

        configOverrides.MESSAGING_SENT_RETENTION = 0;
        table.rows[0].createdAt = new Date(now.getTime() - 400 * DAY);
        await expect(sent.prune(now)).resolves.toBe(0);
      });

      test('deletes nothing without the table', async () => {
        use({ table: false });

        await expect(sent.prune(now)).resolves.toBe(0);
      });
    });
  });
});
