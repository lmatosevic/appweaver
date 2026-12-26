import {
  configOverrides,
  createLogger,
  ErrorCode,
  HealthCheckResult,
  MessageChannel,
  MessageChannelCapability,
  MessageSendResult,
  MessagingError,
  OutboundMessage,
  Queue,
  SpanKind,
  TemplateEngine
} from '@appweaver/common';
import { define } from '@appweaver/core';
import {
  recordTelemetry,
  resetContext,
  TelemetryRecorder
} from '@appweaver/testing';
import {
  channelRegistry,
  registerMessageChannel
} from '../../channel/channel-registry';
import { MemoryMailbox, memoryMailbox } from '../../channel/memory-channel';
import {
  MESSAGING_SEND_QUEUE,
  MessageSender
} from '../../service/message-sender';
import { clearMessagingOverrides, TestQueue } from '../fixtures/messaging-app';

const logger = createLogger('messaging');

/** A channel that only receives. */
class ReceiveOnlyChannel extends MessageChannel {
  readonly capabilities: readonly MessageChannelCapability[] = ['webhook'];

  async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }
}

/** A channel whose provider fails as the test tells. */
class FailingChannel extends MessageChannel {
  static error: unknown = new Error('socket hang up');
  readonly capabilities: readonly MessageChannelCapability[] = ['send'];

  async checkHealth(): Promise<HealthCheckResult> {
    return { success: true };
  }

  async send(_message: OutboundMessage): Promise<MessageSendResult> {
    throw FailingChannel.error;
  }
}

