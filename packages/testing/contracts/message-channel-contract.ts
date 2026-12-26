import type {
  MessageChannel,
  MessageChannelCapability,
  OutboundMessage
} from '@appweaver/common';
import { ContractFactory, runner, wait } from './contract-util';

/** A message the test makes arrive at the provider of a channel. */
export type MessageChannelContractMessage = {
  from: string;
  text: string;
  subject: string;
};

/** The options of {@link testMessageChannelContract}. */
export type MessageChannelContractOptions<
  T extends MessageChannel = MessageChannel
> = {
  /**
   * Makes a message arrive at the provider the driver reads, on a provider the test controls, i.e. a mocked one.
   * What the driver reads (`fetch`), pulls (`poll`) and is told of (`watch`) is then tested.
   */
  deliver?: (
    driver: T,
    message: MessageChannelContractMessage
  ) => unknown | Promise<unknown>;
  /**
   * A message the provider of the test takes, i.e. a mocked one: a driver with the `send` capability is then tested
   * to send it.
   */
  outbound?: OutboundMessage;
};

const CAPABILITIES: MessageChannelCapability[] = [
  'fetch',
  'poll',
  'watch',
  'webhook',
  'acknowledge',
  'send'
];

const UNSUPPORTED = { code: 'MESSAGING_CAPABILITY_UNSUPPORTED' };

/**
 * Tests a `MessageChannel` driver against the behavior every driver shares, with the `describe` and `test` globals of
 * Jest, Vitest or Bun. Without the `deliver` hook it calls no provider: the capabilities are tested, and a call of a
 * capability the driver does not declare is tested to throw `MESSAGING_CAPABILITY_UNSUPPORTED`. With it, the messages
 * the hook delivers are read, pulled from a cursor and watched, and with the `outbound` message a driver that sends
 * is tested to send it. The webhook of a driver, signed by its provider, is left to the test of the driver.
 *
 * @param {string} name - The name of the driver, i.e. `ImapChannel`.
 * @param {ContractFactory<MessageChannel>} create - Creates the driver of a channel.
 * @param {MessageChannelContractOptions} [options] - The hook delivering a message to the provider of the test.
 */
