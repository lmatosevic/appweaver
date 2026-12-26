import { resetContext } from '@appweaver/testing';
import { onMessage } from '../../service/message-handlers';
import task from '../../tasks/messaging-sync';
import {
  clearMessagingOverrides,
  MessagingApp,
  useMessaging
} from '../fixtures/messaging-app';

describe('messaging-sync', () => {
  let app: MessagingApp;
  let log: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation();
    app = useMessaging({
      MESSAGING_CHANNELS: {
        memory: { startFrom: 'beginning' },
        other: { driver: 'memory', startFrom: 'beginning' }
      }
    });
    onMessage({ name: 'all' }, jest.fn());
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
    expect(task.arguments!.channel.description).toMatch(/\.$/);
  });

  test('reads the new messages of every channel', async () => {
    app.mailbox.deliver();
    app.mailbox.deliver();

    await expect(
      task.run({ args: { channel: undefined }, options: {}, argv: [] })
    ).resolves.toBe(0);

    expect(log).toHaveBeenCalledWith('2 messages stored');
    expect(app.tables.InboundMessage.rows).toHaveLength(2);
  });

  test('reads the new messages of one channel', async () => {
    app.mailbox.deliver();

    await expect(
      task.run({ args: { channel: 'other' }, options: {}, argv: [] })
    ).resolves.toBe(0);

    expect(log).toHaveBeenCalledWith('0 messages stored');
  });
});
