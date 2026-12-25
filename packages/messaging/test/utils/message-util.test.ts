import {
  configOverrides,
  ErrorCode,
  InboundMessage,
  SmsError
} from '@appweaver/common';
import { InboundMessageRecord } from '../../types';
import {
  afterReceive,
  deliveryMode,
  providerCodeOf,
  toMessage,
  toRecord
} from '../../utils/message-util';
import { clearMessagingOverrides } from '../fixtures/messaging-app';

describe('message-util', () => {
  afterEach(() => {
    clearMessagingOverrides();
  });

  describe('deliveryMode', () => {
    test('returns the delivery of a listener, else the one of the config', () => {
      expect(deliveryMode({}, true)).toBe('queue');
      expect(deliveryMode({}, false)).toBe('direct');
      expect(deliveryMode({ delivery: 'direct' }, true)).toBe('direct');
      expect(deliveryMode({ delivery: 'queue' }, false)).toBe('queue');
      expect(deliveryMode({ delivery: 'auto' }, false)).toBe('direct');

      configOverrides.MESSAGING_INBOX_DELIVERY = 'direct';
      expect(deliveryMode({}, true)).toBe('direct');
      expect(deliveryMode({ delivery: 'auto' }, true)).toBe('queue');
    });
  });

  describe('afterReceive', () => {
    test('returns what a config does with a message', () => {
      expect(afterReceive('none')).toBeUndefined();
      expect(afterReceive('seen')).toEqual({ seen: true });
      expect(afterReceive('delete')).toEqual({ delete: true });
      expect(afterReceive('move:Archive/2026')).toEqual({
        moveTo: 'Archive/2026'
      });
    });
  });

  describe('toRecord', () => {
    const message: InboundMessage = {
      channel: 'inbox',
      kind: 'email',
      providerMessageId: '7:12',
      threadId: '<a@example.com>',
      from: { address: 'shop@example.com', name: 'Shop' },
      to: [{ address: 'me@example.com' }],
      receivedAt: new Date('2026-05-01T10:00:00.000Z'),
      subject: 'Order',
      text: 'Shipped today',
      html: '<p>Shipped today</p>',
      attachments: [{ id: '1', contentType: 'application/pdf' }],
      email: { headers: {}, autoSubmitted: false },
      providerData: { labels: ['a'] }
    };

    test('cuts the texts to their columns and drops the characters a database refuses', () => {
      const record = toRecord({
        ...message,
        kind: 'k'.repeat(40),
        providerMessageId: 'i'.repeat(600),
        threadId: 't'.repeat(600),
        from: {
          address: 'a'.repeat(600),
          name: `Sh\u0000op${'n'.repeat(600)}`
        },
        subject: 'Or\u0000der',
        email: { headers: { 'x-note': 'a\u0000b' }, autoSubmitted: false },
        providerData: { labels: ['a\u0000', 1, null] }
      });

      expect(record.kind).toHaveLength(32);
      expect(record.providerMessageId).toHaveLength(512);
      expect(record.threadId).toHaveLength(512);
      expect(record.fromAddress).toHaveLength(512);
      expect(record.fromName).toMatch(/^Shopn+$/);
      expect(record.subject).toBe('Order');
      expect(record.details).toEqual({
        headers: { 'x-note': 'ab' },
        autoSubmitted: false
      });
      expect(record.providerData).toEqual({ labels: ['a', 1, null] });
      expect(record.receivedAt).toBe(message.receivedAt);
    });

    test('returns the columns of a message', () => {
      expect(toRecord(message)).toEqual({
        channel: 'inbox',
        kind: 'email',
        providerMessageId: '7:12',
        threadId: '<a@example.com>',
        fromAddress: 'shop@example.com',
        fromName: 'Shop',
        recipients: [{ address: 'me@example.com' }],
        subject: 'Order',
        bodyText: 'Shipped today',
        bodyHtml: '<p>Shipped today</p>',
        attachments: [{ id: '1', contentType: 'application/pdf' }],
        details: { headers: {}, autoSubmitted: false },
        providerData: { labels: ['a'] },
        receivedAt: new Date('2026-05-01T10:00:00.000Z'),
        status: 'received'
      });
    });

    test('cuts the bodies and the subject to what is stored', () => {
      configOverrides.MESSAGING_STORED_BODY_MAX_LENGTH = 7;

      expect(
        toRecord({ ...message, subject: 's'.repeat(1200), html: undefined })
      ).toMatchObject({
        subject: 's'.repeat(1000),
        bodyText: 'Shipped',
        bodyHtml: undefined
      });
    });
  });

  describe('providerCodeOf', () => {
    test('returns the code the provider answered with, else the status, else the code of the error', () => {
      const error = (details: Record<string, unknown>) =>
        new SmsError(ErrorCode.SmsSendFailed, 'Refused', {
          provider: 'twilio',
          ...details
        });

      expect(providerCodeOf(error({ status: 400, providerCode: 21211 }))).toBe(
        21211
      );
      expect(providerCodeOf(error({ status: 400 }))).toBe(400);
      expect(providerCodeOf(error({}))).toBe('SMS_SEND_FAILED');
      expect(providerCodeOf(new Error('offline'))).toBeUndefined();
    });
  });

  describe('toMessage', () => {
    test('returns a record as a listener receives it', () => {
      const record = {
        id: 'm1',
        channel: 'inbox',
        kind: 'email',
        providerMessageId: '7:12',
        threadId: '<a@example.com>',
        fromAddress: 'shop@example.com',
        fromName: 'Shop',
        recipients: [{ address: 'me@example.com' }],
        subject: '',
        bodyText: 'Shipped',
        bodyHtml: '<p>Shipped</p>',
        attachments: [{ id: '1', contentType: 'application/pdf' }],
        details: { autoSubmitted: true },
        providerData: { a: 1 },
        receivedAt: '2026-05-01T10:00:00.000Z'
      } as unknown as InboundMessageRecord;

      expect(toMessage(record)).toEqual({
        id: 'm1',
        channel: 'inbox',
        kind: 'email',
        providerMessageId: '7:12',
        threadId: '<a@example.com>',
        from: { address: 'shop@example.com', name: 'Shop' },
        to: [{ address: 'me@example.com' }],
        receivedAt: new Date('2026-05-01T10:00:00.000Z'),
        subject: '',
        text: 'Shipped',
        html: '<p>Shipped</p>',
        attachments: [{ id: '1', contentType: 'application/pdf' }],
        email: { autoSubmitted: true },
        providerData: { a: 1 }
      });
    });

    test('leaves out the values a record does not have', () => {
      const record = {
        id: 'm2',
        channel: 'sms',
        kind: 'sms',
        providerMessageId: 'SM1',
        threadId: null,
        fromAddress: '+385911234567',
        fromName: null,
        recipients: null,
        subject: null,
        bodyText: null,
        bodyHtml: null,
        attachments: [],
        details: null,
        providerData: null,
        receivedAt: new Date('2026-05-01T10:00:00.000Z')
      } as unknown as InboundMessageRecord;

      expect(toMessage(record)).toEqual({
        id: 'm2',
        channel: 'sms',
        kind: 'sms',
        providerMessageId: 'SM1',
        from: { address: '+385911234567' },
        to: [],
        receivedAt: new Date('2026-05-01T10:00:00.000Z')
      });
    });
  });
});
