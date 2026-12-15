import Fastify, { FastifyInstance, FastifyRequest } from 'fastify';
import { configOverrides, TemplateEngine } from '@appweaver/common';
import { define, LocaleService } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import {
  AuthPage,
  AuthPageData,
  AuthPageOptions,
  captchaRenderable,
  recaptchaPageAction,
  requestLocale,
  sendAuthPage,
  translate
} from '../../../security/pages/auth-pages';
import { clearConfigOverrides } from '../../fixtures/pages-fixture';

describe('auth-pages', () => {
  let server: FastifyInstance;

  /** Sends a page from a route of its own, returning its response. */
  const send = async (
    page: AuthPage,
    data: AuthPageData,
    options?: AuthPageOptions
  ) => {
    server = Fastify();
    server.get('/', (_, reply) => sendAuthPage(reply, page, data, options));
    return server.inject({ url: '/' });
  };

  beforeEach(() => {
    resetContext();
    define(new LocaleService(), LocaleService);
  });

  afterEach(async () => {
    await server?.close();
    clearConfigOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('requestLocale', () => {
    test('is the first locale of the Accept-Language header', () => {
      const request = (header?: string) =>
        ({ headers: { 'accept-language': header } }) as FastifyRequest;

      expect(requestLocale(request('de-AT,de;q=0.9,en;q=0.8'))).toBe('de-AT');
      expect(requestLocale(request(' hr ;q=1'))).toBe('hr');
      expect(requestLocale(request(''))).toBeUndefined();
      expect(requestLocale(request())).toBeUndefined();
    });

    test('is the locale of the query before the one of the header', () => {
      const request = (locale: string) =>
        ({
          headers: { 'accept-language': 'en-GB' },
          query: { locale }
        }) as unknown as FastifyRequest;

      expect(requestLocale(request('de'))).toBe('de');
      expect(requestLocale(request('not a locale'))).toBe('en-GB');
    });
  });

  describe('translate', () => {
    test('translates a key of the pages with its parameters', () => {
      expect(translate('auth.signIn.continue', 'en', { provider: 'X' })).toBe(
        'Continue with X'
      );
    });
  });

  describe('recaptchaPageAction', () => {
    test('replaces the hyphens the script of reCAPTCHA refuses', () => {
      expect(recaptchaPageAction('send-reset-password')).toBe(
        'send_reset_password'
      );
      expect(recaptchaPageAction('login')).toBe('login');
    });
  });

  describe('captchaRenderable', () => {
    test('needs the site key of every bot check of a form', () => {
      const both = { recaptchaAction: 'login', turnstileAction: 'login' };

      expect(captchaRenderable({})).toBe(true);
      expect(captchaRenderable(both)).toBe(false);
      configOverrides.SECURITY_RECAPTCHA_SITE_KEY = 'r';
      expect(captchaRenderable({ recaptchaAction: 'login' })).toBe(true);
      expect(captchaRenderable(both)).toBe(false);
      configOverrides.SECURITY_TURNSTILE_SITE_KEY = 't';
      expect(captchaRenderable(both)).toBe(true);
    });
  });

  describe('sendAuthPage', () => {
    test('sends a plain page never cached, framed, nor loading anything of another site', async () => {
      const response = await send('message', {
        title: 'Done & <b>dusted</b>',
        message: 'All "good"'
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers).toMatchObject({
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'content-security-policy':
          "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
          "base-uri 'none'; frame-ancestors 'none'"
      });
      expect(response.body).toContain(
        '<title>Done &amp; &lt;b&gt;dusted&lt;/b&gt;</title>'
      );
      expect(response.body).toContain('<p>All &quot;good&quot;</p>');
      expect(response.body).not.toContain('role="alert"');
    });

    test('sends the error of a page with its status', async () => {
      const response = await send(
        'message',
        { title: 'Failed', error: "It's over" },
        { status: 400 }
      );

      expect(response.statusCode).toBe(400);
      expect(response.body).toContain('<p role="alert">It&#39;s over</p>');
      expect(response.body).toContain('<h1>Failed</h1>');
    });

    test('sends the forms of every page with their state', async () => {
      const form = { action: '/auth/sign-in', state: 'state-1' };
      const hidden = '<input type="hidden" name="state" value="state-1">';

      const signIn = await send('sign-in', {
        ...form,
        providers: [{ name: 'google', label: 'Google', url: '/login?a=1&b=2' }],
        forgotPasswordUrl: '/auth/forgot-password'
      });
      expect(signIn.body).toContain('<h1>Sign in</h1>');
      expect(signIn.body).toContain(
        '<li><a href="/login?a=1&amp;b=2">Continue with Google</a></li>'
      );
      expect(signIn.body).toContain(
        `<p>or</p><form method="post" action="/auth/sign-in">${hidden}`
      );
      expect(signIn.body).toContain(
        '<a href="/auth/forgot-password">Forgot your password?</a>'
      );

      const password = await send('password', form);
      expect(password.body).toContain('Confirm your password');
      expect(password.body).toContain(hidden);

      const twoFactor = await send('two-factor', { ...form, hint: 'Enter it' });
      expect(twoFactor.body).toContain('<p>Enter it</p>');
      expect(twoFactor.body).toContain('<select name="method"></select>');

      const forgot = await send('forgot-password', {
        ...form,
        action: '/auth/forgot-password'
      });
      expect(forgot.body).toContain('<h1>Reset your password</h1>');
      expect(forgot.body).toContain('name="email"');

      const reset = await send('reset-password', form);
      expect(reset.body).toContain('<h1>Choose a new password</h1>');
      expect(reset.body).toContain('name="confirmPassword"');

      const empty = await send('message', {});
      expect(empty.body).toContain('<h1></h1></body>');
      const bare = await send('sign-in', {});
      expect(bare.body).toContain('<h1>Sign in</h1></body>');
      const stateless = await send('two-factor', {});
      expect(stateless.body).toContain('action=""');
    });

    test('renders the template of a page in the locale, with its data', async () => {
      const render = jest.fn(async () => '<p>custom</p>');
      const hasTemplate = jest.fn(
        async (name: string) => name === 'auth/password.html'
      );
      define({ hasTemplate, render }, TemplateEngine);

      const custom = await send(
        'password',
        { action: '/auth/sign-in', state: 's' },
        { locale: 'de' }
      );
      const plain = await send('message', { title: 'Plain' });

      expect(custom.body).toBe('<p>custom</p>');
      expect(hasTemplate).toHaveBeenCalledWith('auth/password.html', 'de');
      expect(render).toHaveBeenCalledWith(
        'auth/password.html',
        { action: '/auth/sign-in', state: 's' },
        { locale: 'de' }
      );
      expect(plain.body).toContain('<h1>Plain</h1>');
    });

    test('writes the bot checks into the form, their scripts allowed by a nonce', async () => {
      configOverrides.SECURITY_RECAPTCHA_SITE_KEY = 'r"</script>';
      configOverrides.SECURITY_TURNSTILE_SITE_KEY = 't"key';

      const response = await send(
        'forgot-password',
        { action: '/auth/forgot-password', state: 's' },
        {
          captcha: {
            recaptchaAction: 'send-reset-password',
            turnstileAction: 'send-reset-password'
          }
        }
      );

      const policy = String(response.headers['content-security-policy']);
      const nonce = /script-src 'nonce-([A-Za-z0-9_-]{22})'/.exec(policy)![1];
      expect(policy).toContain(
        `script-src 'nonce-${nonce}' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/ https://challenges.cloudflare.com`
      );
      expect(policy).toContain(
        'frame-src https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/ https://challenges.cloudflare.com'
      );
      expect(policy).toContain('connect-src https://www.google.com/recaptcha/');
      expect(response.body).toContain(
        '<div class="cf-turnstile" data-sitekey="t&quot;key" data-action="send-reset-password"></div>'
      );
      expect(response.body).toContain(
        `<script src="https://www.google.com/recaptcha/api.js?render=r%22%3C%2Fscript%3E" nonce="${nonce}"></script>`
      );
      expect(response.body).toContain(
        'grecaptcha.execute("r\\"\\u003c/script>",{"action":"send_reset_password"})'
      );
      expect(response.body).toContain(
        '<input type="hidden" name="g-recaptcha-response">'
      );
      expect(response.body.split(`nonce="${nonce}"`)).toHaveLength(4);
    });

    test('allows only the bot check of a form, and none without one', async () => {
      configOverrides.SECURITY_TURNSTILE_SITE_KEY = 'site-key';

      const turnstile = await send(
        'sign-in',
        { action: '/auth/sign-in', state: 's' },
        { captcha: { turnstileAction: 'login' } }
      );
      const policy = String(turnstile.headers['content-security-policy']);

      expect(policy).toContain('frame-src https://challenges.cloudflare.com;');
      expect(policy).not.toContain('google');
      expect(policy).not.toContain('connect-src');
      expect(turnstile.body).not.toContain('grecaptcha');
    });

    test('renders the bot checks without their site keys, never offered so', async () => {
      const response = await send(
        'sign-in',
        { action: '/auth/sign-in', state: 's' },
        { captcha: { recaptchaAction: 'login', turnstileAction: 'login' } }
      );

      expect(response.body).toContain('data-sitekey=""');
      expect(response.body).toContain('api.js?render="');
    });

    test('sends the policy of the config, with the nonce of the page', async () => {
      configOverrides.SECURITY_PAGES_CONTENT_SECURITY_POLICY =
        "default-src 'self'; script-src 'nonce-{nonce}'";

      const response = await send('message', { title: 'Custom' });

      expect(response.headers['content-security-policy']).toMatch(
        /^default-src 'self'; script-src 'nonce-[A-Za-z0-9_-]{22}'$/
      );
    });
  });
});
