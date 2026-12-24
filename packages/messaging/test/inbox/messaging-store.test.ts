import { ErrorCode } from '@appweaver/common';
import { prismaError } from '@appweaver/testing';
import {
  errorText,
  MessagingStore,
  MessagingTable,
  REDELIVER_AFTER
} from '../../inbox/messaging-store';
import { MessageCursorRecord } from '../../types';
import {
  clearMessagingOverrides,
  MessagingApp,
  useMessaging
} from '../fixtures/messaging-app';

describe('messaging-store', () => {
  let app: MessagingApp;

  beforeEach(() => {
    app = useMessaging();
  });

  afterAll(() => {
    clearMessagingOverrides();
  });

  describe('MessagingTable', () => {
    let table: MessagingTable<MessageCursorRecord>;

    beforeEach(() => {
      table = new MessagingTable('MessageCursor');
    });

    test('tells whether its model has a table', () => {
      expect(table.exists()).toBe(true);
      expect(new MessagingTable('Missing').exists()).toBe(false);
    });

    test('creates, finds and lists the records', async () => {
      const inbox = await table.create({ channel: 'inbox', cursor: '1:5' });
      await table.create({ channel: 'sms', cursor: '' });

      expect(await table.findById(inbox.id)).toMatchObject({ cursor: '1:5' });
      expect(await table.find({ channel: 'sms' })).toMatchObject({
        cursor: ''
      });
      expect(await table.find({ channel: 'none' })).toBeNull();
      expect(
        (await table.list({}, { orderBy: { channel: 'desc' }, take: 1 })).map(
          ({ channel }) => channel
        )
      ).toEqual(['sms']);
      expect(await table.list({ channel: 'inbox' })).toHaveLength(1);
      expect(await table.ids({ channel: 'inbox' }, 10)).toEqual([inbox.id]);
    });

    test('updates and deletes the records matching a condition', async () => {
      const { id } = await table.create({ channel: 'inbox', cursor: '1' });

      expect(
        await table.updateWhere({ id, cursor: '1' }, { cursor: '2' })
      ).toBe(1);
      expect(
        await table.updateWhere({ id, cursor: '1' }, { cursor: '3' })
      ).toBe(0);
      expect(app.tables.MessageCursor.one()!.cursor).toBe('2');
      expect(await table.deleteWhere({ channel: 'sms' })).toBe(0);
      expect(await table.deleteWhere({ channel: 'inbox' })).toBe(1);
    });

    test('wraps an error of the database', async () => {
      await table.create({ channel: 'inbox', cursor: '' });

      await expect(
        table.create({ channel: 'inbox', cursor: '' })
      ).rejects.toMatchObject({ code: ErrorCode.DatabaseUniqueViolation });

      app.tables.MessageCursor.failures.findFirst = prismaError(
        'P1001',
        'unreachable'
      );
      await expect(table.find({})).rejects.toMatchObject({
        module: 'database'
      });
    });
  });

  describe('MessagingStore', () => {
    test('tells whether every table of the inbox exists', () => {
      expect(new MessagingStore().exists()).toBe(true);

      useMessaging({ MESSAGING_INBOX_ENABLED: false });
      expect(new MessagingStore().exists()).toBe(false);
    });
  });

  describe('errorText', () => {
    test('returns the message of an error, cut to the length of the column', () => {
      expect(errorText(new Error('down'))).toBe('down');
      expect(errorText('plain')).toBe('plain');
      expect(errorText(new Error('x'.repeat(3000)))).toHaveLength(2000);
      expect(REDELIVER_AFTER).toBe(60_000);
    });
  });
});