export function testMessageChannelContract<T extends MessageChannel>(
  name: string,
  create: ContractFactory<T>,
  options: MessageChannelContractOptions<T> = {}
): void {
  const { describe, test, expect, beforeEach, afterEach } = runner();
  const { deliver, outbound } = options;

  describe(`${name} implements the MessageChannel contract`, () => {
    let driver: T;

    const message = (text: string): MessageChannelContractMessage => ({
      from: 'sender@example.com',
      subject: `Contract ${text}`,
      text
    });

    beforeEach(async () => {
      driver = await create();
    });

    afterEach(async () => {
      await driver.close();
    });

    test('declares the capabilities of the contract', () => {
      expect(driver.capabilities.length > 0).toBe(true);
      for (const capability of driver.capabilities) {
        expect(CAPABILITIES.includes(capability)).toBe(true);
      }
      for (const capability of CAPABILITIES) {
        expect(driver.supports(capability)).toBe(
          driver.capabilities.includes(capability)
        );
      }
    });

    test('keeps the config of its channel', () => {
      expect(typeof driver.config.name).toBe('string');
      expect(typeof driver.config.driver).toBe('string');
    });

    test('refuses the calls of the capabilities it does not declare', async () => {
      const calls: Record<MessageChannelCapability, () => Promise<unknown>> = {
        fetch: () => driver.list({}),
        poll: () => driver.pull(undefined, { limit: 10, start: 'now' }),
        watch: () => driver.watch(() => undefined),
        webhook: () =>
          driver.handleWebhook({
            method: 'POST',
            url: 'http://localhost/messaging/webhooks/contract',
            headers: {},
            query: {},
            body: Buffer.alloc(0)
          }),
        acknowledge: () => driver.acknowledge(['1'], { seen: true }),
        send: () => driver.send({ to: 'recipient@example.com', text: 'Hi' })
      };
      for (const capability of CAPABILITIES) {
        if (!driver.supports(capability)) {
          await expect(calls[capability]()).rejects.toMatchObject(UNSUPPORTED);
        }
      }
      if (!driver.supports('fetch')) {
        await expect(driver.get('1')).rejects.toMatchObject(UNSUPPORTED);
        await expect(driver.attachment('1', '1')).rejects.toMatchObject(
          UNSUPPORTED
        );
      }
    });

    test('reports its health', async () => {
      const result = await driver.checkHealth();

      expect(typeof result.success).toBe('boolean');
    });

    if (outbound) {
      test('sends a message and answers what its provider told', async () => {
        if (!driver.supports('send')) {
          return;
        }
        const result = await driver.send(outbound);

        expect(typeof result).toBe('object');
        for (const value of [result.providerMessageId, result.status]) {
          expect(['string', 'undefined'].includes(typeof value)).toBe(true);
        }
        // A job of the queue carries the result
        expect(JSON.parse(JSON.stringify(result))).toEqual(result);
      });
    }

    if (!deliver) {
      return;
    }

    test('pulls the messages arriving after its first cursor', async () => {
      if (!driver.supports('poll')) {
        return;
      }
      await deliver(driver, message('before'));
      const start = await driver.pull(undefined, { limit: 10, start: 'now' });
      expect(start.messages).toEqual([]);
      expect(typeof start.cursor).toBe('string');

      await deliver(driver, message('first'));
      await deliver(driver, message('second'));
      const page = await driver.pull(start.cursor, { limit: 1, start: 'now' });
      expect(page.messages.length).toBe(1);
      expect(page.more).toBe(true);
      const rest = await driver.pull(page.cursor, { limit: 10, start: 'now' });
      const pulled = [...page.messages, ...rest.messages];

      expect(pulled.map(({ text }) => (text ?? '').trim())).toEqual([
        'first',
        'second'
      ]);
      for (const received of pulled) {
        expect(received.channel).toBe(driver.config.name);
        expect(typeof received.kind).toBe('string');
        expect(typeof received.providerMessageId).toBe('string');
        expect(received.from.address).toBe('sender@example.com');
        expect(received.receivedAt instanceof Date).toBe(true);
      }
      expect(
        new Set(pulled.map(({ providerMessageId }) => providerMessageId)).size
      ).toBe(2);

      const again = await driver.pull(rest.cursor, { limit: 10, start: 'now' });
      expect(again.messages).toEqual([]);
      expect(again.cursor).toBe(rest.cursor);
    });

    test('pulls every message from the beginning', async () => {
      if (!driver.supports('poll')) {
        return;
      }
      await deliver(driver, message('kept'));

      const { messages } = await driver.pull(undefined, {
        limit: 10,
        start: 'beginning'
      });

      expect(messages.map(({ text }) => (text ?? '').trim())).toEqual(['kept']);
    });

    test('reads the messages of its provider, the newest first', async () => {
      if (!driver.supports('fetch')) {
        return;
      }
      await deliver(driver, message('older'));
      await deliver(driver, message('newer'));

      const { items } = await driver.list({ limit: 10 });

      expect(items.map(({ text }) => (text ?? '').trim())).toEqual([
        'newer',
        'older'
      ]);
      const read = await driver.get(items[0].providerMessageId);
      expect(read).toMatchObject({
        providerMessageId: items[0].providerMessageId,
        channel: driver.config.name
      });
    });

    test('tells of a message arriving while it is watched', async () => {
      if (!driver.supports('watch')) {
        return;
      }
      let changes = 0;
      const stop = await driver.watch(() => void changes++);

      await deliver(driver, message('watched'));
      await wait(20);
      expect(changes > 0).toBe(true);

      await stop();
      const told = changes;
      await deliver(driver, message('unwatched'));
      await wait(20);
      expect(changes).toBe(told);
    });
  });
}
