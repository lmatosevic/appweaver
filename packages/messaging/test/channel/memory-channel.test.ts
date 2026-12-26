import { MessageChannelConfig } from '@appweaver/common';
import { testMessageChannelContract } from '@appweaver/testing';
import {
  MemoryMailbox,
  memoryMailbox,
  MemoryMessageChannel
} from '../../channel/memory-channel';

const config = (
  overrides: Partial<MessageChannelConfig> = {}
): MessageChannelConfig => ({
  name: 'memory',
  driver: 'memory',
  timeout: 1000,
  options: {},
  ...overrides
});

testMessageChannelContract(
  'MemoryMessageChannel',
  () => {
    memoryMailbox('contract').reset();
    return new MemoryMessageChannel(config({ name: 'contract' }));
  },
  {
    deliver: (driver, message) =>
      memoryMailbox(driver.config.name).deliver(message),
    outbound: { to: 'recipient@example.com', text: 'Hi' }
  }
);

describe('memory-channel', () => {
  let mailbox: MemoryMailbox;
  let channel: MemoryMessageChannel;

  beforeEach(() => {
    mailbox = memoryMailbox();
    mailbox.reset();
    channel = new MemoryMessageChannel(config());
  });

  describe('memoryMailbox', () => {
    test('returns the one mailbox of a channel', () => {
      expect(memoryMailbox()).toBe(mailbox);
      expect(memoryMailbox('memory')).toBe(mailbox);
      expect(memoryMailbox('other')).not.toBe(mailbox);
      expect(memoryMailbox('other').channel).toBe('other');
    });
  });

  describe('MemoryMailbox', () => {
    test('delivers a text message of a default sender', () => {
      const message = mailbox.deliver();

      expect(message).toMatchObject({
        channel: 'memory',
        kind: 'email',
        providerMessageId: 'memory-1',
        from: { address: 'sender@example.com' },
        to: [{ address: 'inbox@example.com' }]
      });
      expect(message.receivedAt).toBeInstanceOf(Date);
      expect(message.attachments).toBeUndefined();
      expect(mailbox.messages()).toHaveLength(1);
    });

    test('delivers a message with its addresses and its files', () => {
      const message = mailbox.deliver({
        kind: 'sms',
        from: { address: '+385911234567', name: 'Ana' },
        to: ['+385921111111', { address: '+385922222222' }],
        text: 'Hi',
        attachments: [
          { contentType: 'image/png', filename: 'a.png', content: 'png' },
          { id: 'doc', contentType: 'application/pdf', size: 10 }
        ]
      });

      expect(message).toMatchObject({
        kind: 'sms',
        from: { address: '+385911234567', name: 'Ana' },
        to: [{ address: '+385921111111' }, { address: '+385922222222' }],
        attachments: [
          { id: '1', contentType: 'image/png', filename: 'a.png', size: 3 },
          { id: 'doc', contentType: 'application/pdf', size: 10 }
        ]
      });
    });

    test('fails the next call of its driver once', async () => {
      mailbox.failure = new Error('down');

      await expect(channel.list({})).rejects.toThrow('down');
      await expect(channel.list({})).resolves.toEqual({ items: [] });
    });
  });

  describe('MemoryMessageChannel', () => {
    test('reports itself as healthy', async () => {
      await expect(channel.checkHealth()).resolves.toEqual({ success: true });
    });

    test('lists the messages matching a query in pages', async () => {
      const day = (value: number) => new Date(Date.UTC(2026, 0, value));
      mailbox.deliver({
        from: 'orders@shop.example',
        subject: 'Order shipped',
        text: 'Tracking 123',
        receivedAt: day(1)
      });
      mailbox.deliver({
        from: 'news@shop.example',
        to: 'me@example.com',
        subject: 'Weekly news',
        receivedAt: day(2)
      });
      mailbox.deliver({
        from: 'orders@shop.example',
        subject: 'Order delivered',
        receivedAt: day(3)
      });
      const subjects = async (query: Parameters<typeof channel.list>[0]) =>
        (await channel.list(query)).items.map(({ subject }) => subject);

      expect(await subjects({})).toEqual([
        'Order delivered',
        'Weekly news',
        'Order shipped'
      ]);
      expect(await subjects({ from: 'ORDERS@' })).toEqual([
        'Order delivered',
        'Order shipped'
      ]);
      expect(await subjects({ to: 'me@' })).toEqual(['Weekly news']);
      expect(await subjects({ subject: 'news' })).toEqual(['Weekly news']);
      expect(await subjects({ text: 'tracking' })).toEqual(['Order shipped']);
      expect(await subjects({ since: day(2) })).toEqual([
        'Order delivered',
        'Weekly news'
      ]);
      expect(await subjects({ before: day(2) })).toEqual(['Order shipped']);

      const first = await channel.list({ limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.cursor).toBe('2');
      const second = await channel.list({ limit: 2, cursor: first.cursor });
      expect(second.items.map(({ subject }) => subject)).toEqual([
        'Order shipped'
      ]);
      expect(second.cursor).toBeUndefined();

      await channel.acknowledge(['memory-3'], { seen: true });
      expect(await subjects({ unseen: true })).toEqual([
        'Weekly news',
        'Order shipped'
      ]);
    });

    test('reads a message and the content of its files', async () => {
      const { providerMessageId } = mailbox.deliver({
        attachments: [
          { contentType: 'text/plain', content: Buffer.from('hello') }
        ]
      });

      await expect(channel.get(providerMessageId)).resolves.toMatchObject({
        providerMessageId
      });
      await expect(channel.get('missing')).resolves.toBeNull();
      await expect(channel.attachment(providerMessageId, '1')).resolves.toEqual(
        {
          id: '1',
          contentType: 'text/plain',
          size: 5,
          content: Buffer.from('hello')
        }
      );
      await expect(
        channel.attachment(providerMessageId, '2')
      ).resolves.toBeNull();
      await expect(channel.attachment('missing', '1')).resolves.toBeNull();
    });

    test('pulls the unseen messages of its first read', async () => {
      mailbox.deliver({ subject: 'seen' });
      mailbox.deliver({ subject: 'unseen' });
      await channel.acknowledge(['memory-1'], { seen: true });

      const pull = await channel.pull(undefined, {
        limit: 10,
        start: 'unseen'
      });

      expect(pull.messages.map(({ subject }) => subject)).toEqual(['unseen']);
      expect(pull).toMatchObject({ cursor: '2', more: false });
    });

    test('marks, moves and deletes a message', async () => {
      mailbox.deliver();
      mailbox.deliver();

      await channel.acknowledge(['memory-1'], { seen: true, moveTo: 'Done' });
      expect(mailbox.messages()[0]).toMatchObject({
        seen: true,
        mailbox: 'Done'
      });
      await channel.acknowledge(['memory-1'], { seen: false });
      expect(mailbox.messages()[0].seen).toBe(false);

      await channel.acknowledge(['memory-1'], { delete: true });
      await channel.acknowledge(['missing'], { delete: true });
      expect(
        mailbox.messages().map(({ message }) => message.providerMessageId)
      ).toEqual(['memory-2']);
    });

    describe('handleWebhook', () => {
      const request = (body: string, headers: Record<string, string> = {}) => ({
        method: 'POST',
        url: 'http://localhost/messaging/webhooks/memory',
        headers,
        query: {},
        body: Buffer.from(body)
      });

      test('delivers the messages of a request to its mailbox', async () => {
        const one = await channel.handleWebhook(
          request(
            JSON.stringify({
              subject: 'One',
              receivedAt: '2026-01-02T03:04:05.000Z'
            })
          )
        );
        const many = await channel.handleWebhook(
          request(
            JSON.stringify({ messages: [{ text: 'Two' }, { text: 'Three' }] })
          )
        );

        expect(one.messages).toEqual([
          expect.objectContaining({
            subject: 'One',
            receivedAt: new Date('2026-01-02T03:04:05.000Z')
          })
        ]);
        expect(one.response).toBeUndefined();
        expect(many.messages.map(({ text }) => text)).toEqual(['Two', 'Three']);
        expect(mailbox.messages()).toHaveLength(3);
      });

      test('refuses a body that is no JSON object', async () => {
        for (const body of ['<xml/>', 'null', '3']) {
          await expect(
            channel.handleWebhook(request(body))
          ).rejects.toMatchObject({
            code: 'MESSAGING_WEBHOOK_INVALID',
            details: { channel: 'memory' }
          });
        }
      });

      test('checks the secret of a channel that has one', async () => {
        channel = new MemoryMessageChannel(
          config({ webhookSecret: 'hook-secret' })
        );

        for (const headers of [
          {},
          { 'x-messaging-secret': 'short' },
          { 'x-messaging-secret': 'hook-secreT' }
        ] as Record<string, string>[]) {
          await expect(
            channel.handleWebhook(request('{}', headers))
          ).rejects.toMatchObject({
            code: 'MESSAGING_WEBHOOK_INVALID',
            details: { reason: 'the secret does not match' }
          });
        }
        await expect(
          channel.handleWebhook(
            request('{}', { 'x-messaging-secret': 'hook-secret' })
          )
        ).resolves.toMatchObject({ messages: [expect.any(Object)] });
      });
    });

    describe('send', () => {
      test('keeps the sent messages in its mailbox', async () => {
        channel = new MemoryMessageChannel(
          config({ address: 'support@example.com' })
        );

        await expect(
          channel.send({ to: 'ana@example.com', subject: 'Hello', text: 'Hi' })
        ).resolves.toEqual({
          providerMessageId: 'memory-sent-1',
          status: 'sent'
        });
        await channel.send({
          to: '+385911234567',
          from: '+15005550006',
          text: 'Second'
        });

        expect(mailbox.sent()).toEqual([
          {
            to: 'ana@example.com',
            from: 'support@example.com',
            subject: 'Hello',
            text: 'Hi',
            providerMessageId: 'memory-sent-1',
            sentAt: expect.any(Date)
          },
          {
            to: '+385911234567',
            from: '+15005550006',
            text: 'Second',
            providerMessageId: 'memory-sent-2',
            sentAt: expect.any(Date)
          }
        ]);

        mailbox.reset();

        expect(mailbox.sent()).toEqual([]);
      });

      test('fails with the failure of its mailbox, once', async () => {
        mailbox.failure = new Error('Provider down');

        await expect(channel.send({ to: 'a', text: 'Hi' })).rejects.toThrow(
          'Provider down'
        );
        await expect(channel.send({ to: 'a', text: 'Hi' })).resolves.toEqual({
          providerMessageId: 'memory-sent-1',
          status: 'sent'
        });
      });
    });
  });
});