describe('message-sender', () => {
  let queue: TestQueue;
  let mailbox: MemoryMailbox;
  let sender: MessageSender;
  let templates: Record<string, string>;

  /** Creates the sender, with a queue and a template engine unless told otherwise. */
  function createSender(
    options: { queue?: boolean; templates?: boolean } = {}
  ): MessageSender {
    resetContext();
    queue = new TestQueue();
    if (options.queue !== false) {
      define(queue, Queue);
    }
    if (options.templates !== false) {
      define(
        {
          hasTemplate: async (name: string) => name in templates,
          render: async (name: string, data: Record<string, unknown>) =>
            templates[name].replace('{{name}}', String(data.name))
        },
        TemplateEngine as never
      );
    }
    return new MessageSender(channelRegistry());
  }

  beforeEach(() => {
    clearMessagingOverrides();
    configOverrides.MESSAGING_CHANNELS = {
      inbound: { driver: 'receive-only' },
      broken: { driver: 'failing' },
      support: { driver: 'memory', address: 'support@example.com' }
    };
    registerMessageChannel('receive-only', ReceiveOnlyChannel);
    registerMessageChannel('failing', FailingChannel);
    FailingChannel.error = new Error('socket hang up');
    templates = {};
    mailbox = memoryMailbox();
    mailbox.reset();
    memoryMailbox('support').reset();
    jest.spyOn(logger, 'error').mockImplementation();
    jest.spyOn(logger, 'warn').mockImplementation();
    sender = createSender();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    registerMessageChannel('receive-only', undefined);
    registerMessageChannel('failing', undefined);
    clearMessagingOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('MessageSender', () => {
    describe('send', () => {
      test('queues a message, sent by the worker of the queue', async () => {
        await sender.send({
          channel: 'memory',
          to: '+385911234567',
          text: 'Hi'
        });

        expect(mailbox.sent()).toEqual([]);
        expect(queue.jobs).toEqual([
          {
            queue: MESSAGING_SEND_QUEUE,
            id: undefined,
            data: {
              channel: 'memory',
              message: { to: '+385911234567', text: 'Hi' }
            }
          }
        ]);

        await expect(queue.run()).resolves.toEqual([]);

        expect(mailbox.sent()).toEqual([
          {
            to: '+385911234567',
            text: 'Hi',
            providerMessageId: 'memory-sent-1',
            sentAt: expect.any(Date)
          }
        ]);
      });

      test('runs the jobs of its queue with the concurrency of the config', () => {
        configOverrides.MESSAGING_QUEUE_CONCURRENCY = 7;

        createSender();

        expect(queue.concurrency.get(MESSAGING_SEND_QUEUE)).toBe(7);
      });

      test('sends from the address of the channel, unless the message names a sender', async () => {
        await sender.send({
          channel: 'support',
          to: 'a@example.com',
          text: 'A'
        });
        await sender.send({
          channel: 'support',
          to: 'b@example.com',
          from: 'sales@example.com',
          text: 'B'
        });
        await queue.run();

        expect(
          memoryMailbox('support')
            .sent()
            .map(({ from }) => from)
        ).toEqual(['support@example.com', 'sales@example.com']);
      });

      test('sends at once without a queue provider', async () => {
        sender = createSender({ queue: false });

        await sender.send({
          channel: 'memory',
          to: '+385911234567',
          text: 'Hi'
        });

        expect(mailbox.sent()).toHaveLength(1);
        expect(queue.jobs).toEqual([]);
      });

      test('refuses an unknown channel and one that only receives, before queueing', async () => {
        await expect(
          sender.send({ channel: 'missing', to: 'a', text: 'Hi' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingChannelUnknown,
          details: { channel: 'missing' }
        });
        await expect(
          sender.send({ channel: 'inbound', to: 'a', text: 'Hi' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingCapabilityUnsupported,
          message:
            "The messaging channel 'inbound' of the driver 'receive-only' does not support 'send'",
          details: { channel: 'inbound', capability: 'send' }
        });
        expect(queue.jobs).toEqual([]);
      });

      test('refuses what the driver of the channel cannot carry, before queueing', async () => {
        const driver = await channelRegistry().driver('memory');
        jest.spyOn(driver, 'validate').mockImplementationOnce(() => {
          throw new MessagingError(
            ErrorCode.MessagingMessageInvalid,
            'an email needs a subject',
            { channel: 'memory', reason: 'subject' }
          );
        });

        await expect(
          sender.send({ channel: 'memory', to: 'a', text: 'Hi' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingMessageInvalid,
          details: { reason: 'subject' }
        });
        expect(queue.jobs).toEqual([]);
      });

      test('refuses a message without a recipient or a content', async () => {
        for (const to of ['', '  ', undefined as never]) {
          await expect(
            sender.send({ channel: 'memory', to, text: 'Hi' })
          ).rejects.toMatchObject({
            code: ErrorCode.MessagingMessageInvalid,
            details: { channel: 'memory', reason: 'recipient' }
          });
        }
        for (const to of ['a@example.com\r\nBcc: b@example.com', 'a\nb']) {
          await expect(
            sender.send({ channel: 'memory', to, text: 'Hi' })
          ).rejects.toMatchObject({
            code: ErrorCode.MessagingMessageInvalid,
            details: { channel: 'memory', reason: 'recipient' }
          });
        }
        await expect(
          sender.send({ channel: 'memory', to: 'a', from: 'b\nc', text: 'Hi' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingMessageInvalid,
          details: { channel: 'memory', reason: 'sender' }
        });
        for (const content of [
          {},
          { text: '' },
          { media: [] },
          { providerOptions: {} }
        ]) {
          await expect(
            sender.send({ channel: 'memory', to: 'a', ...content })
          ).rejects.toMatchObject({
            code: ErrorCode.MessagingMessageInvalid,
            details: { channel: 'memory', reason: 'content' }
          });
        }
        expect(queue.jobs).toEqual([]);
      });

      test('takes a message of files or of provider options alone', async () => {
        await sender.send({
          channel: 'memory',
          to: 'a',
          media: [
            { url: 'https://files.example.com/a.png' },
            { content: Buffer.from('hi'), filename: 'a.txt' },
            { content: 'aGk=', filename: 'b.txt' }
          ]
        });
        await sender.send({
          channel: 'memory',
          to: 'a',
          providerOptions: { contentSid: 'HX1' }
        });
        await sender.send({ channel: 'memory', to: 'a', html: '<p>Hi</p>' });

        // A buffer is carried by the job as base64
        expect(queue.jobs[0].data.message.media).toEqual([
          { url: 'https://files.example.com/a.png' },
          { content: 'aGk=', filename: 'a.txt' },
          { content: 'aGk=', filename: 'b.txt' }
        ]);
        expect(JSON.parse(JSON.stringify(queue.jobs))).toEqual(
          queue.jobs.map((job) => ({ queue: job.queue, data: job.data }))
        );
        expect(queue.jobs).toHaveLength(3);
      });

      test('logs a failed job, as a warning while the queue tries it again', async () => {
        const willRetry = jest.fn(() => true);
        const get = queue.get.bind(queue);
        jest
          .spyOn(queue, 'get')
          .mockImplementation((name) => ({ ...get(name), willRetry }));
        sender = new MessageSender(channelRegistry());

        await sender.send({ channel: 'broken', to: 'a', text: 'Hi' });
        await queue.run();
        willRetry.mockReturnValue(false);
        await sender.send({ channel: 'broken', to: 'a', text: 'Hi' });
        await queue.run();

        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'broken' }),
          'Sending a message failed, tried again'
        );
        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'broken' }),
          'Sending a message failed'
        );
      });
    });

    describe('sendBulk', () => {
      test('queues the messages of several channels at once, leaving out the ones that cannot be sent', async () => {
        await sender.sendBulk([
          { channel: 'memory', to: 'a', text: 'One' },
          { channel: 'missing', to: 'b', text: 'Two' },
          { channel: 'support', to: 'c', text: 'Three' },
          { channel: 'memory', to: 'd', template: 'messages/none' }
        ]);

        expect(queue.jobs.map(({ data }) => data.channel)).toEqual([
          'memory',
          'support'
        ]);
        expect(logger.error).toHaveBeenCalledTimes(2);
        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'missing' }),
          'A message could not be queued'
        );

        await queue.run();

        expect(mailbox.sent().map(({ text }) => text)).toEqual(['One']);
        expect(memoryMailbox('support').sent()).toHaveLength(1);
      });

      test('queues nothing when no message can be sent', async () => {
        await sender.sendBulk([]);
        await sender.sendBulk([{ channel: 'missing', to: 'b', text: 'Two' }]);

        expect(queue.sent).toEqual([]);
      });

      test('sends every message without a queue provider, logging the failed ones', async () => {
        sender = createSender({ queue: false });

        await sender.sendBulk([
          { channel: 'memory', to: 'a', text: 'One' },
          { channel: 'broken', to: 'b', text: 'Two' },
          { channel: 'memory', to: 'c', text: 'Three' }
        ]);

        expect(mailbox.sent().map(({ text }) => text)).toEqual([
          'One',
          'Three'
        ]);
        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ channel: 'broken' }),
          'Sending a message failed'
        );
      });
    });

    describe('sendAndWait', () => {
      test('waits for the answer of the provider', async () => {
        const result = sender.sendAndWait({
          channel: 'memory',
          to: '+385911234567',
          text: 'Code: 123456'
        });
        await new Promise(setImmediate);
        expect(queue.jobs[0].id).toMatch(/^waited-/);

        await queue.run();

        await expect(result).resolves.toEqual({
          providerMessageId: 'memory-sent-1',
          status: 'sent'
        });
      });

      test('rejects with the error of the driver', async () => {
        FailingChannel.error = new MessagingError(
          ErrorCode.MessagingSendFailed,
          'The provider rejected the message',
          { channel: 'broken', driver: 'failing', providerCode: 21211 }
        );
        const result = sender.sendAndWait({
          channel: 'broken',
          to: 'a',
          text: 'Hi'
        });
        result.catch(() => undefined);
        await new Promise(setImmediate);

        await queue.run();

        await expect(result).rejects.toBeInstanceOf(MessagingError);
        await expect(result).rejects.toMatchObject({
          code: ErrorCode.MessagingSendFailed,
          message: 'The provider rejected the message',
          details: { channel: 'broken', driver: 'failing', providerCode: 21211 }
        });
      });

      test('wraps any other error of a driver', async () => {
        const result = sender.sendAndWait({
          channel: 'broken',
          to: 'a',
          text: 'Hi'
        });
        result.catch(() => undefined);
        await new Promise(setImmediate);

        const [error] = await queue.run();

        expect(error).toMatchObject({
          code: ErrorCode.MessagingSendFailed,
          message:
            "Sending a message on the messaging channel 'broken' failed: socket hang up",
          details: { channel: 'broken', driver: 'failing' },
          cause: FailingChannel.error
        });
        await expect(result).rejects.toMatchObject({
          code: ErrorCode.MessagingSendFailed,
          details: { channel: 'broken', driver: 'failing' }
        });
      });

      test('rejects with a sending error for a failure that is none of the module', async () => {
        const result = sender.sendAndWait({
          channel: 'memory',
          to: 'a',
          text: 'Hi'
        });
        result.catch(() => undefined);
        await new Promise(setImmediate);
        const [job] = queue.jobs.splice(0);

        // The worker of another instance died with an error of its own
        for (const handler of queue.failed.get(MESSAGING_SEND_QUEUE)!) {
          await handler(
            { id: job.id, data: job.data } as never,
            new Error('Worker lost')
          );
        }

        await expect(result).rejects.toMatchObject({
          code: ErrorCode.MessagingSendFailed,
          message: 'Worker lost',
          details: { channel: '', driver: '' }
        });
      });

      test('sends at once without a queue provider', async () => {
        sender = createSender({ queue: false });

        await expect(
          sender.sendAndWait({ channel: 'memory', to: 'a', text: 'Hi' })
        ).resolves.toEqual({
          providerMessageId: 'memory-sent-1',
          status: 'sent'
        });
        await expect(
          sender.sendAndWait({ channel: 'broken', to: 'a', text: 'Hi' })
        ).rejects.toMatchObject({ code: ErrorCode.MessagingSendFailed });
      });
    });

    describe('sendBulkAndWait', () => {
      test('returns the outcome of every message, in their order', async () => {
        sender = createSender({ queue: false });

        const outcomes = await sender.sendBulkAndWait([
          { channel: 'memory', to: 'a', text: 'One' },
          { channel: 'broken', to: 'b', text: 'Two' },
          { channel: 'missing', to: 'c', text: 'Three' }
        ]);

        expect(outcomes).toEqual([
          {
            success: true,
            result: { providerMessageId: 'memory-sent-1', status: 'sent' }
          },
          {
            success: false,
            error: expect.objectContaining({
              code: ErrorCode.MessagingSendFailed
            })
          },
          {
            success: false,
            error: expect.objectContaining({
              code: ErrorCode.MessagingChannelUnknown
            })
          }
        ]);
      });
    });

    describe('render', () => {
      test('renders the text of a message from its template', async () => {
        templates['messages/shipped.txt'] =
          '\n  Hi {{name}},\nyour order shipped.\n';

        await expect(
          sender.render({
            channel: 'memory',
            to: '+385911234567',
            template: 'messages/shipped',
            data: { name: 'Ana' },
            providerOptions: { statusCallback: 'https://app.example.com' }
          })
        ).resolves.toEqual({
          channel: 'memory',
          to: '+385911234567',
          text: 'Hi Ana,\nyour order shipped.',
          providerOptions: { statusCallback: 'https://app.example.com' }
        });
      });

      test('renders the HTML body and the subject of an email, when it has their templates', async () => {
        templates['emails/shipped.html'] = '<p>Hi {{name}}</p>';
        templates['emails/shipped.subject'] = '  Order\n shipped ';

        await expect(
          sender.render({
            channel: 'memory',
            to: 'ana@example.com',
            template: 'emails/shipped',
            data: { name: 'Ana' }
          })
        ).resolves.toEqual({
          channel: 'memory',
          to: 'ana@example.com',
          html: '<p>Hi Ana</p>',
          subject: 'Order shipped'
        });
        await expect(
          sender.render({
            channel: 'memory',
            to: 'ana@example.com',
            template: 'emails/shipped',
            subject: 'Given'
          })
        ).resolves.toMatchObject({ subject: 'Given' });
      });

      test('renders in the locale of the message', async () => {
        const engine = {
          hasTemplate: jest.fn(async () => true),
          render: jest.fn(async () => 'Bok')
        };
        resetContext();
        define(engine, TemplateEngine as never);
        sender = new MessageSender(channelRegistry());

        await sender.render({
          channel: 'memory',
          to: 'a',
          template: 'messages/hello',
          locale: 'hr'
        });

        expect(engine.hasTemplate).toHaveBeenCalledWith(
          'messages/hello.txt',
          'hr'
        );
        expect(engine.render).toHaveBeenCalledWith(
          'messages/hello.txt',
          {},
          { locale: 'hr' }
        );
      });

      test('fails without a template of the message, or without a template engine', async () => {
        await expect(
          sender.render({
            channel: 'memory',
            to: 'a',
            template: 'messages/none'
          })
        ).rejects.toMatchObject({
          code: ErrorCode.TemplateNotFound,
          message:
            "Message template 'messages/none' has no '.txt' or '.html' template",
          details: { template: 'messages/none.txt' }
        });

        sender = createSender({ templates: false });

        await expect(
          sender.render({
            channel: 'memory',
            to: 'a',
            template: 'messages/none'
          })
        ).rejects.toMatchObject({
          code: ErrorCode.ConfigurationInvalid,
          message: "Message template 'messages/none' requires a template engine"
        });
      });

      test('sends a rendered message', async () => {
        templates['messages/code.txt'] = 'Code for {{name}}';

        await sender.send({
          channel: 'memory',
          to: 'a',
          template: 'messages/code',
          data: { name: 'Ana' }
        });
        await queue.run();

        expect(mailbox.sent()).toEqual([
          expect.objectContaining({ to: 'a', text: 'Code for Ana' })
        ]);
      });
    });

    describe('close', () => {
      test('stops waiting for the results, with and without a queue', async () => {
        await expect(sender.close()).resolves.toBeUndefined();
        await expect(
          createSender({ queue: false }).close()
        ).resolves.toBeUndefined();
      });
    });

    describe('telemetry', () => {
      let telemetry: TelemetryRecorder;

      beforeEach(() => {
        telemetry = recordTelemetry();
        sender = createSender({ queue: false });
      });

      afterEach(async () => {
        await telemetry.stop();
      });

      test('traces a sent message and counts it, without its recipient or content', async () => {
        await sender.send({
          channel: 'memory',
          to: '+385911234567',
          text: 'Hi'
        });
        await sender
          .send({ channel: 'broken', to: '+385911234567', text: 'Hi' })
          .catch(() => undefined);

        const spans = telemetry.spans();
        expect(spans.map(({ name }) => name)).toEqual([
          'messaging send',
          'messaging send'
        ]);
        expect(spans[0].kind).toBe(SpanKind.CLIENT);
        expect(spans[0].attributes).toEqual({
          'messaging.system': 'memory',
          'messaging.destination.name': 'memory',
          'appweaver.messaging.operation': 'send'
        });
        const sent = await telemetry.metric('appweaver.messaging.sent');
        expect(
          sent?.dataPoints.map(({ value, attributes }) => ({
            value,
            attributes
          }))
        ).toEqual([
          {
            value: 1,
            attributes: {
              'messaging.destination.name': 'memory',
              'appweaver.messaging.outcome': 'sent'
            }
          },
          {
            value: 1,
            attributes: {
              'messaging.destination.name': 'broken',
              'appweaver.messaging.outcome': 'failed'
            }
          }
        ]);
        expect(
          JSON.stringify(spans.map((span) => span.attributes))
        ).not.toContain('385911234567');
      });
    });
  });
});
