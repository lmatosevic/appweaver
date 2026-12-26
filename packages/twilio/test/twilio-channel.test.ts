import { getExpectedTwilioSignature } from 'twilio';
import {
  configOverrides,
  createLogger,
  ErrorCode,
  MessageChannelConfig
} from '@appweaver/common';
import { testMessageChannelContract } from '@appweaver/testing';
import { TwilioChannel } from '../twilio-channel';

const WEBHOOK_URL = 'https://app.example.com/messaging/webhooks/sms';

const config = (
  overrides: Partial<MessageChannelConfig> = {}
): MessageChannelConfig => ({
  name: 'sms',
  driver: 'twilio',
  timeout: 1000,
  options: {},
  username: 'AC123',
  password: 'token',
  webhookUrl: WEBHOOK_URL,
  ...overrides
});

type FakeMessage = {
  sid: string;
  from: string;
  to: string;
  body: string;
  direction: string;
  num_media: string;
  num_segments: string;
  date_sent: string | null;
  date_created: string;
  messaging_service_sid: string | null;
};

/** The Messages resource of a Twilio account, behind a mocked `fetch`. */
class FakeTwilio {
  messages: FakeMessage[] = [];
  media: Record<string, { sid: string; content_type: string }[]> = {};
  requests: { method: string; url: URL; headers: Record<string, string> }[] =
    [];
  /** The parameters of the messages the account was asked to send */
  sent: [string, string][][] = [];
  /** Answers the next request with a status and a body, once */
  failure?: { status: number; body: unknown };
  private sequence = 0;

  receive(
    values: Partial<FakeMessage> & { at?: Date; media?: string[] } = {}
  ): FakeMessage {
    const { at = new Date(), media, ...rest } = values;
    const sid = `SM${++this.sequence}`;
    const date = rfc2822(at);
    const message: FakeMessage = {
      sid,
      from: '+385911234567',
      to: '+15005550006',
      body: 'Hi',
      direction: 'inbound',
      num_media: String(media?.length ?? 0),
      num_segments: '1',
      date_sent: date,
      date_created: date,
      messaging_service_sid: null,
      ...rest
    };
    if (media) {
      this.media[sid] = media.map((content_type, index) => ({
        sid: `ME${index + 1}`,
        content_type
      }));
    }
    // Twilio answers the newest first
    this.messages.unshift(message);
    return message;
  }

  fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    this.requests.push({
      method: init.method ?? 'GET',
      url,
      headers: (init.headers ?? {}) as Record<string, string>
    });
    if (this.failure) {
      const { status, body } = this.failure;
      this.failure = undefined;
      return json(status, body);
    }
    const [, resource = ''] = url.pathname.split('/Accounts/AC123/');
    const [, sid, , mediaSid] = resource.replace(/\.json$/, '').split('/');
    if (resource === 'Messages.json' && init.method === 'POST') {
      this.sent.push([...(init.body as URLSearchParams).entries()]);
      return json(201, { sid: `SM${++this.sequence}`, status: 'queued' });
    }
    if (resource === 'Messages.json') {
      const to = url.searchParams.get('To');
      return json(200, {
        messages: this.messages.filter((message) => !to || message.to === to),
        next_page_uri: null
      });
    }
    const message = this.messages.find((item) => item.sid === sid);
    if (!message) {
      return json(404, { code: 20404, message: 'Not found', status: 404 });
    }
    if (resource === `Messages/${sid}.json`) {
      return json(200, message);
    }
    if (resource === `Messages/${sid}/Media.json`) {
      return json(200, {
        media_list: this.media[sid] ?? [],
        next_page_uri: null
      });
    }
    const media = (this.media[sid] ?? []).find((item) => item.sid === mediaSid);
    if (!media) {
      return json(404, { code: 20404, message: 'Not found', status: 404 });
    }
    return resource.endsWith('.json')
      ? json(200, media)
      : new Response(Buffer.from(`content of ${mediaSid}`), { status: 200 });
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

const rfc2822 = (date: Date) => date.toUTCString().replace('GMT', '+0000');

function configure(values: Record<string, unknown>): void {
  for (const key of Object.keys(configOverrides)) {
    delete configOverrides[key];
  }
  Object.assign(configOverrides, values);
}

describe('twilio-channel', () => {
  let twilio: FakeTwilio;
  let channel: TwilioChannel;

  beforeEach(() => {
    configure({});
    twilio = new FakeTwilio();
    jest.spyOn(global, 'fetch').mockImplementation(twilio.fetch);
    channel = new TwilioChannel(config());
  });

  afterEach(() => {
    jest.restoreAllMocks();
    configure({});
  });

  describe('constructor', () => {
    test('fails without the account SID or the auth token', () => {
      for (const overrides of [
        { username: undefined },
        { password: undefined }
      ]) {
        expect(() => new TwilioChannel(config(overrides))).toThrow(
          expect.objectContaining({
            code: ErrorCode.ConfigurationInvalid,
            message: expect.stringContaining(
              "The Twilio messaging channel 'sms' needs the account SID and the auth token"
            )
          })
        );
      }
    });

    test('fails with a SID that is not of an account', () => {
      expect(() => new TwilioChannel(config({ username: 'SK123' }))).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining(
            "The Twilio messaging channel 'sms' cannot use its account SID"
          )
        })
      );
    });

    test('uses the account of the SMS sender by default', async () => {
      configure({
        SMS_TWILIO_ACCOUNT_SID: 'AC123',
        SMS_TWILIO_AUTH_TOKEN: 'sender-token'
      });
      channel = new TwilioChannel(
        config({ username: undefined, password: undefined })
      );

      await channel.list({});

      expect(twilio.requests[0].headers.Authorization).toBe(
        `Basic ${Buffer.from('AC123:sender-token').toString('base64')}`
      );
    });
  });

  describe('checkHealth', () => {
    test('reports the status of the Twilio platform', async () => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(json(200, { status: { indicator: 'none' } }));

      await expect(channel.checkHealth()).resolves.toEqual({ success: true });
    });
  });

  describe('handleWebhook', () => {
    const request = (
      params: Record<string, string>,
      options: {
        token?: string;
        url?: string;
        method?: string;
        query?: Record<string, string>;
      } = {}
    ) => {
      const url = options.url ?? WEBHOOK_URL;
      const method = options.method ?? 'POST';
      return {
        method,
        url,
        headers: {
          'x-twilio-signature': getExpectedTwilioSignature(
            options.token ?? 'token',
            url,
            method === 'GET' ? {} : params
          )
        },
        query: options.query ?? {},
        body: Buffer.from(new URLSearchParams(params).toString())
      };
    };

    const sms = {
      MessageSid: 'SM1',
      AccountSid: 'AC123',
      From: '+385911234567',
      To: '+15005550006',
      Body: 'Where is my order?',
      NumMedia: '0',
      NumSegments: '1',
      FromCountry: 'HR'
    };

    test('returns the text message of a signed request', async () => {
      const result = await channel.handleWebhook(request(sms));

      expect(result.response).toEqual({
        status: 200,
        headers: { 'content-type': 'text/xml' },
        body: '<?xml version="1.0" encoding="UTF-8"?><Response></Response>'
      });
      expect(result.messages).toEqual([
        {
          channel: 'sms',
          kind: 'sms',
          providerMessageId: 'SM1',
          from: { address: '+385911234567' },
          to: [{ address: '+15005550006' }],
          receivedAt: expect.any(Date),
          text: 'Where is my order?',
          providerData: {
            accountSid: 'AC123',
            numSegments: '1',
            fromCountry: 'HR'
          }
        }
      ]);
    });

    test('returns a Facebook Messenger message as its kind', async () => {
      const { messages } = await channel.handleWebhook(
        request({
          MessageSid: 'SM9',
          From: 'messenger:6789',
          To: 'messenger:12345',
          Body: 'Hello'
        })
      );

      expect(messages).toEqual([
        expect.objectContaining({
          kind: 'messenger',
          from: { address: '6789' },
          to: [{ address: '12345' }],
          text: 'Hello'
        })
      ]);
    });

    test('returns a WhatsApp message with its files', async () => {
      const { messages } = await channel.handleWebhook(
        request({
          SmsSid: 'MM2',
          From: 'whatsapp:+385911234567',
          To: 'whatsapp:+15005550006',
          ProfileName: 'Ana',
          WaId: '385911234567',
          MessagingServiceSid: 'MG1',
          NumMedia: '3',
          MediaUrl0:
            'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages/MM2/Media/ME1',
          MediaContentType0: 'image/jpeg',
          MediaUrl1:
            'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages/MM2/Media/ME2'
        })
      );

      expect(messages).toEqual([
        expect.objectContaining({
          kind: 'whatsapp',
          providerMessageId: 'MM2',
          from: { address: '+385911234567', name: 'Ana' },
          to: [{ address: '+15005550006' }],
          text: '',
          attachments: [
            { id: 'ME1', contentType: 'image/jpeg' },
            { id: 'ME2', contentType: 'application/octet-stream' }
          ],
          providerData: { messagingServiceSid: 'MG1', waId: '385911234567' }
        })
      ]);
    });

    test('refuses a request whose signature does not match', async () => {
      const invalid = {
        code: ErrorCode.MessagingWebhookInvalid,
        details: { channel: 'sms', reason: 'signature' }
      };

      await expect(
        channel.handleWebhook(request(sms, { token: 'other' }))
      ).rejects.toMatchObject(invalid);
      await expect(
        channel.handleWebhook({ ...request(sms), headers: {} })
      ).rejects.toMatchObject(invalid);
      await expect(
        channel.handleWebhook({
          ...request(sms),
          body: Buffer.from(
            new URLSearchParams({ ...sms, Body: 'changed' }).toString()
          )
        })
      ).rejects.toMatchObject(invalid);
      // Signed for another URL than the public one of the channel
      await expect(
        channel.handleWebhook({
          ...request(sms, { url: 'https://other.example.com/hook' }),
          url: WEBHOOK_URL
        })
      ).rejects.toMatchObject(invalid);
    });

    test('checks the signature with the secret of the channel', async () => {
      channel = new TwilioChannel(config({ webhookSecret: 'webhook-token' }));

      await expect(
        channel.handleWebhook(request(sms, { token: 'webhook-token' }))
      ).resolves.toMatchObject({ messages: [expect.any(Object)] });
      await expect(channel.handleWebhook(request(sms))).rejects.toMatchObject({
        code: ErrorCode.MessagingWebhookInvalid
      });
    });

    test('answers a request that is no received message without one', async () => {
      const none = { messages: [], response: expect.any(Object) };

      // A status callback of a sent message
      await expect(
        channel.handleWebhook(
          request({
            ...sms,
            MessageStatus: 'delivered',
            SmsStatus: 'delivered'
          })
        )
      ).resolves.toEqual(none);
      await expect(
        channel.handleWebhook(request({ AccountSid: 'AC123' }))
      ).resolves.toEqual(none);
      await expect(
        channel.handleWebhook(request({ MessageSid: 'SM1', To: '+1500' }))
      ).resolves.toEqual(none);
    });

    test('reads the message of a request sent with GET from its query', async () => {
      const url = `${WEBHOOK_URL}?${new URLSearchParams(sms)}`;

      const { messages } = await channel.handleWebhook(
        request(sms, { method: 'GET', url, query: sms })
      );

      expect(messages).toEqual([
        expect.objectContaining({ providerMessageId: 'SM1' })
      ]);
    });

    test('takes only the messages of the number of the channel', async () => {
      channel = new TwilioChannel(config({ address: '+15005550006' }));

      await expect(channel.handleWebhook(request(sms))).resolves.toMatchObject({
        messages: [expect.any(Object)]
      });
      await expect(
        channel.handleWebhook(request({ ...sms, To: 'whatsapp:+15005550006' }))
      ).resolves.toMatchObject({ messages: [expect.any(Object)] });
      await expect(
        channel.handleWebhook(request({ ...sms, To: '+15005550007' }))
      ).resolves.toMatchObject({ messages: [] });
      const { To: _to, ...withoutTo } = sms;
      await expect(
        channel.handleWebhook(request(withoutTo))
      ).resolves.toMatchObject({ messages: [] });
    });
  });

  describe('list', () => {
    const day = (value: number) => new Date(Date.UTC(2026, 0, value, 12));

    beforeEach(() => {
      twilio.receive({ body: 'First order', at: day(1) });
      twilio.receive({ body: 'Sent by us', direction: 'outbound-api' });
      twilio.receive({
        body: 'Second',
        from: 'whatsapp:+385921111111',
        to: 'whatsapp:+15005550006',
        at: day(2),
        messaging_service_sid: 'MG1'
      });
      twilio.receive({ body: 'Third order', at: day(3) });
    });

    const texts = async (query: Parameters<typeof channel.list>[0]) =>
      (await channel.list(query)).items.map(({ text }) => text);

    test('reads the received messages of the account, the newest first', async () => {
      const { items } = await channel.list({});

      expect(items.map(({ text }) => text)).toEqual([
        'Third order',
        'Second',
        'First order'
      ]);
      expect(items[1]).toEqual({
        channel: 'sms',
        kind: 'whatsapp',
        providerMessageId: 'SM3',
        from: { address: '+385921111111' },
        to: [{ address: '+15005550006' }],
        receivedAt: day(2),
        text: 'Second',
        providerData: {
          messagingServiceSid: 'MG1',
          numSegments: '1',
          numMedia: '0'
        }
      });
      const [{ url, headers }] = twilio.requests;
      expect(url.pathname).toBe('/2010-04-01/Accounts/AC123/Messages.json');
      expect(url.searchParams.get('PageSize')).toBe('1000');
      expect(headers.Authorization).toBe(
        `Basic ${Buffer.from('AC123:token').toString('base64')}`
      );
    });

    test('reads the messages matching a query', async () => {
      expect(await texts({ text: 'ORDER' })).toEqual([
        'Third order',
        'First order'
      ]);
      expect(await texts({ from: '+38592' })).toEqual(['Second']);
      expect(await texts({ to: '+1500' })).toHaveLength(3);
      expect(await texts({ to: '+1600' })).toEqual([]);
      expect(await texts({ limit: 1 })).toEqual(['Third order']);
      expect(await texts({ since: day(2) })).toEqual(['Third order', 'Second']);
      expect(await texts({ before: day(2) })).toEqual(['First order']);

      const { searchParams } = twilio.requests.at(-1)!.url;
      expect(searchParams.get('DateSent<')).toBe('2026-01-02T12:00:00Z');
    });

    test('reads the messages of the number of the channel', async () => {
      channel = new TwilioChannel(config({ address: '+15005550006' }));

      expect(await texts({})).toEqual(['Third order', 'First order']);
      expect(twilio.requests.at(-1)!.url.searchParams.get('To')).toBe(
        '+15005550006'
      );
    });

    test('asks for the files of the returned messages only', async () => {
      twilio.receive({ body: 'old', media: ['image/png'] });
      twilio.receive({ body: 'new', media: ['image/png'] });

      const { items } = await channel.list({ limit: 1 });

      expect(items).toMatchObject([
        { text: 'new', attachments: [{ id: 'ME1' }] }
      ]);
      expect(
        twilio.requests.filter(({ url }) =>
          url.pathname.endsWith('/Media.json')
        )
      ).toHaveLength(1);
    });

    test('gives a request the timeout of the channel', async () => {
      const timeout = jest.spyOn(AbortSignal, 'timeout');

      await channel.list({});

      expect(timeout).toHaveBeenCalledWith(1000);
    });

    test('warns when Twilio has more messages than a read lists', async () => {
      const logger = createLogger('messaging');
      jest.spyOn(logger, 'warn').mockImplementation();
      const message = twilio.receive();
      twilio.messages = Array.from({ length: 10_000 }, () => message);

      await channel.list({ limit: 1 });

      expect(logger.warn).toHaveBeenCalledWith(
        { channel: 'sms', listed: 10_000 },
        'Twilio has more messages than a read lists, the older ones are not read'
      );
    });

    test('calls the API of the config', async () => {
      configure({ SMS_TWILIO_API_URL: 'http://localhost:4010/' });

      await channel.list({});

      expect(twilio.requests.at(-1)!.url.origin).toBe('http://localhost:4010');
    });

    test('fails as unavailable when Twilio cannot be reached or refuses the account', async () => {
      const unavailable = {
        code: ErrorCode.MessagingChannelUnavailable,
        details: { channel: 'sms', driver: 'twilio' }
      };

      twilio.failure = {
        status: 401,
        body: { code: 20003, message: 'Authenticate' }
      };
      await expect(channel.list({})).rejects.toMatchObject({
        ...unavailable,
        message:
          "Twilio is unavailable for the messaging channel 'sms': Authenticate",
        details: { ...unavailable.details, providerCode: 20003 }
      });

      for (const status of [503, 429]) {
        twilio.failure = { status, body: {} };
        await expect(channel.list({})).rejects.toMatchObject({
          ...unavailable,
          details: { ...unavailable.details, providerCode: status }
        });
      }

      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('ECONNREFUSED'));
      await expect(channel.list({})).rejects.toMatchObject({
        ...unavailable,
        message:
          "Twilio is unavailable for the messaging channel 'sms': ECONNREFUSED"
      });
    });

    test('fails with the answer of a refused request', async () => {
      twilio.failure = {
        status: 400,
        body: { code: 20001, message: 'Invalid PageSize' }
      };

      await expect(channel.list({})).rejects.toMatchObject({
        code: ErrorCode.MessagingRequestFailed,
        message:
          "Twilio refused a request of the messaging channel 'sms': Invalid PageSize",
        details: { channel: 'sms', driver: 'twilio', providerCode: 20001 }
      });
    });

    test('reads nothing of an account Twilio does not have', async () => {
      twilio.failure = { status: 404, body: { code: 20404, message: 'None' } };

      await expect(channel.list({})).resolves.toEqual({ items: [] });
    });
  });

  describe('get', () => {
    test('reads a message with its files', async () => {
      const at = new Date(Date.UTC(2026, 4, 1, 8));
      twilio.receive({ body: 'Plain', at });
      twilio.receive({
        body: 'Photo',
        media: ['image/png', 'application/pdf'],
        date_sent: null,
        date_created: rfc2822(at)
      });

      await expect(channel.get('SM1')).resolves.toMatchObject({
        providerMessageId: 'SM1',
        text: 'Plain',
        receivedAt: at
      });
      const photo = await channel.get('SM2');
      expect(photo).toMatchObject({
        receivedAt: at,
        attachments: [
          { id: 'ME1', contentType: 'image/png' },
          { id: 'ME2', contentType: 'application/pdf' }
        ]
      });
      expect((await channel.get('SM1'))!.attachments).toBeUndefined();
    });

    test('returns no message Twilio does not have', async () => {
      await expect(channel.get('SM404')).resolves.toBeNull();
    });
  });

  describe('attachment', () => {
    test('reads the content of a file of a message', async () => {
      twilio.receive({ media: ['image/png'] });

      await expect(channel.attachment('SM1', 'ME1')).resolves.toEqual({
        id: 'ME1',
        contentType: 'image/png',
        size: 14,
        content: Buffer.from('content of ME1')
      });
      const { url, headers } = twilio.requests.at(-1)!;
      expect(url.pathname).toBe(
        '/2010-04-01/Accounts/AC123/Messages/SM1/Media/ME1'
      );
      expect(headers.Authorization).toMatch(/^Basic /);
    });

    test('returns no file Twilio does not have', async () => {
      twilio.receive({ media: ['image/png'] });

      await expect(channel.attachment('SM1', 'ME9')).resolves.toBeNull();
      await expect(channel.attachment('SM9', 'ME1')).resolves.toBeNull();
    });

    test('returns no file whose content is gone, and fails when it cannot be read', async () => {
      twilio.receive({ media: ['image/png'] });
      const original = twilio.fetch;
      const failContent = (status: number) =>
        jest
          .spyOn(global, 'fetch')
          .mockImplementation((async (input: unknown, init: RequestInit) =>
            String(input).endsWith('/Media/ME1')
              ? new Response('', { status, statusText: 'Failed' })
              : original(input, init)) as never);

      failContent(404);
      await expect(channel.attachment('SM1', 'ME1')).resolves.toBeNull();

      failContent(500);
      await expect(channel.attachment('SM1', 'ME1')).rejects.toMatchObject({
        code: ErrorCode.MessagingChannelUnavailable
      });
    });
  });

  describe('pull', () => {
    const second = (value: number) =>
      new Date(Date.UTC(2026, 0, 1, 0, 0, value));

    test('reads every message Twilio has for the unseen ones', async () => {
      twilio.receive({ body: 'one', at: second(1) });
      twilio.receive({ body: 'two', at: second(2) });

      const pull = await channel.pull(undefined, {
        limit: 10,
        start: 'unseen'
      });

      expect(pull.messages.map(({ text }) => text)).toEqual(['one', 'two']);
      expect(pull).toMatchObject({
        cursor: '2026-01-01T00:00:02.000Z|SM2',
        more: false
      });
    });

    test('keeps an empty cursor for an account without messages', async () => {
      const first = await channel.pull(undefined, {
        limit: 10,
        start: 'beginning'
      });

      expect(first).toEqual({
        messages: [],
        cursor: '1970-01-01T00:00:00.000Z'
      });
      await expect(
        channel.pull(first.cursor, { limit: 10, start: 'beginning' })
      ).resolves.toEqual(first);
    });

    test('reads the messages of one second in pages', async () => {
      for (const body of ['a', 'b', 'c']) {
        twilio.receive({ body, at: second(5) });
      }
      twilio.receive({ body: 'd', at: second(6) });
      const options = { limit: 2, start: 'beginning' as const };

      const first = await channel.pull(undefined, options);
      const next = await channel.pull(first.cursor, options);
      const last = await channel.pull(next.cursor, options);

      expect(first.messages.map(({ text }) => text)).toEqual(['a', 'b']);
      expect(first.cursor).toBe('2026-01-01T00:00:05.000Z|SM1,SM2');
      expect(first.more).toBe(true);
      expect(next.messages.map(({ text }) => text)).toEqual(['c', 'd']);
      expect(next.cursor).toBe('2026-01-01T00:00:06.000Z|SM4');
      expect(last.messages).toEqual([]);
      expect(last.cursor).toBe(next.cursor);

      // One more of a second already read
      const one = await channel.pull(first.cursor, { ...options, limit: 1 });
      expect(one.cursor).toBe('2026-01-01T00:00:05.000Z|SM1,SM2,SM3');
    });

    test('reads any number of messages of one second once', async () => {
      // An ID as long as the ones of Twilio, 34 characters
      const sid = (index: number) => `SM${String(index).padStart(32, '0')}`;
      for (let index = 1; index <= 100; index++) {
        twilio.receive({ sid: sid(index), body: `${index}`, at: second(7) });
      }
      const options = { limit: 30, start: 'beginning' as const };
      const texts: string[] = [];

      let pull = await channel.pull(undefined, options);
      while (pull.messages.length) {
        texts.push(...pull.messages.map(({ text }) => text!));
        pull = await channel.pull(pull.cursor, options);
      }

      expect(texts).toEqual(
        Array.from({ length: 100 }, (_, index) => `${index + 1}`)
      );
      // The second and its 100 IDs
      expect(pull.cursor).toHaveLength(24 + 100 * 35);
    });

    test('names the messages of the starting second in its first cursor', async () => {
      jest.useFakeTimers({ now: second(30).getTime() + 400 });
      try {
        twilio.receive({ body: 'old', at: second(29) });
        twilio.receive({ body: 'present', at: second(30) });

        const start = await channel.pull(undefined, {
          limit: 10,
          start: 'now'
        });
        twilio.receive({ body: 'new', at: second(30) });
        const pull = await channel.pull(start.cursor, {
          limit: 10,
          start: 'now'
        });

        expect(start).toEqual({
          messages: [],
          cursor: '2026-01-01T00:00:30.000Z|SM2'
        });
        expect(pull.messages.map(({ text }) => text)).toEqual(['new']);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('send', () => {
    /** The parameters of the sent messages, whatever order the SDK gives them */
    const sent = () => twilio.sent.map((params) => Object.fromEntries(params));

    test('sends a text message from the address of the channel', async () => {
      channel = new TwilioChannel(config({ address: '+15005550006' }));

      await expect(
        channel.send({ to: '+385911234567', text: 'Your order has shipped' })
      ).resolves.toEqual({ providerMessageId: 'SM1', status: 'queued' });

      expect(sent()).toEqual([
        {
          To: '+385911234567',
          Body: 'Your order has shipped',
          From: '+15005550006'
        }
      ]);
      expect(twilio.requests[0].method).toBe('POST');
    });

    test('sends a WhatsApp message to a plain number, with its files and options', async () => {
      channel = new TwilioChannel(
        config({ name: 'whatsapp', address: 'whatsapp:+14155238886' })
      );

      await channel.send({
        to: '+385911234567',
        text: 'Invoice',
        media: [{ url: 'https://files.example.com/invoice.pdf' }],
        providerOptions: { StatusCallback: 'https://app.example.com/status' }
      });
      await channel.send({
        to: 'whatsapp:+385911234567',
        providerOptions: {
          contentSid: 'HX1',
          contentVariables: { 1: 'Ana' }
        }
      });

      expect(sent()).toEqual([
        {
          StatusCallback: 'https://app.example.com/status',
          To: 'whatsapp:+385911234567',
          Body: 'Invoice',
          MediaUrl: 'https://files.example.com/invoice.pdf',
          From: 'whatsapp:+14155238886'
        },
        {
          ContentSid: 'HX1',
          ContentVariables: '{"1":"Ana"}',
          To: 'whatsapp:+385911234567',
          From: 'whatsapp:+14155238886'
        }
      ]);
    });

    test('sends a Facebook Messenger message from the sender of the message', async () => {
      await channel.send({
        to: '6789',
        from: 'messenger:12345',
        text: 'Hello'
      });

      expect(sent()).toEqual([
        { To: 'messenger:6789', Body: 'Hello', From: 'messenger:12345' }
      ]);
    });

    test('sends from a messaging service, or the sender of the SMS config', async () => {
      channel = new TwilioChannel(
        config({ options: { messagingServiceSid: 'MG1' } })
      );
      await channel.send({ to: '+385911234567', text: 'One' });

      configure({ SMS_TWILIO_MESSAGING_SERVICE_SID: 'MG2' });
      channel = new TwilioChannel(config());
      await channel.send({ to: '+385911234567', text: 'Two' });

      configure({ SMS_SENDER: 'Appweaver' });
      channel = new TwilioChannel(config());
      await channel.send({ to: '+385911234567', text: 'Three' });

      expect(sent()).toEqual([
        { To: '+385911234567', Body: 'One', MessagingServiceSid: 'MG1' },
        { To: '+385911234567', Body: 'Two', MessagingServiceSid: 'MG2' },
        { To: '+385911234567', Body: 'Three', From: 'Appweaver' }
      ]);
    });

    test('sends from the address of the channel through its own messaging service only', async () => {
      configure({ SMS_TWILIO_MESSAGING_SERVICE_SID: 'MG2' });
      channel = new TwilioChannel(
        config({
          address: '+15005550006',
          options: { messagingServiceSid: 'MG1' }
        })
      );
      await channel.send({ to: '+385911234567', text: 'One' });

      // The service of the text messages does not send the messages of another sender
      channel = new TwilioChannel(config({ address: 'whatsapp:+14155238886' }));
      await channel.send({ to: '+385911234567', text: 'Two' });

      expect(sent()).toEqual([
        {
          To: '+385911234567',
          Body: 'One',
          From: '+15005550006',
          MessagingServiceSid: 'MG1'
        },
        {
          To: 'whatsapp:+385911234567',
          Body: 'Two',
          From: 'whatsapp:+14155238886'
        }
      ]);
    });

    test('refuses a message without a sender, or with a file without a URL', async () => {
      await expect(
        channel.send({ to: '+385911234567', text: 'Hi' })
      ).rejects.toMatchObject({
        code: ErrorCode.MessagingMessageInvalid,
        details: { channel: 'sms', reason: 'sender' }
      });
      await expect(
        channel.send({
          to: '+385911234567',
          from: '+15005550006',
          media: [{ content: 'aGk=' }]
        })
      ).rejects.toMatchObject({
        code: ErrorCode.MessagingMessageInvalid,
        details: { channel: 'sms', reason: 'media' }
      });
      expect(twilio.sent).toEqual([]);

      // Checked the same before a message is queued
      expect(() =>
        channel.validate({ to: '+385911234567', text: 'Hi' })
      ).toThrow(
        expect.objectContaining({ code: ErrorCode.MessagingMessageInvalid })
      );
      expect(
        channel.validate({ to: '+385911234567', from: '+1500', text: 'Hi' })
      ).toBeUndefined();
    });

    test('reports a message Twilio rejects, the number masked', async () => {
      twilio.failure = {
        status: 400,
        body: {
          code: 21211,
          message: "The 'To' number +385911234567 is not a valid phone number",
          status: 400
        }
      };

      const error = await channel
        .send({ to: '+385911234567', from: '+15005550006', text: 'Hi' })
        .catch((e) => e);

      expect(error).toMatchObject({
        code: ErrorCode.MessagingSendFailed,
        details: { channel: 'sms', driver: 'twilio', providerCode: 21211 }
      });
      expect(error.message).toContain('+385*******67');
      expect(error.message).not.toContain('+385911234567');
    });

    test.each([401, 429, 503])(
      'reports Twilio as unavailable on a %s',
      async (status) => {
        twilio.failure = {
          status,
          body: { message: 'Unavailable', status }
        };

        await expect(
          channel.send({ to: '+385911234567', from: '+1500', text: 'Hi' })
        ).rejects.toMatchObject({
          code: ErrorCode.MessagingChannelUnavailable,
          details: { channel: 'sms', driver: 'twilio', providerCode: status }
        });
      }
    );

    test('reports a request that could not be made', async () => {
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('offline'));

      await expect(
        channel.send({ to: '+385911234567', from: '+1500', text: 'Hi' })
      ).rejects.toMatchObject({
        code: ErrorCode.MessagingChannelUnavailable,
        message: expect.stringContaining('offline')
      });
    });
  });
});

testMessageChannelContract(
  'TwilioChannel',
  () => {
    configure({});
    const twilio = new FakeTwilio();
    jest.spyOn(global, 'fetch').mockImplementation(twilio.fetch);
    return Object.assign(new TwilioChannel(config()), { twilio });
  },
  {
    deliver: (driver, message) =>
      driver.twilio.receive({ from: message.from, body: message.text }),
    outbound: { to: '+385911234567', from: '+15005550006', text: 'Hi' }
  }
);
