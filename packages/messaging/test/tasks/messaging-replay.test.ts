import { createLogger } from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import { onMessage } from '../../service/message-handlers';
import task from '../../tasks/messaging-replay';
import {
  clearMessagingOverrides,
  MessagingApp,
  useMessaging
} from '../fixtures/messaging-app';

const logger = createLogger('messaging');

describe('messaging-replay', () => {
  let app: MessagingApp;
  let log: jest.SpyInstance;
  let handler: jest.Mock;

  beforeEach(async () => {
    jest.spyOn(logger, 'error').mockImplementation();
    log = jest.spyOn(console, 'log').mockImplementation();
    app = useMessaging({
      MESSAGING_CHANNELS: { memory: { startFrom: 'beginning' } },
      MESSAGING_INBOX_MAX_ATTEMPTS: 1
    });
    handler = jest
      .fn()
      .mockRejectedValueOnce(new Error('bug'))
      .mockRejectedValueOnce(new Error('bug'));
    onMessage({ name: 'all' }, handler);
    app.mailbox.deliver();
    app.mailbox.deliver();
    await app.inbox.sync('memory');
    await app.inbox.idle();
  });

  afterEach(async () => {
    await app.inbox.idle();
    jest.restoreAllMocks();
    clearMessagingOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  test('describes itself and its argument', () => {
    expect(task.description).toMatch(/\.$/);
    expect(task.arguments!.id.description).toMatch(/\.$/);
  });

  test('hands every failed message out again', async () => {
    await expect(
      task.run({ args: { id: undefined }, options: {}, argv: [] })
    ).resolves.toBe(0);
    await app.inbox.idle();

    expect(log).toHaveBeenCalledWith('2 deliveries handed out');
    expect(handler).toHaveBeenCalledTimes(4);
    expect(app.tables.InboundMessage.rows.map((row) => row.status)).toEqual([
      'processed',
      'processed'
    ]);
  });

  test('hands one failed message out again', async () => {
    const [, second] = app.tables.InboundMessage.rows;

    await expect(
      task.run({ args: { id: second.id }, options: {}, argv: [] })
    ).resolves.toBe(0);
    await app.inbox.idle();

    expect(log).toHaveBeenCalledWith('1 deliveries handed out');
    expect(app.tables.InboundMessage.rows.map((row) => row.status)).toEqual([
      'failed',
      'processed'
    ]);
  });
});
