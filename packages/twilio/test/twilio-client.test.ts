import { configOverrides } from '@appweaver/common';
import {
  createTwilioClient,
  isTwilioRestError,
  twilioApiUrl,
  twilioAuthorization,
  twilioStatus
} from '../twilio-client';

const account = { accountSid: 'AC123', authToken: 'token' };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

describe('twilio-client', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(json(200, {}));
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('createTwilioClient', () => {
    test('sends a request of the SDK with fetch, as the account', async () => {
      fetchMock.mockResolvedValue(json(200, { sid: 'SM1' }));

      const response = await createTwilioClient(account).request({
        method: 'get',
        uri: 'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages/SM1.json'
      });

      expect(response).toMatchObject({ statusCode: 200, body: { sid: 'SM1' } });
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages/SM1.json'
      );
      expect(init.method).toBe('GET');
      expect(init.body).toBeUndefined();
      expect(init.headers.Authorization).toBe(twilioAuthorization(account));
    });

    test('sends the parameters as text: lists repeated, dates in ISO 8601, objects as JSON', async () => {
      await createTwilioClient(account).request({
        method: 'post',
        uri: 'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json',
        params: { PageSize: 2, Missing: undefined },
        data: {
          To: '+385911234567',
          MediaUrl: ['https://a.example/1.png', 'https://a.example/2.png'],
          SendAt: new Date('2026-01-02T03:04:05.000Z'),
          ContentVariables: { 1: 'Ana' },
          ScheduleType: null,
          SmartEncoded: true
        }
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        'https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json?PageSize=2'
      );
      expect([...(init.body as URLSearchParams).entries()]).toEqual([
        ['To', '+385911234567'],
        ['MediaUrl', 'https://a.example/1.png'],
        ['MediaUrl', 'https://a.example/2.png'],
        ['SendAt', '2026-01-02T03:04:05.000Z'],
        ['ContentVariables', '{"1":"Ana"}'],
        ['SmartEncoded', 'true']
      ]);
    });

    test('answers a body that is not JSON by its status', async () => {
      const client = createTwilioClient(account);
      const uri = 'https://api.twilio.com/2010-04-01/Accounts/AC123.json';

      fetchMock.mockResolvedValueOnce(
        new Response('accepted', { status: 201 })
      );
      await expect(
        client.request({ method: 'post', uri })
      ).resolves.toMatchObject({ statusCode: 201, body: {} });

      fetchMock.mockResolvedValueOnce(
        new Response('<html>', { status: 502, statusText: 'Bad Gateway' })
      );
      await expect(
        client.request({ method: 'post', uri })
      ).resolves.toMatchObject({
        statusCode: 502,
        body: { message: 'Bad Gateway' }
      });
    });
  });

  describe('isTwilioRestError', () => {
    test('tells an answer of the API from a failed request', () => {
      expect(
        isTwilioRestError(
          Object.assign(new Error('Not found'), { status: 404 })
        )
      ).toBe(true);
      expect(isTwilioRestError(new Error('fetch failed'))).toBe(false);
      expect(isTwilioRestError({ status: 404 })).toBe(false);
    });
  });

  describe('twilioAuthorization', () => {
    test('returns the basic credentials of the account', () => {
      expect(twilioAuthorization(account)).toBe(
        `Basic ${Buffer.from('AC123:token').toString('base64')}`
      );
    });
  });

  describe('twilioApiUrl', () => {
    test('moves a URL of the API to the configured one', () => {
      expect(twilioApiUrl('https://api.twilio.com/2010-04-01/A.json')).toBe(
        'https://api.twilio.com/2010-04-01/A.json'
      );

      configOverrides.SMS_TWILIO_API_URL = 'http://localhost:4010/';

      expect(twilioApiUrl('https://api.twilio.com/2010-04-01/A.json')).toBe(
        'http://localhost:4010/2010-04-01/A.json'
      );
      expect(twilioApiUrl('https://media.twiliocdn.com/file')).toBe(
        'https://media.twiliocdn.com/file'
      );
    });
  });

  describe('twilioStatus', () => {
    test('reports the platform up, or down during a major outage', async () => {
      fetchMock.mockResolvedValueOnce(json(200, {}));
      await expect(twilioStatus()).resolves.toEqual({ success: true });

      fetchMock.mockResolvedValueOnce(
        json(200, { status: { indicator: 'minor', description: 'Delays' } })
      );
      await expect(twilioStatus()).resolves.toEqual({ success: true });

      fetchMock.mockResolvedValueOnce(
        json(200, { status: { indicator: 'major', description: 'Outage' } })
      );
      await expect(twilioStatus()).resolves.toEqual({
        success: false,
        message: 'Outage'
      });

      fetchMock.mockResolvedValueOnce(
        json(200, { status: { indicator: 'critical' } })
      );
      await expect(twilioStatus()).resolves.toEqual({
        success: false,
        message: 'critical'
      });
    });

    test('reports a status page that cannot be read', async () => {
      fetchMock.mockResolvedValueOnce(
        new Response('', { status: 503, statusText: 'Service Unavailable' })
      );
      await expect(twilioStatus()).resolves.toEqual({
        success: false,
        message: 'Twilio status unavailable: Service Unavailable'
      });

      fetchMock.mockRejectedValueOnce(new Error('offline'));
      await expect(twilioStatus()).resolves.toEqual({
        success: false,
        message: 'offline'
      });
    });
  });
});
