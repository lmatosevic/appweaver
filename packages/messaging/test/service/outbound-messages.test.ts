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
import {
  context,
  runInTransaction,
  settleTransaction
} from '@appweaver/core/internal';
import { prismaError, resetContext } from '@appweaver/testing';
import {
  channelRegistry,
  registerMessageChannel
} from '../../channel/channel-registry';
import { memoryMailbox } from '../../channel/memory-channel';
import { MessageSender } from '../../service/message-sender';
import { OutboundMessages } from '../../service/outbound-messages';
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

describe('outbound-messages', () => {
  let queue: TestQueue;
  let table: MemoryTable;
  let sender: MessageSender;
  let sent: OutboundMessages;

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
    table = new MemoryTable('OutboundMessage');
    const { willRetry } = options;
    if (willRetry) {
      const get = queue.get.bind(queue);
      queue.get = (name) => ({ ...get(name), willRetry });
    }
    if (options.queue !== false) {
      define(queue, Queue);
    }
    if (options.table !== false) {
      context.resource.services.set('OutboundMessage', {
        client: table
      } as never);
    }
    sender = new MessageSender(channelRegistry());
    sent = new OutboundMessages();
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

  describe('OutboundMessages', () => {
    describe('enabled', () => {
      test('tells whether the model has its table', () => {
        expect(sent.enabled()).toBe(true);

        use({ table: false });
        expect(sent.enabled()).toBe(false);
      });
    });

    describe('stores', () => {
      test('gives a message of a storing channel the ID of its record, written once it is sent', async () => {
        await sender.send({
          ...message,
          subject: 'Order',
          providerOptions: { contentSid: 'HX1' }
        });

        // Nothing is written by the code queueing the message, which may be in a transaction
        expect(table.rows).toEqual([]);
        const { outboundId } = queue.jobs[0].data;
        expect(outboundId).toMatch(/^[0-9a-f-]{36}$/);

        await queue.run();

        expect(table.rows).toEqual([
          expect.objectContaining({
            id: outboundId,
            channel: 'stored',
            toAddress: '+385911234567',
            fromAddress: '+15005550006',
            subject: 'Order',
            bodyText: 'Hi',
            providerOptions: { contentSid: 'HX1' },
            status: 'sent',
            attempts: 1,
            providerMessageId: 'memory-sent-1',
            providerStatus: 'sent',
            lastError: null,
            sentAt: expect.any(Date)
          })
        ]);
      });

      test('stores nothing of a channel that does not store, unless the message asks for it', async () => {
        await sender.send({ ...message, channel: 'plain' });
        await sender.send({ ...message, channel: 'plain', store: true });

        expect(queue.jobs[0].data).not.toHaveProperty('outboundId');
        expect(queue.jobs[1].data.message).not.toHaveProperty('store');
        await queue.run();

        expect(table.rows).toHaveLength(1);
      });

      test('leaves out a message that is not to be stored, i.e. one carrying a code', async () => {
        await sender.send({ ...message, text: 'Code: 123456', store: false });
        await queue.run();

        expect(table.rows).toEqual([]);
        expect(memoryMailbox('stored').sent()).toHaveLength(1);
      });

      test('warns once of a message to store without the table, and sends it', async () => {
        use({ table: false });

        await sender.send(message);
        await sender.send(message);
        await queue.run();

        expect(queue.jobs).toEqual([]);
        expect(memoryMailbox('stored').sent()).toHaveLength(2);
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith(
          { channel: 'stored' },
          'A sent message is not stored: the OutboundMessage model has no table'
        );
      });
    });

    describe('sent', () => {
      test('stores the sender of the message, its bodies cut and its files without their content', async () => {
        configOverrides.MESSAGING_STORED_BODY_MAX_LENGTH = 5;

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
        await queue.run();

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
        await expect(queue.run()).resolves.toEqual([]);

        expect(table.rows).toEqual([]);
        expect(memoryMailbox('stored').sent()).toHaveLength(1);
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'stored' }),
          'A sent message could not be stored'
        );
      });

      test('writes the record of a message sent in a transaction once it ended, committed or not', async () => {
        use({ queue: false });
        const transaction = () => ({
          tx: {},
          commitCallbacks: new Map(),
          rollbackCallbacks: []
        });

        const committed = transaction();
        await runInTransaction(committed, () => sender.send(message));
        expect(table.rows).toEqual([]);
        await settleTransaction(committed, true);
        expect(table.rows).toHaveLength(1);

        const rolledBack = transaction();
        await runInTransaction(rolledBack, () => sender.send(message));
        await settleTransaction(rolledBack, false);
        // The message went out, whatever became of the transaction
        expect(table.rows.map(({ status }) => status)).toEqual([
          'sent',
          'sent'
        ]);
      });
    });

    describe('failed', () => {
      test('stores a failed attempt as retrying, and the later ones in the same record', async () => {
        const willRetry = jest.fn(() => true);
        use({ willRetry });
        await sender.send({ ...message, channel: 'broken' });
        const [job] = queue.jobs;

        await queue.run();
        expect(table.rows).toEqual([
          expect.objectContaining({
            id: job.data.outboundId,
            status: 'retrying',
            attempts: 1,
            lastError: expect.stringContaining('socket hang up')
          })
        ]);

        queue.jobs.push(job);
        await queue.run();
        expect(table.rows).toEqual([
          expect.objectContaining({ status: 'retrying', attempts: 2 })
        ]);
      });

      test('marks the message as sent once a later attempt succeeds', async () => {
        use({ willRetry: () => true });
        await sender.send({ ...message, channel: 'broken' });
        const [job] = queue.jobs;
        await queue.run();

        // The same job, its channel working again
        queue.jobs.push({ ...job, data: { ...job.data, channel: 'stored' } });
        await queue.run();

        expect(table.rows).toEqual([
          expect.objectContaining({
            status: 'sent',
            attempts: 2,
            lastError: null,
            sentAt: expect.any(Date)
          })
        ]);
      });

      test('fails a message at once without a queue provider', async () => {
        use({ queue: false });

        await expect(
          sender.send({ ...message, channel: 'broken' })
        ).rejects.toThrow('socket hang up');

        expect(table.rows[0]).toMatchObject({ status: 'failed', attempts: 1 });
        expect(table.rows[0].sentAt).toBeUndefined();
      });

      test('logs a later attempt that cannot be stored, the record keeping the earlier one', async () => {
        use({ willRetry: () => true });
        await sender.send({ ...message, channel: 'broken' });
        const [job] = queue.jobs;
        await queue.run();
        table.failures.updateMany = prismaError('P1001', 'Database down');

        queue.jobs.push(job);
        await queue.run();

        expect(table.rows[0]).toMatchObject({
          status: 'retrying',
          attempts: 1
        });
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ id: job.data.outboundId }),
          'A sent message could not be stored'
        );
      });
    });

    describe('gaveUp', () => {
      test('fails a stored message once its job gave up', async () => {
        const willRetry = jest.fn(() => true);
        use({ willRetry });
        await sender.send({ ...message, channel: 'broken' });
        const [job] = queue.jobs;
        await queue.run();

        willRetry.mockReturnValue(false);
        queue.jobs.push(job);
        await queue.run();

        expect(table.rows).toEqual([
          expect.objectContaining({ status: 'failed', attempts: 2 })
        ]);
      });

      test('keeps the state of a sent message, and changes nothing without a record', async () => {
        await sender.send(message);
        const { outboundId } = queue.jobs[0].data;
        await queue.run();

        await sent.gaveUp(outboundId);
        await expect(sent.gaveUp(undefined)).resolves.toBeUndefined();

        expect(table.rows[0].status).toBe('sent');
      });

      test('logs an update that fails', async () => {
        table.failures.updateMany = prismaError('P1001', 'Database down');

        await expect(sent.gaveUp('id-1')).resolves.toBeUndefined();

        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'id-1' }),
          'A sent message could not be stored'
        );
      });
    });

    describe('prune', () => {
      const now = new Date('2026-12-01T00:00:00.000Z');
      const add = async (channel: string, daysOld: number) => {
        const row = await table.create({
          data: { channel, toAddress: 'a', status: 'sent', attempts: 1 }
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
          stored: {
            driver: 'memory',
            storeSent: true,
            sentHistoryRetention: '7d'
          },
          plain: { driver: 'memory', sentHistoryRetention: 0 }
        };
        await add('stored', 8);
        const kept = [await add('stored', 6), await add('plain', 400)];

        await expect(sent.prune(now)).resolves.toBe(1);

        expect(table.rows.map(({ id }) => id)).toEqual(kept);
      });

      test('keeps the newest messages of a channel up to its number', async () => {
        configOverrides.MESSAGING_SENT_HISTORY_RETENTION = 0;
        configOverrides.MESSAGING_SENT_HISTORY_MAX_MESSAGES = 3;
        configOverrides.MESSAGING_CHANNELS = {
          stored: {
            driver: 'memory',
            storeSent: true,
            sentHistoryMaxMessages: 2
          },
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

        configOverrides.MESSAGING_SENT_HISTORY_RETENTION = 0;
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
