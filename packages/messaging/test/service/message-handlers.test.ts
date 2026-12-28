import { InboundMessage } from '@appweaver/common';
import {
  listensOn,
  matchesFilter,
  matchingListeners,
  MessageListener,
  messageListeners,
  onMessage,
  removeMessageListener
} from '../../service/message-handlers';

const message = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
  channel: 'inbox',
  kind: 'email',
  providerMessageId: '1:1',
  from: { address: 'ship-confirm@amazon.com', name: 'Amazon' },
  to: [{ address: 'me@example.com' }, { address: 'orders@example.com' }],
  receivedAt: new Date(),
  subject: 'Your Amazon order has shipped',
  text: 'Your package is on its way.\nTracking: 1Z999',
  ...overrides
});

describe('message-handlers', () => {
  afterEach(() => {
    removeMessageListener();
  });

  describe('onMessage', () => {
    test('registers a listener by its name and returns its removal', () => {
      const handler = jest.fn();

      const remove = onMessage({ name: 'orders', channel: 'inbox' }, handler);

      expect(messageListeners().get('orders')).toEqual({
        name: 'orders',
        channel: 'inbox',
        handler
      });
      remove();
      expect(messageListeners().size).toBe(0);
    });

    test('refuses a second listener with the name of another', () => {
      onMessage({ name: 'orders' }, jest.fn());

      expect(() => onMessage({ name: 'orders' }, jest.fn())).toThrow(
        expect.objectContaining({
          code: 'CONFIGURATION_INVALID',
          message:
            "The message listener 'orders' is already registered, name each listener differently"
        })
      );
    });

    test('refuses a listener without a name, or with one longer than its column', () => {
      for (const name of ['', undefined as never, 'n'.repeat(256)]) {
        expect(() => onMessage({ name }, jest.fn())).toThrow(
          expect.objectContaining({ code: 'CONFIGURATION_INVALID' })
        );
      }
      onMessage({ name: 'n'.repeat(255) }, jest.fn());
      expect(messageListeners().size).toBe(1);
    });
  });

  describe('removeMessageListener', () => {
    test('removes one listener, or all of them', () => {
      onMessage({ name: 'a' }, jest.fn());
      onMessage({ name: 'b' }, jest.fn());
      onMessage({ name: 'c' }, jest.fn());

      removeMessageListener('b');
      expect([...messageListeners().keys()]).toEqual(['a', 'c']);

      removeMessageListener();
      expect(messageListeners().size).toBe(0);
    });
  });

  describe('matchingListeners', () => {
    test('returns the listeners of the channel whose rules match', () => {
      onMessage({ name: 'all' }, jest.fn());
      onMessage({ name: 'inbox', channel: 'inbox' }, jest.fn());
      onMessage({ name: 'sms', channel: ['sms', 'whatsapp'] }, jest.fn());
      onMessage(
        { name: 'amazon', filter: { from: '*@amazon.com' } },
        jest.fn()
      );
      onMessage({ name: 'ebay', filter: { from: '*@ebay.com' } }, jest.fn());

      expect(matchingListeners(message()).map(({ name }) => name)).toEqual([
        'all',
        'inbox',
        'amazon'
      ]);
    });
  });

  describe('listensOn', () => {
    test('tells whether a listener listens on a channel', () => {
      const listener = (channel?: string | string[]) =>
        ({ name: 'l', channel, handler: jest.fn() }) as MessageListener;

      expect(listensOn(listener(), 'inbox')).toBe(true);
      expect(listensOn(listener('inbox'), 'inbox')).toBe(true);
      expect(listensOn(listener('sms'), 'inbox')).toBe(false);
      expect(listensOn(listener(['sms', 'inbox']), 'inbox')).toBe(true);
    });
  });

  describe('matchesFilter', () => {
    test('matches every message without a rule', () => {
      expect(matchesFilter(message())).toBe(true);
      expect(matchesFilter(message(), {})).toBe(true);
    });

    test('matches the kind of a message', () => {
      expect(matchesFilter(message(), { kind: 'email' })).toBe(true);
      expect(matchesFilter(message(), { kind: ['sms', 'email'] })).toBe(true);
      expect(matchesFilter(message(), { kind: 'sms' })).toBe(false);
    });

    test('matches the sender by its address, its domain, a pattern or an expression', () => {
      const from = (rule: unknown) =>
        matchesFilter(message(), { from: rule as string });

      expect(from('Ship-Confirm@Amazon.com')).toBe(true);
      expect(from('confirm@amazon.com')).toBe(false);
      expect(from('amazon.com')).toBe(true);
      expect(from('mazon.com')).toBe(false);
      expect(from('*@amazon.com')).toBe(true);
      expect(from('ship-*@amazon.*')).toBe(true);
      expect(from('*@amazon.co')).toBe(false);
      expect(from(/@amazon\.(com|de)$/)).toBe(true);
      expect(from(['*@ebay.com', 'amazon.com'])).toBe(true);
      expect(from(['*@ebay.com'])).toBe(false);
      expect(
        matchesFilter(
          message({ from: { address: 'no-reply@mail.amazon.com' } }),
          { from: 'amazon.com' }
        )
      ).toBe(true);
    });

    test('matches a phone number as a whole', () => {
      const sms = message({ kind: 'sms', from: { address: '+385911234567' } });

      expect(matchesFilter(sms, { from: '+385911234567' })).toBe(true);
      expect(matchesFilter(sms, { from: '+38591' })).toBe(false);
      expect(matchesFilter(sms, { from: '+38591*' })).toBe(true);
    });

    test('matches any recipient', () => {
      expect(matchesFilter(message(), { to: 'orders@example.com' })).toBe(true);
      expect(matchesFilter(message(), { to: 'example.com' })).toBe(true);
      expect(matchesFilter(message(), { to: 'other@example.com' })).toBe(false);
    });

    test('matches a part of the subject and of the text', () => {
      expect(matchesFilter(message(), { subject: 'has SHIPPED' })).toBe(true);
      expect(matchesFilter(message(), { subject: 'order*shipped' })).toBe(true);
      expect(matchesFilter(message(), { subject: 'delivered' })).toBe(false);
      expect(matchesFilter(message(), { text: 'tracking:' })).toBe(true);
      expect(matchesFilter(message(), { text: 'package*tracking' })).toBe(true);
      expect(matchesFilter(message(), { text: /Tracking: (\w+)/g })).toBe(true);
      // A global expression matches again from the start
      const expression = /Tracking/g;
      expect(matchesFilter(message(), { text: expression })).toBe(true);
      expect(matchesFilter(message(), { text: expression })).toBe(true);
      expect(
        matchesFilter(message({ subject: undefined, text: undefined }), {
          subject: 'order'
        })
      ).toBe(false);
      expect(
        matchesFilter(message({ text: undefined }), { text: 'order' })
      ).toBe(false);
    });

    test('matches the parts of a pattern in order, without sharing characters', () => {
      const subject = (value: string, rule: string) =>
        matchesFilter(message({ subject: value }), { subject: rule });

      expect(subject('Shipped order', 'order*shipped')).toBe(false);
      expect(subject('An order was\nSHIPPED today', 'order*shipped')).toBe(
        true
      );
      expect(subject('anything', '*')).toBe(true);
      expect(
        matchesFilter(message({ from: { address: 'ab@a.com' } }), {
          from: 'ab@a*a.com'
        })
      ).toBe(false);
    });

    test('matches a pattern on a long text in linear time', () => {
      const text = 'order '.repeat(500_000);
      const start = performance.now();

      expect(matchesFilter(message({ text }), { text: 'order*shipped' })).toBe(
        false
      );
      expect(performance.now() - start).toBeLessThan(2_000);
    });

    test('escapes the special characters of a pattern', () => {
      expect(
        matchesFilter(message({ subject: 'Total (USD): $5.00+' }), {
          subject: '(USD): $*.00+'
        })
      ).toBe(true);
      expect(
        matchesFilter(message({ subject: 'Total USD 5x00' }), {
          subject: 'USD*5.00'
        })
      ).toBe(false);
    });

    test('matches the files and the automatic emails', () => {
      const withFile = message({
        attachments: [{ id: '1', contentType: 'application/pdf' }]
      });
      const automatic = message({ email: { autoSubmitted: true } });

      expect(matchesFilter(withFile, { hasAttachments: true })).toBe(true);
      expect(matchesFilter(withFile, { hasAttachments: false })).toBe(false);
      expect(matchesFilter(message(), { hasAttachments: false })).toBe(true);
      expect(matchesFilter(message(), { hasAttachments: true })).toBe(false);
      expect(matchesFilter(automatic, { skipAutoSubmitted: true })).toBe(false);
      expect(matchesFilter(automatic, { skipAutoSubmitted: false })).toBe(true);
      expect(matchesFilter(message(), { skipAutoSubmitted: true })).toBe(true);
    });

    test('runs the rule of the application last', () => {
      const match = jest.fn(() => false);

      expect(matchesFilter(message(), { kind: 'sms', match })).toBe(false);
      expect(match).not.toHaveBeenCalled();
      expect(matchesFilter(message(), { kind: 'email', match })).toBe(false);
      expect(match).toHaveBeenCalledTimes(1);
      expect(matchesFilter(message(), { match: () => true })).toBe(true);
    });
  });
});
