import { createHmac } from 'node:crypto';
import {
  createLogger,
  ErrorCode,
  MessageChannelConfig
} from '@appweaver/common';
import { setMessageChannelTokenProvider } from '@appweaver/messaging';
import { testMessageChannelContract } from '@appweaver/testing';
import { SlackChannel } from '../slack-channel';

const SECRET = 'signing-secret';

const config = (
  overrides: Partial<MessageChannelConfig> = {}
): MessageChannelConfig => ({
  name: 'slack',
  driver: 'slack',
  timeout: 1000,
  options: {},
  token: 'xoxb-token',
  webhookSecret: SECRET,
  address: 'C1',
  webhookUrl: 'https://app.example.com/messaging/webhooks/slack',
  ...overrides
});

type FakeMessage = Record<string, unknown> & { ts: string };

/** The Web API of a Slack workspace, behind a mocked `fetch`. */
class FakeSlack {
  conversations: Record<string, FakeMessage[]> = {};
  files: Record<string, Record<string, unknown>> = {};
  requests: {
    url: string;
    method: string;
    args: Record<string, string>;
    headers: Record<string, string>;
    body: unknown;
  }[] = [];
  /** Answers the next request with a status and a body, once */
  failure?: { status: number; body?: unknown };
  /** Rejects the next request, once */
  down = false;
  private sequence = 0;

  receive(values: Record<string, unknown> = {}, channel = 'C1'): FakeMessage {
    const message: FakeMessage = {
      type: 'message',
      user: 'U1',
      text: 'Hi',
      ts: `1700000000.${String(++this.sequence).padStart(6, '0')}`,
      ...values
    };
    (this.conversations[channel] ??= []).push(message);
    return message;
  }

  calls(method: string) {
    return this.requests.filter((request) => request.method === method);
  }

  fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    const method = url.startsWith('https://slack.com/api/')
      ? url.slice('https://slack.com/api/'.length)
      : url.startsWith('https://mock.test/api/')
        ? url.slice('https://mock.test/api/'.length)
        : '';
    const args =
      init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : {};
    this.requests.push({
      url,
      method,
      args,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body
    });
    if (this.down) {
      this.down = false;
      throw new Error('connect ECONNREFUSED');
    }
    if (this.failure) {
      const { status, body } = this.failure;
      this.failure = undefined;
      return body === undefined
        ? new Response('<html>', { status })
        : json(status, body);
    }
    if (url.startsWith('https://files.slack.test/upload/')) {
      return new Response('OK', { status: 200 });
    }
    if (url.startsWith('https://files.slack.test/download/')) {
      return new Response(Buffer.from(`content of ${url.split('/').pop()}`), {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' }
      });
    }
    const messages = this.conversations[args.channel] ?? [];
    switch (method) {
      case 'auth.test':
        return json(200, { ok: true, user_id: 'UBOT', bot_id: 'BBOT' });
      case 'conversations.history': {
        if (!this.conversations[args.channel]) {
          return json(200, { ok: false, error: 'channel_not_found' });
        }
        const inclusive = args.inclusive === 'true';
        const range = messages
          .filter(({ ts }) => {
            const time = Number(ts);
            const oldest = Number(args.oldest ?? 0);
            const latest = Number(args.latest ?? Infinity);
            return inclusive
              ? time >= oldest && time <= latest
              : time > oldest && time < latest;
          })
          // Slack answers the newest first
          .reverse();
        const from = Number(args.cursor ?? 0);
        const to = from + Number(args.limit ?? 100);
        return json(200, {
          ok: true,
          messages: range.slice(from, to),
          has_more: to < range.length,
          response_metadata: { next_cursor: to < range.length ? `${to}` : '' }
        });
      }
      case 'conversations.replies': {
        const message = messages.find(({ ts }) => ts === args.ts);
        if (!message) {
          return json(200, { ok: false, error: 'thread_not_found' });
        }
        const parent = messages.find(({ ts }) => ts === message.thread_ts);
        return json(200, {
          ok: true,
          messages: parent && parent !== message ? [parent, message] : [message]
        });
      }
      case 'files.info':
        return this.files[args.file]
          ? json(200, { ok: true, file: this.files[args.file] })
          : json(200, { ok: false, error: 'file_not_found' });
      case 'chat.postMessage':
        return json(200, {
          ok: true,
          channel: args.channel.startsWith('#') ? 'C9' : args.channel,
          ts: '1700000100.000100'
        });
      case 'conversations.open':
        return json(200, { ok: true, channel: { id: 'D1' } });
      case 'files.getUploadURLExternal': {
        const id = `F${++this.sequence}`;
        return json(200, {
          ok: true,
          upload_url: `https://files.slack.test/upload/${id}`,
          file_id: id
        });
      }
      case 'files.completeUploadExternal':
        return json(200, { ok: true, files: [] });
      default:
        return json(200, { ok: false, error: 'unknown_method' });
    }
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

/** A request of the Events API, signed as Slack signs it. */
function webhook(
  payload: unknown,
  options: { secret?: string; time?: number; raw?: string } = {}
) {
  const body = Buffer.from(options.raw ?? JSON.stringify(payload));
  const time = String(options.time ?? Math.floor(Date.now() / 1000));
  return {
    method: 'POST',
    url: 'https://app.example.com/messaging/webhooks/slack',
    headers: {
      'x-slack-request-timestamp': time,
      'x-slack-signature': `v0=${createHmac('sha256', options.secret ?? SECRET)
        .update(`v0:${time}:`)
        .update(body)
        .digest('hex')}`
    } as Record<string, string | undefined>,
    query: {},
    body
  };
}

const event = (values: Record<string, unknown> = {}) => ({
  type: 'event_callback',
  team_id: 'T1',
  api_app_id: 'A1',
  authorizations: [
    { user_id: 'UBOT', is_bot: true },
    { user_id: 'UADMIN', is_bot: false }
  ],
  event: {
    type: 'message',
    channel: 'C1',
    channel_type: 'channel',
    team: 'T1',
    user: 'U1',
    text: 'Hello',
    ts: '1700000000.000100',
    ...values
  }
});

let slack: FakeSlack;

beforeEach(() => {
  slack = new FakeSlack();
  jest.spyOn(global, 'fetch').mockImplementation(slack.fetch);
});

afterEach(() => {
  jest.restoreAllMocks();
  setMessageChannelTokenProvider('slack', undefined);
});

testMessageChannelContract('SlackChannel', () => new SlackChannel(config()), {
  deliver: (_driver, message) =>
    slack.receive({ user: message.from, text: message.text }),
  outbound: { to: 'C1', text: 'Hi' }
});

describe('slack-channel', () => {
  let channel: SlackChannel;

  beforeEach(() => {
    channel = new SlackChannel(config());
  });

  describe('checkHealth', () => {
    test('checks the token of the app', async () => {
      await expect(channel.checkHealth()).resolves.toEqual({ success: true });
      expect(slack.requests[0]).toMatchObject({
        method: 'auth.test',
        headers: { Authorization: 'Bearer xoxb-token' }
      });
    });

    test('reports a refused token', async () => {
      slack.failure = {
        status: 200,
        body: { ok: false, error: 'invalid_auth' }
      };

      await expect(channel.checkHealth()).resolves.toEqual({
        success: false,
        message: 'auth.test answered invalid_auth'
      });
    });

    test('reports a channel without a token', async () => {
      channel = new SlackChannel(config({ token: undefined }));

      await expect(channel.checkHealth()).resolves.toEqual({
        success: false,
        message: 'the channel has no bot token, its `token`'
      });
      expect(slack.requests).toEqual([]);
    });
  });

  describe('handleWebhook', () => {
    test('answers the challenge of the request checking the URL', async () => {
      await expect(
        channel.handleWebhook(
          webhook({ type: 'url_verification', challenge: 'abc' })
        )
      ).resolves.toEqual({
        messages: [],
        response: {
          status: 200,
          headers: { 'content-type': 'text/plain' },
          body: 'abc'
        }
      });
      await expect(
        channel.handleWebhook(webhook({ type: 'url_verification' }))
      ).resolves.toMatchObject({ response: { body: '' } });
    });

    test('returns the message of an event', async () => {
      const { messages, response } = await channel.handleWebhook(
        webhook(event({ user_profile: { display_name: '', real_name: 'Ana' } }))
      );

      expect(response).toBeUndefined();
      expect(messages).toEqual([
        {
          channel: 'slack',
          kind: 'slack',
          providerMessageId: 'C1:1700000000.000100',
          from: { address: 'U1', name: 'Ana' },
          to: [{ address: 'C1' }],
          receivedAt: new Date(1700000000000),
          threadId: '1700000000.000100',
          text: 'Hello',
          providerData: { team: 'T1', channelType: 'channel' }
        }
      ]);
      expect(slack.requests).toEqual([]);
    });

    test('returns a reply of a thread with its files and the mention of the app', async () => {
      const { messages } = await channel.handleWebhook(
        webhook(
          event({
            subtype: 'file_share',
            text: '<@UBOT> see this',
            ts: '1700000050.000200',
            thread_ts: '1700000000.000100',
            files: [
              { id: 'F1', name: 'a.pdf', mimetype: 'application/pdf', size: 3 },
              { id: 'F2' }
            ]
          })
        )
      );

      expect(messages).toEqual([
        expect.objectContaining({
          providerMessageId: 'C1:1700000050.000200',
          threadId: '1700000000.000100',
          receivedAt: new Date(1700000050000),
          attachments: [
            {
              id: 'F1',
              contentType: 'application/pdf',
              filename: 'a.pdf',
              size: 3
            },
            { id: 'F2', contentType: 'application/octet-stream' }
          ],
          providerData: {
            team: 'T1',
            channelType: 'channel',
            threadTs: '1700000000.000100',
            subtype: 'file_share',
            mentioned: true
          }
        })
      ]);
    });

    test('returns an app mention and the message of another bot', async () => {
      const mention = await channel.handleWebhook(
        webhook(event({ type: 'app_mention', text: undefined }))
      );
      const bot = await channel.handleWebhook(
        webhook(
          event({
            subtype: 'bot_message',
            user: undefined,
            bot_id: 'BOTHER',
            app_id: 'A2',
            username: 'alerts'
          })
        )
      );

      expect(mention.messages).toEqual([
        expect.objectContaining({
          text: '',
          providerData: expect.objectContaining({ mentioned: true })
        })
      ]);
      expect(bot.messages).toEqual([
        expect.objectContaining({
          from: { address: 'BOTHER', name: 'alerts' },
          providerData: expect.objectContaining({ botId: 'BOTHER' })
        })
      ]);
    });

    test('names a bot by its profile', async () => {
      const { messages } = await channel.handleWebhook(
        webhook(
          event({
            user: undefined,
            bot_id: 'BOTHER',
            bot_profile: { name: 'Deploys' }
          })
        )
      );

      expect(messages[0].from).toEqual({ address: 'BOTHER', name: 'Deploys' });
    });

    test('returns no message for what nobody wrote, the app itself or another conversation', async () => {
      const ignored = [
        event({ subtype: 'message_changed' }),
        event({ subtype: 'channel_join' }),
        event({ user: 'UBOT' }),
        event({ user: undefined, bot_id: 'BBOT', app_id: 'A1' }),
        event({ channel: 'C2' }),
        event({ ts: undefined }),
        event({ channel: undefined }),
        event({ user: undefined }),
        event({ type: 'reaction_added' }),
        { type: 'event_callback' },
        { type: 'app_rate_limited' },
        null
      ];
      for (const payload of ignored) {
        await expect(channel.handleWebhook(webhook(payload))).resolves.toEqual({
          messages: []
        });
      }
      await expect(
        channel.handleWebhook(webhook(null, { raw: 'payload=%7B%7D' }))
      ).resolves.toEqual({ messages: [] });
    });

    test('receives the messages of the human who installed the app', async () => {
      const { messages } = await channel.handleWebhook(
        webhook({ ...event({ user: 'UADMIN' }), authorizations: undefined })
      );

      expect(messages).toHaveLength(1);
    });

    test('receives every conversation without an address', async () => {
      channel = new SlackChannel(config({ address: undefined }));

      const { messages } = await channel.handleWebhook(
        webhook(event({ channel: 'D7', channel_type: 'im' }))
      );

      expect(messages[0]).toMatchObject({
        providerMessageId: 'D7:1700000000.000100',
        to: [{ address: 'D7' }]
      });
    });

    test('refuses a request that Slack did not sign', async () => {
      const invalid = (reason: string) =>
        expect.objectContaining({
          code: ErrorCode.MessagingWebhookInvalid,
          details: { channel: 'slack', reason }
        });
      const signed = webhook(event());

      await expect(
        channel.handleWebhook(webhook(event(), { secret: 'other' }))
      ).rejects.toEqual(invalid('signature'));
      await expect(
        channel.handleWebhook({
          ...signed,
          headers: { ...signed.headers, 'x-slack-signature': 'v0=abc' }
        })
      ).rejects.toEqual(invalid('signature'));
      await expect(
        channel.handleWebhook({ ...signed, body: Buffer.from('{}') })
      ).rejects.toEqual(invalid('signature'));
      await expect(
        channel.handleWebhook({ ...signed, headers: {} })
      ).rejects.toEqual(invalid('signature'));
      await expect(
        channel.handleWebhook({
          ...signed,
          headers: {
            'x-slack-request-timestamp':
              signed.headers['x-slack-request-timestamp']
          }
        })
      ).rejects.toEqual(invalid('signature'));
    });

    test('refuses a replayed request', async () => {
      const old = Math.floor(Date.now() / 1000) - 301;

      await expect(
        channel.handleWebhook(webhook(event(), { time: old }))
      ).rejects.toMatchObject({
        code: ErrorCode.MessagingWebhookInvalid,
        details: { reason: 'timestamp' }
      });
      await expect(
        channel.handleWebhook(webhook(event(), { time: NaN }))
      ).rejects.toMatchObject({ details: { reason: 'timestamp' } });
    });

    test('refuses every request without a signing secret', async () => {
      channel = new SlackChannel(config({ webhookSecret: undefined }));

      await expect(
        channel.handleWebhook(webhook(event()))
      ).rejects.toMatchObject({
        code: ErrorCode.MessagingWebhookInvalid,
        message: expect.stringContaining('has no signing secret')
      });
    });
  });

  describe('list', () => {
    test('reads the messages of a range without the ones of the app', async () => {
      slack.receive({ ts: '1700000001.000000', text: 'old' });
      slack.receive({ ts: '1700000002.000000', text: 'First' });
      slack.receive({ ts: '1700000003.000000', user: 'UBOT', text: 'own' });
      slack.receive({ ts: '1700000004.000000', bot_id: 'BBOT', text: 'own' });
      slack.receive({ ts: '1700000005.000000', text: 'Second <@UBOT>' });
      slack.receive({ ts: '1700000006.000000', text: 'new' });

      const { items, cursor } = await channel.list({
        since: new Date(1700000002000),
        before: new Date(1700000006000)
      });

      expect(cursor).toBeUndefined();
      expect(items.map(({ text }) => text)).toEqual([
        'Second <@UBOT>',
        'First'
      ]);
      expect(items[0].providerData).toEqual({ mentioned: true });
      expect(slack.calls('conversations.history')[0].args).toEqual({
        channel: 'C1',
        limit: '50',
        oldest: '1700000002.000000',
        latest: '1700000006.000000',
        inclusive: 'true'
      });
      expect(slack.calls('auth.test')).toHaveLength(1);
    });

    test('filters by the sender, the conversation and the text, a page at a time', async () => {
      slack.receive({ user: 'U1', text: 'Invoice 1' });
      slack.receive({ user: 'U2', text: 'Invoice 2' });
      slack.receive({ user: 'U2', text: 'Other' });

      const page = await channel.list({ limit: 2 });
      const rest = await channel.list({ limit: 2000, cursor: page.cursor });

      expect(page.items.map(({ text }) => text)).toEqual([
        'Other',
        'Invoice 2'
      ]);
      expect(page.cursor).toBe('2');
      expect(rest.items.map(({ text }) => text)).toEqual(['Invoice 1']);
      expect(slack.calls('conversations.history')[1].args).toMatchObject({
        limit: '999',
        cursor: '2'
      });
      await expect(
        channel.list({ from: 'u2', text: 'invoice', to: 'c1' })
      ).resolves.toMatchObject({ items: [{ text: 'Invoice 2' }] });
      await expect(channel.list({ to: 'C2' })).resolves.toEqual({ items: [] });
    });

    test('needs the conversation of the channel', async () => {
      channel = new SlackChannel(config({ address: undefined }));

      await expect(channel.list({})).rejects.toMatchObject({
        code: ErrorCode.MessagingRequestFailed,
        message: expect.stringContaining('set its `address`'),
        details: { channel: 'slack', driver: 'slack' }
      });
      await expect(
        channel.pull(undefined, { limit: 10, start: 'now' })
      ).rejects.toMatchObject({ code: ErrorCode.MessagingRequestFailed });
    });

    test('asks who the app is again after a failure', async () => {
      slack.receive();
      slack.down = true;

      await expect(channel.list({})).rejects.toMatchObject({
        code: ErrorCode.MessagingChannelUnavailable
      });
      await expect(channel.list({})).resolves.toMatchObject({
        items: [{ text: 'Hi' }]
      });
    });
  });

  describe('get', () => {
    test('reads a message and a reply of a thread, also of another conversation', async () => {
      const parent = slack.receive({ text: 'Question' }, 'C2');
      const reply = slack.receive(
        { text: 'Answer', thread_ts: parent.ts },
        'C2'
      );

      await expect(channel.get(`C2:${parent.ts}`)).resolves.toMatchObject({
        providerMessageId: `C2:${parent.ts}`,
        text: 'Question',
        threadId: parent.ts
      });
      await expect(channel.get(`C2:${reply.ts}`)).resolves.toMatchObject({
        text: 'Answer',
        threadId: parent.ts
      });
      expect(slack.calls('conversations.replies')[1].args).toEqual({
        channel: 'C2',
        ts: reply.ts,
        oldest: reply.ts,
        latest: reply.ts,
        inclusive: 'true'
      });
    });

    test('answers nothing for a message Slack does not have, or one of the app', async () => {
      const own = slack.receive({ user: 'UBOT' });

      await expect(channel.get('C1:1.000000')).resolves.toBeNull();
      await expect(channel.get('nothing')).resolves.toBeNull();
      await expect(channel.get(`C1:${own.ts}`)).resolves.toBeNull();
    });

    test('fails with what Slack refused', async () => {
      slack.failure = { status: 200, body: { ok: false, error: 'invalid_ts' } };

      await expect(channel.get('C1:1.000000')).rejects.toMatchObject({
        code: ErrorCode.MessagingRequestFailed,
        message:
          "Slack refused a request of the messaging channel 'slack': conversations.replies answered invalid_ts",
        details: {
          channel: 'slack',
          driver: 'slack',
          providerCode: 'invalid_ts'
        }
      });
    });
  });

  describe('attachment', () => {
    beforeEach(() => {
      slack.files.F1 = {
        id: 'F1',
        name: 'a.pdf',
        mimetype: 'application/pdf',
        size: 999,
        url_private: 'https://files.slack.test/download/F1',
        url_private_download: 'https://files.slack.test/download/F1-download'
      };
    });

    test('reads the content of a file with the token of the app', async () => {
      await expect(channel.attachment('C1:1.000000', 'F1')).resolves.toEqual({
        id: 'F1',
        contentType: 'application/pdf',
        filename: 'a.pdf',
        size: 22,
        content: Buffer.from('content of F1-download')
      });
      expect(slack.requests[1]).toMatchObject({
        url: 'https://files.slack.test/download/F1-download',
        headers: { Authorization: 'Bearer xoxb-token' }
      });
    });

    test('answers nothing for a file Slack does not have', async () => {
      slack.files.F2 = { id: 'F2' };
      slack.files.F3 = {
        id: 'F3',
        url_private: 'https://files.slack.test/download/F3'
      };

      await expect(channel.attachment('C1:1.000000', 'F9')).resolves.toBeNull();
      await expect(channel.attachment('C1:1.000000', 'F2')).resolves.toBeNull();

      const info = slack.fetch;
      let calls = 0;
      jest
        .spyOn(global, 'fetch')
        .mockImplementation(async (input, init) =>
          ++calls === 2 ? new Response('', { status: 404 }) : info(input, init)
        );
      await expect(channel.attachment('C1:1.000000', 'F3')).resolves.toBeNull();
    });

    test('fails when the file cannot be downloaded', async () => {
      const answers: (Response | Error)[] = [
        new Response('<html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        }),
        new Response('', { status: 500 }),
        new Response('', { status: 400 }),
        new Error('socket hang up')
      ];
      const expected = [
        [ErrorCode.MessagingChannelUnavailable, 403],
        [ErrorCode.MessagingChannelUnavailable, 500],
        [ErrorCode.MessagingRequestFailed, 400],
        [ErrorCode.MessagingChannelUnavailable, undefined]
      ];
      for (const [index, answer] of answers.entries()) {
        const info = slack.fetch;
        let calls = 0;
        jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
          if (++calls === 1) {
            return info(input, init);
          }
          if (answer instanceof Error) {
            throw answer;
          }
          return answer;
        });
        const [code, providerCode] = expected[index];

        const failed = await channel
          .attachment('C1:1.000000', 'F1')
          .catch((e) => e);

        expect(failed).toMatchObject({ code });
        expect(failed.details.providerCode).toBe(providerCode);
      }
    });

    test('reads an HTML file as it is', async () => {
      slack.files.F1.mimetype = 'text/html';
      const info = slack.fetch;
      let calls = 0;
      jest.spyOn(global, 'fetch').mockImplementation(async (input, init) =>
        ++calls === 2
          ? new Response('<p>Hi</p>', {
              status: 200,
              headers: { 'Content-Type': 'text/html' }
            })
          : info(input, init)
      );

      await expect(
        channel.attachment('C1:1.000000', 'F1')
      ).resolves.toMatchObject({ content: Buffer.from('<p>Hi</p>') });
    });
  });

  describe('pull', () => {
    test('starts at the newest message, or at the beginning of an empty conversation', async () => {
      await expect(
        channel.pull(undefined, { limit: 10, start: 'now' })
      ).rejects.toMatchObject({ code: ErrorCode.MessagingRequestFailed });

      slack.conversations.C1 = [];
      await expect(
        channel.pull(undefined, { limit: 10, start: 'now' })
      ).resolves.toEqual({ messages: [], cursor: '0' });

      const newest = slack.receive();
      await expect(
        channel.pull(undefined, { limit: 10, start: 'now' })
      ).resolves.toEqual({ messages: [], cursor: newest.ts });
    });

    test('reads the whole history for the unseen messages', async () => {
      slack.receive({ text: 'First' });
      slack.receive({ text: 'Second' });

      const { messages, cursor, more } = await channel.pull(undefined, {
        limit: 10,
        start: 'unseen'
      });

      expect(messages.map(({ text }) => text)).toEqual(['First', 'Second']);
      expect(cursor).toBe('1700000000.000002');
      expect(more).toBeUndefined();
    });

    test('passes the messages of the app without reading them again', async () => {
      const first = slack.receive({ text: 'First' });
      slack.receive({ user: 'UBOT', text: 'own' });
      slack.receive({ subtype: 'channel_join' });

      const start = await channel.pull('0', { limit: 10, start: 'now' });
      const next = await channel.pull(first.ts, { limit: 10, start: 'now' });

      expect(start.messages.map(({ text }) => text)).toEqual(['First']);
      expect(start.cursor).toBe('1700000000.000003');
      expect(next).toEqual({ messages: [], cursor: '1700000000.000003' });
    });

    test('reads every page of the history, up to the most it lists', async () => {
      const warn = jest.spyOn(createLogger('messaging'), 'warn');
      for (let index = 0; index < 250; index++) {
        slack.receive({ text: `Message ${index + 1}` });
      }

      const page = await channel.pull('0', { limit: 2, start: 'now' });

      expect(page.messages.map(({ text }) => text)).toEqual([
        'Message 1',
        'Message 2'
      ]);
      expect(page).toMatchObject({ cursor: '1700000000.000002', more: true });
      expect(
        slack.calls('conversations.history').map(({ args }) => args)
      ).toEqual([
        { channel: 'C1', oldest: '0', limit: '200' },
        { channel: 'C1', oldest: '0', limit: '200', cursor: '200' }
      ]);
      expect(warn).not.toHaveBeenCalled();

      for (let index = 0; index < 800; index++) {
        slack.receive();
      }
      await channel.pull('0', { limit: 2, start: 'now' });

      expect(warn).toHaveBeenCalledWith(
        { channel: 'slack', listed: 1000 },
        'Slack has more messages than a pull lists, the older ones are not read'
      );
    });
  });

  describe('validate', () => {
    test('refuses a message Slack cannot carry', () => {
      expect(() =>
        channel.validate({
          to: 'C1',
          media: [{ url: 'https://example.com/a.pdf' }]
        })
      ).toThrow(
        expect.objectContaining({
          code: ErrorCode.MessagingMessageInvalid,
          details: { channel: 'slack', reason: 'media' }
        })
      );
      expect(() => channel.validate({ to: 'C1', html: '<p>Hi</p>' })).toThrow(
        expect.objectContaining({
          code: ErrorCode.MessagingMessageInvalid,
          details: { channel: 'slack', reason: 'content' }
        })
      );
    });

    test('takes a text, files, blocks or attachments', () => {
      for (const message of [
        { text: 'Hi' },
        { media: [{ content: 'SGk=' }] },
        { providerOptions: { blocks: [] } },
        { providerOptions: { attachments: [] } }
      ]) {
        expect(() => channel.validate({ to: 'C1', ...message })).not.toThrow();
      }
    });
  });

  describe('send', () => {
    test('posts a message with the options of Slack', async () => {
      const blocks = [{ type: 'divider' }];

      const result = await channel.send({
        to: '#general',
        text: 'Hi',
        from: 'ignored',
        subject: 'ignored',
        providerOptions: {
          thread_ts: '1700000000.000100',
          blocks,
          unfurl_links: false,
          channel: 'C666'
        }
      });

      expect(result).toEqual({
        providerMessageId: 'C9:1700000100.000100',
        status: 'sent',
        providerData: { channel: 'C9', ts: '1700000100.000100' }
      });
      expect(slack.requests).toEqual([
        expect.objectContaining({
          method: 'chat.postMessage',
          headers: { Authorization: 'Bearer xoxb-token' },
          args: {
            channel: '#general',
            text: 'Hi',
            thread_ts: '1700000000.000100',
            blocks: JSON.stringify(blocks),
            unfurl_links: 'false'
          }
        })
      ]);
    });

    test('posts blocks without a text to the API of the options', async () => {
      channel = new SlackChannel(
        config({ options: { apiUrl: 'https://mock.test/api/' } })
      );
      jest.spyOn(global, 'fetch').mockResolvedValue(json(200, { ok: true }));

      const result = await channel.send({
        to: 'C1',
        providerOptions: { blocks: [] }
      });

      expect(result).toEqual({ status: 'sent', providerData: {} });
      expect(jest.mocked(fetch).mock.calls[0][0]).toBe(
        'https://mock.test/api/chat.postMessage'
      );
    });

    test('uses the token of the token provider', async () => {
      setMessageChannelTokenProvider('slack', async () => 'xoxb-rotated');

      await channel.send({ to: 'C1', text: 'Hi' });

      expect(slack.requests[0].headers.Authorization).toBe(
        'Bearer xoxb-rotated'
      );
    });

    test('uploads the files and shares them in the conversation', async () => {
      const result = await channel.send({
        to: 'C1',
        text: 'The invoice',
        media: [
          {
            content: Buffer.from('PDF'),
            filename: 'invoice.pdf',
            contentType: 'application/pdf'
          },
          { content: Buffer.from('text').toString('base64') }
        ],
        providerOptions: { thread_ts: '1700000000.000100' }
      });

      const [first, second] = slack.calls('files.getUploadURLExternal');
      expect(first.args).toEqual({ filename: 'invoice.pdf', length: '3' });
      expect(second.args).toEqual({ filename: 'file-2', length: '4' });
      const uploads = slack.requests.filter(({ url }) =>
        url.startsWith('https://files.slack.test/upload/')
      );
      expect(uploads.map(({ headers }) => headers['Content-Type'])).toEqual([
        'application/pdf',
        'application/octet-stream'
      ]);
      expect(Buffer.from(uploads[0].body as Uint8Array).toString()).toBe('PDF');
      expect(Buffer.from(uploads[1].body as Uint8Array).toString()).toBe(
        'text'
      );
      expect(slack.calls('files.completeUploadExternal')[0].args).toEqual({
        files: JSON.stringify([
          { id: 'F1', title: 'invoice.pdf' },
          { id: 'F2', title: 'file-2' }
        ]),
        channel_id: 'C1',
        initial_comment: 'The invoice',
        thread_ts: '1700000000.000100'
      });
      expect(slack.calls('conversations.open')).toEqual([]);
      expect(result).toEqual({
        status: 'sent',
        providerData: { channel: 'C1', files: ['F1', 'F2'] }
      });
    });

    test('opens the direct messages of a user to share a file', async () => {
      const result = await channel.send({
        to: 'U123',
        media: [{ content: 'SGk=' }]
      });

      expect(slack.calls('conversations.open')[0].args).toEqual({
        users: 'U123'
      });
      expect(slack.calls('files.completeUploadExternal')[0].args).toEqual({
        files: JSON.stringify([{ id: 'F1', title: 'file-1' }]),
        channel_id: 'D1'
      });
      expect(result.providerData).toEqual({ channel: 'D1', files: ['F1'] });
    });

    test('keeps the user when Slack names no conversation', async () => {
      slack.failure = { status: 200, body: { ok: true } };

      const result = await channel.send({
        to: 'U123',
        media: [{ content: 'SGk=' }]
      });

      expect(result.providerData).toMatchObject({ channel: 'U123' });
    });

    test('fails when a file cannot be uploaded', async () => {
      for (const [answer, code, providerCode] of [
        [new Response('', { status: 400 }), ErrorCode.MessagingSendFailed, 400],
        [
          new Response('', { status: 503 }),
          ErrorCode.MessagingChannelUnavailable,
          503
        ],
        [
          new Error('socket hang up'),
          ErrorCode.MessagingChannelUnavailable,
          undefined
        ]
      ] as const) {
        const api = slack.fetch;
        jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
          if (!(input as string).includes('/upload/')) {
            return api(input, init);
          }
          if (answer instanceof Error) {
            throw answer;
          }
          return answer;
        });

        const failed = await channel
          .send({ to: 'C1', media: [{ content: 'SGk=' }] })
          .catch((e) => e);

        expect(failed).toMatchObject({ code });
        expect(failed.details.providerCode).toBe(providerCode);
      }
    });

    test('fails with what Slack rejected', async () => {
      slack.failure = {
        status: 200,
        body: { ok: false, error: 'channel_not_found' }
      };

      await expect(
        channel.send({ to: 'C404', text: 'Secret text' })
      ).rejects.toMatchObject({
        code: ErrorCode.MessagingSendFailed,
        message:
          "Slack rejected a message of the messaging channel 'slack': chat.postMessage answered channel_not_found",
        details: {
          channel: 'slack',
          driver: 'slack',
          providerCode: 'channel_not_found'
        }
      });
    });

    test('is unavailable when Slack cannot be reached, limits the app or refuses its token', async () => {
      const failures: [FakeSlack['failure'], string | number][] = [
        [
          { status: 200, body: { ok: false, error: 'invalid_auth' } },
          'invalid_auth'
        ],
        [
          { status: 200, body: { ok: false, error: 'missing_scope' } },
          'missing_scope'
        ],
        [{ status: 429, body: { ok: false, error: 'ratelimited' } }, 429],
        [{ status: 503 }, 503],
        [{ status: 401 }, 401]
      ];
      for (const [failure, providerCode] of failures) {
        slack.failure = failure;

        await expect(
          channel.send({ to: 'C1', text: 'Hi' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingChannelUnavailable,
          details: { channel: 'slack', driver: 'slack', providerCode }
        });
      }

      slack.down = true;
      const failed = await channel
        .send({ to: 'C1', text: 'Hi' })
        .catch((e) => e);
      expect(failed).toMatchObject({
        code: ErrorCode.MessagingChannelUnavailable,
        message:
          "Slack is unavailable for the messaging channel 'slack': chat.postMessage got no answer: connect ECONNREFUSED",
        details: { channel: 'slack', driver: 'slack' }
      });
      expect(failed.details).not.toHaveProperty('providerCode');

      jest.spyOn(global, 'fetch').mockRejectedValue('aborted');
      await expect(
        channel.send({ to: 'C1', text: 'Hi' })
      ).rejects.toMatchObject({
        message: expect.stringContaining('got no answer: aborted')
      });
    });

    test('fails on an answer without an error', async () => {
      slack.failure = { status: 200, body: { ok: false } };

      await expect(
        channel.send({ to: 'C1', text: 'Hi' })
      ).rejects.toMatchObject({
        code: ErrorCode.MessagingSendFailed,
        details: { providerCode: 200 }
      });
    });

    test('is unavailable without a token', async () => {
      channel = new SlackChannel(config({ token: undefined }));

      await expect(
        channel.send({ to: 'C1', text: 'Hi' })
      ).rejects.toMatchObject({
        code: ErrorCode.MessagingChannelUnavailable,
        details: { providerCode: 'not_authed' }
      });
    });
  });
});
