import { FastifyReply, FastifyRequest } from 'fastify';
import { configOverrides } from '@appweaver/common';
import {
  browserId,
  isCrossSite,
  sameBrowser,
  verifyPageCaptcha
} from '../../../security/pages/page-security';
import { clearConfigOverrides } from '../../fixtures/pages-fixture';

describe('page-security', () => {
  const request = (headers: Record<string, string> = {}) =>
    ({ headers, ip: '10.0.0.1' }) as unknown as FastifyRequest;
  const reply = () => {
    const header = jest.fn();
    return { reply: { header } as unknown as FastifyReply, header };
  };
  const cookie = 'c'.repeat(43);

  afterEach(() => {
    jest.restoreAllMocks();
    clearConfigOverrides();
  });

  describe('browserId', () => {
    test('sets the cookie of a browser coming without it, bound to the host over HTTPS', () => {
      const plain = reply();
      const id = browserId(request(), plain.reply);

      expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(plain.header).toHaveBeenCalledWith(
        'set-cookie',
        expect.stringMatching(
          /^auth-page=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax$/
        )
      );

      configOverrides.APP_HOSTNAME = 'https://api.test';
      const secure = reply();
      browserId(request({ cookie: `auth-page=${cookie}` }), secure.reply);

      expect(secure.header).toHaveBeenCalledWith(
        'set-cookie',
        expect.stringMatching(
          /^__Host-auth-page=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Secure$/
        )
      );
    });

    test('keeps the cookie of a browser, among its other cookies', () => {
      const { reply: kept, header } = reply();
      const headers = { cookie: `theme=dark; flag; auth-page=${cookie}; a=b` };

      const id = browserId(request(headers), kept);

      expect(header).not.toHaveBeenCalled();
      expect(browserId(request(headers), kept)).toBe(id);
      expect(sameBrowser(request(headers), id)).toBe(true);
    });

    test('replaces a cookie that is not one of the pages', () => {
      const { reply: replaced, header } = reply();

      browserId(request({ cookie: 'auth-page=<script>' }), replaced);

      expect(header).toHaveBeenCalledTimes(1);
    });
  });

  describe('sameBrowser', () => {
    test('accepts only the browser of the identifier', () => {
      const { reply: any } = reply();
      const id = browserId(request({ cookie: `auth-page=${cookie}` }), any);

      expect(sameBrowser(request({ cookie: `auth-page=${cookie}` }), id)).toBe(
        true
      );
      expect(
        sameBrowser(request({ cookie: `auth-page=${'d'.repeat(43)}` }), id)
      ).toBe(false);
      expect(sameBrowser(request(), id)).toBe(false);
      expect(sameBrowser(request({ cookie: `auth-page=${cookie}` }))).toBe(
        false
      );
      expect(
        sameBrowser(request({ cookie: `auth-page=${cookie}` }), 'short')
      ).toBe(false);
    });
  });

  describe('isCrossSite', () => {
    test('tells the requests a browser makes for another site', () => {
      expect(isCrossSite(request())).toBe(false);
      expect(isCrossSite(request({ 'sec-fetch-site': 'same-origin' }))).toBe(
        false
      );
      expect(isCrossSite(request({ 'sec-fetch-site': 'none' }))).toBe(false);
      expect(isCrossSite(request({ 'sec-fetch-site': 'same-site' }))).toBe(
        true
      );
      expect(isCrossSite(request({ 'sec-fetch-site': 'cross-site' }))).toBe(
        true
      );
    });
  });

  describe('verifyPageCaptcha', () => {
    const answer = (body: Record<string, unknown>) =>
      jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => body
      } as Response);

    beforeEach(() => {
      configOverrides.SECURITY_RECAPTCHA_SECRET = 'recaptcha-secret';
      configOverrides.SECURITY_TURNSTILE_SECRET = 'turnstile-secret';
    });

    test('passes a form without bot checks', async () => {
      await expect(verifyPageCaptcha(request(), {}, {})).resolves.toBe('ok');
    });

    test('verifies the tokens of both bot checks, reCAPTCHA for the action of the page', async () => {
      const fetch = answer({ success: false });
      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          score: 0.9,
          action: 'send_reset_password'
        })
      } as Response);
      fetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ success: true, action: 'send-reset-password' })
      } as Response);

      await expect(
        verifyPageCaptcha(
          request(),
          { 'g-recaptcha-response': 'r', 'cf-turnstile-response': 't' },
          {
            recaptchaAction: 'send-reset-password',
            turnstileAction: 'send-reset-password'
          }
        )
      ).resolves.toBe('ok');
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[0][1]!.body as string).toContain(
        'remoteip=10.0.0.1'
      );
    });

    test('fails a form without a token, or with a refused one', async () => {
      await expect(
        verifyPageCaptcha(request(), {}, { recaptchaAction: 'login' })
      ).resolves.toBe('failed');
      await expect(
        verifyPageCaptcha(request(), {}, { turnstileAction: 'login' })
      ).resolves.toBe('failed');

      answer({ success: false });
      await expect(
        verifyPageCaptcha(
          request(),
          { 'cf-turnstile-response': 't' },
          { turnstileAction: 'login' }
        )
      ).resolves.toBe('failed');
    });

    test('is unavailable while a verification endpoint is, and fails on another error', async () => {
      jest.spyOn(global, 'fetch').mockRejectedValue(new Error('offline'));

      await expect(
        verifyPageCaptcha(
          request(),
          { 'g-recaptcha-response': 'r' },
          { recaptchaAction: 'login' }
        )
      ).resolves.toBe('unavailable');
      await expect(
        verifyPageCaptcha(
          request(),
          { 'cf-turnstile-response': 't' },
          { turnstileAction: 'login' }
        )
      ).resolves.toBe('unavailable');

      const broken = {
        headers: {},
        get ip(): string {
          throw new Error('broken');
        }
      } as unknown as FastifyRequest;
      await expect(
        verifyPageCaptcha(
          broken,
          { 'g-recaptcha-response': 'r' },
          { recaptchaAction: 'login' }
        )
      ).rejects.toThrow('broken');
    });
  });
});
