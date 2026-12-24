import {
  createLogger,
  ErrorCode,
  MessageChannelConfig
} from '@appweaver/common';
import { setMessageChannelTokenProvider } from '@appweaver/messaging';
import { testMessageChannelContract } from '@appweaver/testing';
import PostalMime from 'postal-mime';
import { ImapChannel } from '../imap-channel';
import {
  FakeEmail,
  FakeImapServer,
  resetImapServer
} from './fixtures/fake-imap';

jest.mock('imapflow', () => jest.requireActual('./fixtures/fake-imap'));

const logger = createLogger('messaging');

const config = (
  overrides: Partial<MessageChannelConfig> = {}
): MessageChannelConfig => ({
  name: 'inbox',
  driver: 'imap',
  timeout: 1000,
  options: {},
  host: 'imap.example.com',
  username: 'me@example.com',
  password: 'secret',
  ...overrides
});

describe('imap-channel', () => {
  let server: FakeImapServer;
  let channel: ImapChannel;

  const day = (value: number, hour: number = 12) =>
    new Date(Date.UTC(2026, 0, value, hour));

  const subjects = (messages: { subject?: string }[]) =>
    messages.map(({ subject }) => subject);

  /** Answers the next search like ImapFlow does for one the server refuses. */
  const refuseSearch = () =>
    jest
      .spyOn(
        jest.requireActual('./fixtures/fake-imap').ImapFlow.prototype,
        'search'
      )
      .mockResolvedValueOnce(false);

  beforeEach(() => {
    server = resetImapServer();
    channel = new ImapChannel(config());
    jest.spyOn(logger, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    setMessageChannelTokenProvider('inbox', undefined);
  });

  describe('constructor', () => {
    test('fails without the host or the user of the account', () => {
      for (const overrides of [{ host: undefined }, { username: undefined }]) {
        expect(() => new ImapChannel(config(overrides))).toThrow(
          expect.objectContaining({
            code: ErrorCode.ConfigurationInvalid,
            message: expect.stringContaining(
              "The IMAP messaging channel 'inbox' needs the `host` and the `username`"
            )
          })
        );
      }
    });
  });

  describe('connection', () => {
    const options = async (overrides: Partial<MessageChannelConfig> = {}) => {
      server = resetImapServer();
      await new ImapChannel(config(overrides)).checkHealth();
      return server.clients[0].options;
    };

    test('connects over TLS with the password of the account', async () => {
      expect(await options()).toEqual({
        host: 'imap.example.com',
        port: 993,
        secure: true,
        auth: { user: 'me@example.com', pass: 'secret' },
        tls: { rejectUnauthorized: true },
        logger: false,
        connectionTimeout: 1000,
        greetingTimeout: 1000,
        socketTimeout: 1000
      });
    });

    test('waits longer for a watched connection, silent while it is in IDLE', async () => {
      const stop = await channel.watch(jest.fn());

      expect(server.clients[0].options.socketTimeout).toBe(300_000);
      await stop();
      server = resetImapServer();
      await (
        await new ImapChannel(config({ timeout: 600_000 })).watch(jest.fn())
      )();
      expect(server.clients[0].options.socketTimeout).toBe(600_000);
    });

    test('listens to the errors of a connection, which would end the process otherwise', async () => {
      jest.spyOn(logger, 'debug').mockImplementation();
      await channel.list({});

      expect(() =>
        server.clients[0].emit('error', new Error('socket hang up'))
      ).not.toThrow();
      expect(logger.debug).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'inbox' }),
        'An IMAP connection failed'
      );
    });

    test('connects with the port, the security and the timeout of the channel', async () => {
      expect(
        await options({
          secure: false,
          timeout: 600_000,
          options: { tlsRejectUnauthorized: false }
        })
      ).toMatchObject({
        port: 143,
        secure: false,
        tls: { rejectUnauthorized: false },
        socketTimeout: 600_000,
        connectionTimeout: 600_000
      });
      expect(await options({ port: 1993 })).toMatchObject({ port: 1993 });
    });

    test('signs in with an access token, the one of its provider first', async () => {
      expect((await options({ token: 'configured' })).auth).toEqual({
        user: 'me@example.com',
        accessToken: 'configured'
      });

      setMessageChannelTokenProvider('inbox', async () => 'refreshed');
      expect((await options({ token: 'configured' })).auth).toEqual({
        user: 'me@example.com',
        accessToken: 'refreshed'
      });
    });

    test('closes the connection of a call, also when its logout fails', async () => {
      server.failures.logout = new Error('socket closed');

      await channel.list({});

      const [client] = server.clients;
      expect(client.called('getMailboxLock')).toEqual([
        ['INBOX', { readOnly: true }]
      ]);
      expect(client.called('release')).toHaveLength(1);
      expect(client.called('close')).toHaveLength(1);
      expect(server.open()).toEqual([]);
    });

    test('reads the mailbox of the channel', async () => {
      await new ImapChannel(config({ mailbox: 'Orders' })).list({});

      expect(server.clients[0].called('getMailboxLock')[0][0]).toBe('Orders');
    });
  });

  describe('checkHealth', () => {
    test('is up when the account can open its mailbox', async () => {
      await expect(channel.checkHealth()).resolves.toEqual({ success: true });
    });

    test('is down with the reason when it cannot', async () => {
      server.connectErrors.push(new Error('ECONNREFUSED'));

      await expect(channel.checkHealth()).resolves.toEqual({
        success: false,
        message:
          "The mail server of the messaging channel 'inbox' is unavailable: ECONNREFUSED"
      });
    });
  });

  describe('errors', () => {
    test('fails as unavailable when the account is refused', async () => {
      server.connectErrors.push(
        Object.assign(new Error('Invalid credentials for me@example.com'), {
          authenticationFailed: true,
          responseStatus: 'NO'
        })
      );

      await expect(channel.list({})).rejects.toMatchObject({
        code: ErrorCode.MessagingChannelUnavailable,
        message:
          "The mail server of the messaging channel 'inbox' is unavailable: the account was refused",
        details: { channel: 'inbox', driver: 'imap', providerCode: 'NO' }
      });
    });

    test('fails as unavailable with the code of a lost connection', async () => {
      server.failures.search = Object.assign(new Error('Connection lost'), {
        code: 'NoConnection'
      });

      await expect(channel.list({})).rejects.toMatchObject({
        code: ErrorCode.MessagingChannelUnavailable,
        details: { providerCode: 'NoConnection' }
      });
      expect(server.open()).toEqual([]);
    });

    test('fails with the answer of a refused command', async () => {
      server.failures.getMailboxLock = Object.assign(
        new Error('Mailbox does not exist'),
        { responseStatus: 'NO' }
      );

      await expect(channel.list({})).rejects.toMatchObject({
        code: ErrorCode.MessagingRequestFailed,
        message:
          "The mail server refused a request of the messaging channel 'inbox': Mailbox does not exist",
        details: { channel: 'inbox', driver: 'imap', providerCode: 'NO' }
      });
    });
  });

  describe('list', () => {
    beforeEach(() => {
      server.append({
        from: 'ship-confirm@amazon.com',
        subject: 'Order shipped',
        text: 'Tracking 1Z999',
        date: day(1),
        seen: true
      });
      server.append({
        from: 'news@example.com',
        to: 'list@example.com',
        subject: 'Weekly news',
        date: day(2)
      });
      server.append({
        from: 'ship-confirm@amazon.com',
        subject: 'Order delivered',
        date: day(3)
      });
    });

    test('reads the emails of the mailbox, the newest first', async () => {
      const { items, cursor } = await channel.list({});

      expect(subjects(items)).toEqual([
        'Order delivered',
        'Weekly news',
        'Order shipped'
      ]);
      expect(cursor).toBeUndefined();
      expect(items[2]).toMatchObject({
        channel: 'inbox',
        kind: 'email',
        providerMessageId: '7:1',
        from: { address: 'ship-confirm@amazon.com' },
        to: [{ address: 'me@example.com' }],
        receivedAt: day(1),
        email: { mailbox: 'INBOX', flags: ['\\Seen'], autoSubmitted: false }
      });
      const [client] = server.clients;
      expect(client.called('search')).toEqual([[{ all: true }, { uid: true }]]);
      expect(client.called('fetchAll')[0]).toEqual([
        '3,2,1',
        {
          uid: true,
          flags: true,
          internalDate: true,
          source: { start: 0, maxLength: 25 * 1024 * 1024 }
        },
        { uid: true }
      ]);
    });

    test('searches the server by the query', async () => {
      const search = async (query: Parameters<typeof channel.list>[0]) => {
        const { items } = await channel.list(query);
        return {
          criteria: server.clients.at(-1)!.called('search')[0][0],
          subjects: subjects(items)
        };
      };

      expect(await search({ unseen: true })).toEqual({
        criteria: { seen: false },
        subjects: ['Order delivered', 'Weekly news']
      });
      expect(await search({ from: 'amazon.com' })).toEqual({
        criteria: { from: 'amazon.com' },
        subjects: ['Order delivered', 'Order shipped']
      });
      expect(await search({ to: 'list@example.com' })).toEqual({
        criteria: { to: 'list@example.com' },
        subjects: ['Weekly news']
      });
      expect(await search({ subject: 'news', text: 'hi' })).toEqual({
        criteria: { subject: 'news', body: 'hi' },
        subjects: ['Weekly news']
      });
    });

    test('checks the range of a query to its time, the server searching by the day', async () => {
      const { items } = await channel.list({
        since: day(2, 13),
        before: day(3, 13)
      });

      expect(server.clients[0].called('search')[0][0]).toEqual({
        since: day(1, 13),
        before: day(4, 13)
      });
      expect(subjects(items)).toEqual(['Order delivered']);
      expect(
        subjects((await channel.list({ before: day(3, 11) })).items)
      ).toEqual(['Weekly news', 'Order shipped']);
    });

    test('reads the emails in pages', async () => {
      const first = await channel.list({ limit: 2 });
      const second = await channel.list({ limit: 2, cursor: first.cursor });

      expect(subjects(first.items)).toEqual(['Order delivered', 'Weekly news']);
      expect(first.cursor).toBe('2');
      expect(subjects(second.items)).toEqual(['Order shipped']);
      expect(second.cursor).toBeUndefined();
    });

    test('reads nothing of an empty mailbox', async () => {
      server = resetImapServer();
      await expect(channel.list({})).resolves.toEqual({ items: [] });
      expect(server.clients[0].called('fetchAll')).toEqual([]);
    });

    test('fails for a search the server refuses', async () => {
      refuseSearch();

      await expect(channel.list({})).rejects.toMatchObject({
        code: ErrorCode.MessagingRequestFailed,
        message:
          "The mail server refused a search of the messaging channel 'inbox'"
      });
    });

    test('leaves out an email that cannot be parsed', async () => {
      jest
        .spyOn(PostalMime, 'parse')
        .mockRejectedValueOnce(new Error('EMAXPARTCOUNT'));

      const { items } = await channel.list({});

      expect(items).toHaveLength(2);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'inbox', uid: expect.any(Number) }),
        'An email could not be parsed, it is left out'
      );
    });
  });

  describe('get', () => {
    test('reads an email by its ID', async () => {
      server.append({ subject: 'First' });
      server.append({
        subject: 'Out of office',
        headers: ['Auto-Submitted: auto-replied']
      });

      await expect(channel.get('7:2')).resolves.toMatchObject({
        providerMessageId: '7:2',
        subject: 'Out of office',
        email: { autoSubmitted: true, flags: [] }
      });
    });

    test('returns no email the mailbox does not have', async () => {
      server.append();

      await expect(channel.get('7:9')).resolves.toBeNull();
      // An ID of the mailbox before it was created again
      await expect(channel.get('6:1')).resolves.toBeNull();
      await expect(channel.get('7:x')).resolves.toBeNull();
      await expect(channel.get('nonsense')).resolves.toBeNull();
    });

    test('takes the time of an email without one of the server from its date, else now', async () => {
      const fetchAll = jest.spyOn(
        jest.requireActual('./fixtures/fake-imap').ImapFlow.prototype,
        'fetchAll'
      );
      server.append({ date: day(5) });
      const [stored] = server.messages;

      fetchAll.mockResolvedValueOnce([{ uid: 1, source: stored.source }]);
      expect((await channel.get('7:1'))!.receivedAt).toEqual(day(5));

      fetchAll.mockResolvedValueOnce([
        { uid: 1, source: Buffer.from('From: a@example.com\r\n\r\nText') }
      ]);
      const before = Date.now();
      expect(
        (await channel.get('7:1'))!.receivedAt.getTime()
      ).toBeGreaterThanOrEqual(before);

      // An email whose source the server did not return
      fetchAll.mockResolvedValueOnce([{ uid: 1 }]);
      await expect(channel.get('7:1')).resolves.toBeNull();
    });
  });

  describe('attachment', () => {
    const withFile = [
      'From: shop@example.com',
      'To: me@example.com',
      'Subject: Invoice',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      'Attached',
      '--b',
      'Content-Type: text/csv; name="orders.csv"',
      'Content-Disposition: attachment; filename="orders.csv"',
      '',
      'id,total',
      '--b--',
      ''
    ].join('\r\n');

    test('reads the content of a file of an email', async () => {
      server.append({ source: withFile });

      const message = await channel.get('7:1');
      const file = await channel.attachment('7:1', '1');

      expect(message!.attachments).toEqual([
        {
          id: '1',
          contentType: 'text/csv',
          size: expect.any(Number),
          filename: 'orders.csv'
        }
      ]);
      expect(file).toMatchObject({
        id: '1',
        contentType: 'text/csv',
        filename: 'orders.csv'
      });
      expect(file!.content.toString()).toContain('id,total');
    });

    test('returns no file of an email that cannot be parsed', async () => {
      server.append({ source: withFile });
      jest.spyOn(PostalMime, 'parse').mockRejectedValueOnce(new Error('bad'));

      await expect(channel.attachment('7:1', '1')).resolves.toBeNull();
    });

    test('returns no file the mailbox does not have', async () => {
      server.append({ source: withFile });

      await expect(channel.attachment('7:1', '2')).resolves.toBeNull();
      await expect(channel.attachment('7:5', '1')).resolves.toBeNull();
      await expect(channel.attachment('6:1', '1')).resolves.toBeNull();
    });
  });

  describe('pull', () => {
    const pull = (
      cursor?: string,
      start: 'now' | 'unseen' | 'beginning' = 'now'
    ) => channel.pull(cursor, { limit: 2, start });

    test('fails rather than moving its cursor past the emails of a refused search', async () => {
      server.append();
      refuseSearch();

      await expect(pull('7:0')).rejects.toMatchObject({
        code: ErrorCode.MessagingRequestFailed
      });
    });

    test('fails for a server not telling the next UID of its mailbox', async () => {
      server.uidNext = undefined;

      await expect(pull()).rejects.toMatchObject({
        code: ErrorCode.MessagingRequestFailed,
        message: expect.stringContaining('does not tell the next UID')
      });
    });

    test('moves its cursor past an email that cannot be parsed', async () => {
      server.append({ subject: 'broken' });
      server.append({ subject: 'fine' });
      jest.spyOn(PostalMime, 'parse').mockRejectedValueOnce(new Error('bad'));

      const { messages, cursor } = await pull('7:0');

      expect(subjects(messages)).toEqual(['fine']);
      expect(cursor).toBe('7:2');
    });

    test('starts after the newest email', async () => {
      await expect(pull()).resolves.toEqual({ messages: [], cursor: '7:0' });

      server.append();
      server.append();
      await expect(pull()).resolves.toEqual({ messages: [], cursor: '7:2' });
    });

    test('starts with the unseen emails, or with every email', async () => {
      server.append({ subject: 'seen', seen: true });
      server.append({ subject: 'unseen' });
      server.append({ subject: 'seen too', seen: true });

      const unseen = await pull(undefined, 'unseen');
      const all = await pull(undefined, 'beginning');

      expect(subjects(unseen.messages)).toEqual(['unseen']);
      expect(unseen).toMatchObject({ cursor: '7:3', more: false });
      expect(subjects(all.messages)).toEqual(['seen', 'unseen']);
      expect(all).toMatchObject({ cursor: '7:2', more: true });
    });

    test('reads the emails after its cursor in pages', async () => {
      for (const subject of ['one', 'two', 'three', 'four']) {
        server.append({ subject });
      }

      const first = await pull('7:1');
      const second = await pull(first.cursor);
      const third = await pull(second.cursor);

      expect(subjects(first.messages)).toEqual(['two', 'three']);
      expect(first).toMatchObject({ cursor: '7:3', more: true });
      expect(subjects(second.messages)).toEqual(['four']);
      expect(second).toMatchObject({ cursor: '7:4', more: false });
      expect(third).toEqual({ messages: [], cursor: '7:4', more: false });
      expect(server.clients[0].called('search')).toEqual([
        [{ uid: '2:*' }, { uid: true }]
      ]);
      // Nothing is searched when the mailbox has no newer email
      expect(server.clients[2].called('search')).toEqual([]);
    });

    test('leaves out the last email a range ending with * always holds', async () => {
      server.append({ subject: 'one' });
      server.append({ subject: 'two' });
      server.messages.pop();
      // The next UID is ahead of the last email, which was deleted
      const result = await pull('7:1');

      expect(result).toEqual({ messages: [], cursor: '7:2', more: false });
    });

    test('reads a mailbox that was created again from its newest email on', async () => {
      server.append();
      server.uidValidity = 8n;

      await expect(pull('7:5', 'beginning')).resolves.toEqual({
        messages: [],
        cursor: '8:1'
      });
      expect(logger.warn).toHaveBeenCalledWith(
        { channel: 'inbox', mailbox: 'INBOX' },
        'The mailbox was created again, it is read from its newest email on'
      );
    });
  });

  describe('watch', () => {
    test('tells of the emails arriving in the selected mailbox', async () => {
      const onChange = jest.fn();

      const stop = await channel.watch(onChange);

      const [client] = server.clients;
      expect(client.called('mailboxOpen')).toEqual([
        ['INBOX', { readOnly: true }]
      ]);
      server.append();
      expect(onChange).toHaveBeenCalledTimes(1);
      // An email removed from the mailbox
      client.emit('exists', { path: 'INBOX', count: 0, prevCount: 1 });
      expect(onChange).toHaveBeenCalledTimes(1);

      await stop();
      expect(client.called('logout')).toHaveLength(1);
      expect(server.open()).toEqual([]);
    });

    test('fails when the mailbox cannot be watched', async () => {
      server.connectErrors.push(new Error('ECONNREFUSED'));
      await expect(channel.watch(jest.fn())).rejects.toMatchObject({
        code: ErrorCode.MessagingChannelUnavailable
      });

      server.failures.mailboxOpen = Object.assign(new Error('No mailbox'), {
        responseStatus: 'NO'
      });
      await expect(channel.watch(jest.fn())).rejects.toMatchObject({
        code: ErrorCode.MessagingRequestFailed
      });
      expect(server.open()).toEqual([]);
    });

    test('connects again after a lost connection and tells of what arrived meanwhile', async () => {
      jest.useFakeTimers();
      const onChange = jest.fn();
      const stop = await channel.watch(onChange);
      const [first] = server.clients;

      first.emit('error', new Error('socket hang up'));
      first.drop();
      server.connectErrors.push(new Error('still down'), new Error('down'));
      await jest.advanceTimersByTimeAsync(1000);
      expect(server.clients).toHaveLength(2);
      // The wait doubles while the server is down
      await jest.advanceTimersByTimeAsync(2000);
      expect(server.clients).toHaveLength(3);
      expect(onChange).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(4000);

      expect(server.clients).toHaveLength(4);
      expect(server.open()).toEqual([server.clients[3]]);
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'inbox' }),
        'The connection of a watched mailbox failed'
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ channel: 'inbox' }),
        'Connecting to a watched mailbox failed, tried again'
      );

      server.append();
      expect(onChange).toHaveBeenCalledTimes(2);

      // The wait starts short again after a connection that worked
      server.clients[3].drop();
      await jest.advanceTimersByTimeAsync(1000);
      expect(server.clients).toHaveLength(5);
      await stop();
    });

    test('closes a connection whose mailbox cannot be opened, and tries once more', async () => {
      jest.useFakeTimers();
      const onChange = jest.fn();
      const stop = await channel.watch(onChange);
      server.clients[0].drop();
      server.failures.mailboxOpen = new Error('No mailbox');

      await jest.advanceTimersByTimeAsync(1000);
      const [, refused] = server.clients;
      expect(refused.called('close')).toHaveLength(1);
      // The server closing the refused connection later opens no connection of its own
      refused.emit('close');
      await jest.advanceTimersByTimeAsync(2000);

      expect(server.clients).toHaveLength(3);
      expect(server.open()).toEqual([server.clients[2]]);
      expect(onChange).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(120_000);
      expect(server.clients).toHaveLength(3);
      await stop();
    });

    test('closes a connection whose mailbox opened while it was stopped', async () => {
      jest.useFakeTimers();
      const stop = await channel.watch(jest.fn());
      server.clients[0].drop();
      let opened: () => void = () => undefined;
      jest
        .spyOn(
          jest.requireActual('./fixtures/fake-imap').ImapFlow.prototype,
          'mailboxOpen'
        )
        .mockImplementationOnce(
          () => new Promise<void>((resolve) => (opened = resolve))
        );
      await jest.advanceTimersByTimeAsync(1000);

      await stop();
      opened();
      await jest.advanceTimersByTimeAsync(0);

      expect(server.clients[1].called('close')).toHaveLength(1);
      expect(server.open()).toEqual([]);
    });

    test('stays closed once it is stopped', async () => {
      jest.useFakeTimers();
      const stop = await channel.watch(jest.fn());
      const [client] = server.clients;
      server.failures.logout = new Error('closed');

      await stop();
      client.emit('close');
      await jest.advanceTimersByTimeAsync(120_000);

      expect(client.called('close')).toHaveLength(1);
      expect(server.clients).toHaveLength(1);
    });

    test('closes a connection opened while it was stopped', async () => {
      jest.useFakeTimers();
      const stop = await channel.watch(jest.fn());
      server.clients[0].drop();
      const connect = jest.spyOn(
        jest.requireActual('./fixtures/fake-imap').ImapFlow.prototype,
        'connect'
      );
      let connected: () => void = () => undefined;
      connect.mockImplementationOnce(
        () => new Promise<void>((resolve) => (connected = resolve))
      );
      await jest.advanceTimersByTimeAsync(1000);

      await stop();
      connected();
      await jest.advanceTimersByTimeAsync(0);

      expect(server.clients[1].called('close')).toHaveLength(1);
      expect(server.clients[1].called('mailboxOpen')).toEqual([]);
    });
  });

  describe('acknowledge', () => {
    beforeEach(() => {
      server.append({ subject: 'one' });
      server.append({ subject: 'two' });
    });

    test('marks an email as seen or unseen', async () => {
      await channel.acknowledge(['7:1'], { seen: true });
      expect(server.messages[0].flags.has('\\Seen')).toBe(true);
      expect(server.clients[0].called('getMailboxLock')).toEqual([
        ['INBOX', { readOnly: false }]
      ]);
      expect(server.clients[0].called('messageFlagsAdd')).toEqual([
        ['1', ['\\Seen'], { uid: true }]
      ]);

      await channel.acknowledge(['7:1'], { seen: false });
      expect(server.messages[0].flags.has('\\Seen')).toBe(false);
    });

    test('moves or deletes an email', async () => {
      await channel.acknowledge(['7:1'], { moveTo: 'Archive' });
      expect(server.messages[0].mailbox).toBe('Archive');
      expect(server.clients[0].called('messageMove')).toEqual([
        ['1', 'Archive', { uid: true }]
      ]);

      await channel.acknowledge(['7:2'], { delete: true, moveTo: 'Archive' });
      expect(server.inbox()).toEqual([]);
      expect(server.clients[1].called('messageMove')).toEqual([]);
    });

    test('marks several emails in one call, without the ones of another state of the mailbox', async () => {
      await channel.acknowledge(['7:1', '6:9', '7:2'], { seen: true });

      expect(server.clients).toHaveLength(1);
      expect(server.clients[0].called('messageFlagsAdd')).toEqual([
        ['1,2', ['\\Seen'], { uid: true }]
      ]);
      expect(server.messages.map(({ flags }) => flags.has('\\Seen'))).toEqual([
        true,
        true
      ]);
    });

    test('does nothing for an ID of another state of the mailbox', async () => {
      await channel.acknowledge(['6:1'], { delete: true });

      expect(server.inbox()).toHaveLength(2);
    });

    test('fails with the answer of the server', async () => {
      server.failures.messageMove = Object.assign(new Error('No such folder'), {
        responseStatus: 'NO'
      });

      await expect(
        channel.acknowledge(['7:1'], { moveTo: 'Missing' })
      ).rejects.toMatchObject({ code: ErrorCode.MessagingRequestFailed });
    });
  });
});

testMessageChannelContract(
  'ImapChannel',
  () => {
    const server = resetImapServer();
    return Object.assign(new ImapChannel(config()), { server });
  },
  {
    deliver: (driver, message: FakeEmail) => driver.server.append(message)
  }
);
