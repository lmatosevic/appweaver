import { createHash } from 'node:crypto';
import {
  AccountError,
  AuthError,
  AuthScope,
  AuthSource,
  configOverrides,
  createLogger,
  ErrorCode,
  MemoryError,
  OneTimeTokenPurpose,
  SecurityStore,
  TemplateEngine
} from '@appweaver/common';
import { define, EmailService, inject, LocaleService } from '@appweaver/core';
import {
  createPageClient,
  PageResponse,
  PageTestClient,
  resetContext
} from '@appweaver/testing';
import {
  registerSignInFlow,
  registerSignInRoutes,
  resetCaptcha,
  resetPasswordOffered,
  SignInFlow,
  signInMethods,
  startSignIn
} from '../../../security/pages/sign-in-flow';
import { Server } from '../../../types/server';
import {
  clearConfigOverrides,
  definePageServices,
  PageServices,
  startPagesServer
} from '../../fixtures/pages-fixture';
import { authUser } from '../../fixtures/server-fixture';

const logger = createLogger('security');

describe('sign-in-flow', () => {
  let server: Server;
  let browser: PageTestClient;
  let sign: (scope: AuthScope, sub?: number) => string;
  let services: PageServices;

  /** Starts a server with the `test` flow, started at `/start` and ending with the JSON of its outcome. */
  const start = async (
    flow: Partial<SignInFlow> = {},
    providers?: AuthSource[]
  ) => {
    const app = await startPagesServer((scope) => {
      registerSignInFlow({
        name: 'test',
        message: (data: { note?: string }) => data.note,
        complete: (_, reply, data, result) => reply.send({ data, result }),
        deny: (_, reply, data, reason) =>
          reply.code(403).send({ data, reason }),
        ...flow
      });
      registerSignInRoutes(scope);
      scope.get('/start', (request, reply) =>
        startSignIn(request, reply, 'test', { note: 'Sign in to test' })
      );
      scope.get('/unknown', (request, reply) =>
        startSignIn(request, reply, 'unknown', {})
      );
    }, providers);
    ({ server, browser, sign } = app);
    return app;
  };

  /** Goes to the provider and back to the callback, with the query the provider login adds. */
  const callbackOf = async (query = '', client = browser) => {
    const page = await client.get('/start');
    const href = /href="([^"]+)"/.exec(page.body)![1].replaceAll('&amp;', '&');
    const callback = new URL(
      new URL(href, 'http://api.test').searchParams.get('redirectToUrl')!
    );
    return client.get(
      `${callback.pathname}${callback.search}&token=ott${query}`
    );
  };

  const tokensOf = (scope: AuthScope) => ({ accessToken: sign(scope) });

  const expectExpired = (response: PageResponse) => {
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('The page expired or was already used.');
  };

  beforeEach(() => {
    resetContext();
    services = definePageServices();
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await server?.close();
    clearConfigOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('signInMethods', () => {
    test('offers the enabled providers of a flow, and its password form', async () => {
      await start({ providers: ['GitHub'], password: true }, [
        AuthSource.OAuth2Google,
        AuthSource.OAuth2Github
      ]);

      expect(signInMethods(server, 'test')).toEqual({
        providers: ['github'],
        password: true
      });
      expect(signInMethods(server, 'unknown')).toEqual({
        providers: [],
        password: false
      });
    });

    test('offers every enabled provider by default, without the password form', async () => {
      await start({}, [AuthSource.OAuth2Google, AuthSource.OAuth2Github]);

      expect(signInMethods(server, 'test')).toEqual({
        providers: ['google', 'github'],
        password: false
      });
    });
  });

  describe('registerSignInFlow', () => {
    test('warns of a password form the login cannot offer', async () => {
      await start({ password: true, forms: false });

      expect(logger.warn).toHaveBeenCalledWith(
        { flow: 'test' },
        expect.stringContaining('The password form of the sign-in is left out')
      );
      expect(signInMethods(server, 'test').password).toBe(false);
    });
  });

  describe('startSignIn', () => {
    test('asks the user to sign in with a provider, on a page never framed nor cached', async () => {
      await start({}, [AuthSource.OAuth2Google, AuthSource.OAuth2Github]);

      const page = await browser.get('/start');

      expect(page.statusCode).toBe(200);
      expect(page.headers).toMatchObject({
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer'
      });
      expect(page.headers['content-security-policy']).toContain(
        "frame-ancestors 'none'"
      );
      expect(page.body).toContain('<p>Sign in to test</p>');
      expect(page.body).toContain('/auth/login/google?redirectToUrl=');
      expect(page.body).toContain('Continue with Google</a>');
      expect(page.body).toContain('Continue with GitHub</a>');
      expect(page.body).not.toContain('name="password"');
    });

    test('keeps the locale of the query through the steps of a sign-in', async () => {
      configOverrides.SECURITY_PAGES_ENABLED = true;
      define({} as never, EmailService);
      await start({ password: true });
      inject(LocaleService).addTranslations('de', {
        auth: {
          signIn: { title: 'Anmelden', invalid: 'Ungültig' },
          twoFactor: { title: 'Zwei Faktoren' }
        }
      });
      const english = { 'accept-language': 'en' };

      const page = await browser.get('/start?locale=de', english);
      expect(page.body).toContain('<h1>Anmelden</h1>');
      expect(page.body).toContain('action="/auth/sign-in?locale=de"');
      expect(page.body).toContain('href="/auth/forgot-password?locale=de"');
      expect(page.body).toContain(
        encodeURIComponent(
          'http://api.test/auth/sign-in/callback?locale=de&request='
        )
      );

      services.authService.login.mockRejectedValueOnce(
        new AuthError(ErrorCode.AuthInvalidCredentials, 'Invalid')
      );
      const wrong = await browser.submit(page, {}, english);
      expect(wrong.body).toContain('Ungültig');
      expect(wrong.body).toContain('action="/auth/sign-in?locale=de"');

      services.authService.login.mockResolvedValueOnce(
        tokensOf(AuthScope.TwoFactor)
      );
      const code = await browser.submit(wrong, {}, english);
      expect(code.body).toContain('<h1>Zwei Faktoren</h1>');
      expect(code.body).toContain('action="/auth/sign-in?locale=de"');
      expect(services.twoFactorService.sendChallenge).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ locale: 'de' })
      );

      // An expired form too
      const expired = await browser.submit(wrong, {}, english);
      expect(expired.statusCode).toBe(400);
      expect((await browser.get('/start?locale=nope', english)).body).toContain(
        '<h1>Sign in</h1>'
      );
    });

    test('binds the page to the browser with a cookie, set once', async () => {
      await start();

      const first = await browser.get('/start');
      const second = await browser.get('/start');

      expect(first.headers['set-cookie']).toMatch(
        /^auth-page=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax$/
      );
      expect(second.headers['set-cookie']).toBeUndefined();
    });

    test('names a provider without a translation by its name', async () => {
      await start();
      jest
        .spyOn(LocaleService.prototype, 'hasTranslation')
        .mockReturnValue(false);

      expect((await browser.get('/start')).body).toContain(
        'Continue with google</a>'
      );
    });

    test('offers the password form alone without providers', async () => {
      await start({ password: true }, []);

      const page = await browser.get('/start');

      expect(page.statusCode).toBe(200);
      expect(page.body).not.toContain('Continue with');
      expect(page.body).not.toContain('<p>or</p>');
      expect(page.body).toContain('name="password"');
      expect(page.body).not.toContain('Forgot your password?');
    });

    test('is unavailable without a way to sign in, or for an unknown flow', async () => {
      await start({}, []);

      for (const url of ['/start', '/unknown']) {
        const page = await browser.get(url);
        expect(page.statusCode).toBe(503);
        expect(page.body).toContain('This is unavailable at the moment.');
      }
      expect(logger.warn).toHaveBeenCalledWith(
        { flow: 'test' },
        expect.stringContaining('No OAuth2 provider')
      );
    });

    test('renders the template of a page when the application has one', async () => {
      const render = jest.fn(
        async (_: string, data: any) => `custom ${data.message}`
      );
      define(
        {
          hasTemplate: async (name: string) => name === 'auth/sign-in.html',
          render
        },
        TemplateEngine
      );
      await start();

      const page = await browser.get('/start', {
        'accept-language': 'de-AT,de;q=0.9'
      });

      expect(page.body).toBe('custom Sign in to test');
      expect(render).toHaveBeenCalledWith(
        'auth/sign-in.html',
        expect.objectContaining({
          providers: [
            expect.objectContaining({ name: 'google', label: 'Google' })
          ]
        }),
        { locale: 'de-AT' }
      );
    });
  });

  describe('registerSignInRoutes', () => {
    test('registers the routes once, failing the forms while the rate limiter fails', async () => {
      const routes: { url: string; method: unknown; config?: any }[] = [];
      const app = await startPagesServer((scope) => {
        scope.addHook('onRoute', (route) => {
          routes.push(route);
        });
        registerSignInRoutes(scope);
        registerSignInRoutes(scope);
      });
      server = app.server;

      const forms = routes.filter((route) => route.url === '/auth/sign-in');
      expect(forms).toHaveLength(1);
      expect(forms[0].config).toEqual({
        compress: false,
        rateLimit: { max: 12, secure: true }
      });
    });

    test('signs a user in back from a provider', async () => {
      await start();
      services.authService.exchangeToken.mockResolvedValue(
        tokensOf(AuthScope.Auth)
      );

      const back = await callbackOf();

      expect(services.authService.exchangeToken).toHaveBeenCalledWith('ott');
      expect(back.statusCode).toBe(200);
      expect(JSON.parse(back.body)).toEqual({
        data: { note: 'Sign in to test' },
        result: {
          authUserId: 1,
          authSource: AuthSource.OAuth2Google,
          scope: AuthScope.Auth,
          twoFactorVerified: false
        }
      });
    });

    test('ends the sign-in of a user who has to enrol a 2FA method with their scope', async () => {
      await start();
      services.authService.exchangeToken.mockResolvedValue(
        tokensOf(AuthScope.Enroll)
      );

      expect(JSON.parse((await callbackOf()).body).result.scope).toBe(
        AuthScope.Enroll
      );
    });

    test('denies a failed sign-in', async () => {
      await start();

      services.authService.exchangeToken.mockRejectedValueOnce(
        new AuthError(ErrorCode.AuthUnauthorized, 'Disabled')
      );
      const denied = await callbackOf();
      expect(denied.statusCode).toBe(403);
      expect(JSON.parse(denied.body).reason).toBe('Disabled');

      services.authService.exchangeToken.mockRejectedValueOnce(
        new Error('down')
      );
      expect(JSON.parse((await callbackOf()).body).reason).toBe(
        'The sign-in failed'
      );
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    test('rejects an unknown or used request and form state', async () => {
      expect.hasAssertions();
      await start();

      expectExpired(
        await browser.get('/auth/sign-in/callback?request=unknown')
      );
      expectExpired(await browser.get('/auth/sign-in/callback'));
      expectExpired(
        await browser.post('/auth/sign-in', { state: 'unknown', code: '1' })
      );
      expectExpired(await browser.post('/auth/sign-in', {}));
    });

    test('rejects the callback and the forms of another browser, or of another site', async () => {
      await start({ password: true });
      services.authService.exchangeToken.mockResolvedValue(
        tokensOf(AuthScope.Auth)
      );
      const other = createPageClient((request) => server.inject(request));

      // The link of the callback opened in a browser that did not start the sign-in
      const page = await browser.get('/start');
      const href = /href="([^"]+)"/
        .exec(page.body)![1]
        .replaceAll('&amp;', '&');
      const callback = new URL(
        new URL(href, 'http://api.test').searchParams.get('redirectToUrl')!
      );
      expectExpired(
        await other.get(`${callback.pathname}${callback.search}&token=ott`)
      );
      expect(services.authService.exchangeToken).not.toHaveBeenCalled();

      // The form of a page posted without the cookie of its browser, then from another site
      expectExpired(
        await other.post('/auth/sign-in', {
          state: browser.stateOf(page)!,
          username: 'user@test.com',
          password: 'secret'
        })
      );
      const next = await browser.get('/start');
      expectExpired(
        await browser.submit(
          next,
          { username: 'user@test.com', password: 'secret' },
          { 'sec-fetch-site': 'cross-site' }
        )
      );
      expect(services.authService.login).not.toHaveBeenCalled();
    });

    test('rejects the state and the request of a flow that is gone', async () => {
      expect.hasAssertions();
      await start({ password: true });
      const page = await browser.get('/start');
      const cookie = String(page.headers['set-cookie']).split(/[=;]/)[1];
      const gone = {
        flow: 'gone',
        data: {},
        browser: createHash('sha256').update(cookie).digest('base64url')
      };
      const store = inject(SecurityStore);

      const state = await store.generateOneTimeToken(
        OneTimeTokenPurpose.AuthPageForm,
        { ...gone, step: 'login' },
        60000
      );
      expectExpired(await browser.post('/auth/sign-in', { state }));
      const request = await store.generateOneTimeToken(
        OneTimeTokenPurpose.SignInRequest,
        gone,
        60000
      );
      expectExpired(
        await browser.get(`/auth/sign-in/callback?request=${request}`)
      );
    });

    test('asks for the password of an account to link, its state used once', async () => {
      await start();

      const page = await callbackOf('&passwordRequired=true');
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('Confirm your password');
      expect(services.authService.exchangeToken).not.toHaveBeenCalled();

      services.authService.exchangeToken.mockResolvedValueOnce(
        tokensOf(AuthScope.Auth)
      );
      const back = await browser.submit(page, { password: 'secret' });

      expect(services.authService.exchangeToken).toHaveBeenCalledWith(
        'ott',
        'secret'
      );
      expect(JSON.parse(back.body).result.authUserId).toBe(1);
      expectExpired(await browser.submit(page, { password: 'secret' }));
    });

    test('denies a wrong password of an account to link, to start again', async () => {
      await start();
      const page = await callbackOf('&passwordRequired=true');
      services.authService.exchangeToken.mockRejectedValueOnce(
        new AuthError(ErrorCode.AuthInvalidCredentials, 'Wrong password')
      );

      const denied = await browser.submit(page, {});

      expect(services.authService.exchangeToken).toHaveBeenCalledWith(
        'ott',
        ''
      );
      expect(JSON.parse(denied.body).reason).toBe('Wrong password');
    });

    test('asks for the 2FA code of a user who must pass it, then ends the sign-in', async () => {
      await start();
      services.authService.exchangeToken.mockResolvedValueOnce(
        tokensOf(AuthScope.TwoFactor)
      );

      const page = await callbackOf();
      expect(page.body).toContain('Enter the code we sent to u***@test.com.');
      expect(page.body).toContain(
        '<option value="Email" selected>Email</option>'
      );
      expect(page.body).toContain(
        '<option value="Recovery">Recovery code</option>'
      );
      expect(services.twoFactorService.sendChallenge).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 }),
        {
          method: undefined,
          authSource: AuthSource.OAuth2Google,
          locale: undefined
        }
      );

      services.twoFactorService.verifyChallenge.mockRejectedValueOnce(
        new AccountError(
          ErrorCode.AccountTwoFactorCodeInvalid,
          'Invalid code',
          {
            attemptsLeft: 4
          }
        )
      );
      const retry = await browser.submit(page, { action: 'verify' });
      expect(retry.body).toContain('The code is not valid, try again.');
      expect(
        services.twoFactorService.verifyChallenge
      ).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 1 }),
        'challenge-Email',
        ''
      );

      services.authService.exchangeToken.mockResolvedValueOnce(
        tokensOf(AuthScope.Auth)
      );
      const back = await browser.submit(retry, {
        action: 'verify',
        code: '123456'
      });
      expect(
        services.twoFactorService.verifyChallenge
      ).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: 1 }),
        'challenge-Email',
        '123456'
      );
      expect(services.authService.exchangeToken).toHaveBeenLastCalledWith(
        'two-factor-token'
      );
      expect(JSON.parse(back.body).result).toMatchObject({
        scope: AuthScope.Auth,
        twoFactorVerified: true
      });
    });

    test('asks for the 2FA code after the password', async () => {
      await start();
      const page = await callbackOf('&passwordRequired=true');
      services.authService.exchangeToken.mockResolvedValueOnce(
        tokensOf(AuthScope.TwoFactor)
      );

      const next = await browser.submit(page, { password: 'secret' });

      expect(next.body).toContain('Two-factor authentication');
    });

    test('sends a new code or switches the 2FA method', async () => {
      await start();
      services.authService.exchangeToken.mockResolvedValueOnce(
        tokensOf(AuthScope.TwoFactor)
      );
      const page = await callbackOf();

      const app = await browser.submit(page, {
        action: 'resend',
        method: 'Totp'
      });
      expect(app.body).toContain('Enter the code of your authenticator app.');
      const recovery = await browser.submit(app, {
        action: 'resend',
        method: 'Recovery'
      });
      expect(recovery.body).toContain('Enter one of your recovery codes.');

      services.twoFactorService.sendChallenge.mockRejectedValueOnce(
        new AccountError(
          ErrorCode.AccountTwoFactorMethodNotEnabled,
          'Not enabled',
          { enabledMethods: ['Email'] }
        )
      );
      const refused = await browser.submit(recovery, {
        action: 'resend',
        method: 'Sms'
      });
      expect(refused.body).toContain(
        'This method is not available to you, choose another one.'
      );
      expect(refused.body).toContain(
        '<option value="Recovery" selected>Recovery code</option>'
      );
    });

    test('denies after too many wrong codes, for a disabled user, and fails on another error', async () => {
      await start();
      services.authService.exchangeToken.mockResolvedValue(
        tokensOf(AuthScope.TwoFactor)
      );

      services.twoFactorService.verifyChallenge.mockRejectedValueOnce(
        new AccountError(
          ErrorCode.AccountTwoFactorTooManyAttempts,
          'Too many',
          {
            maxAttempts: 5
          }
        )
      );
      const tooMany = await browser.submit(await callbackOf(), { code: '1' });
      expect(JSON.parse(tooMany.body).reason).toBe('Too many');

      const other = await callbackOf();
      services.authService.findById.mockResolvedValueOnce(
        authUser({ enabled: false })
      );
      const disabled = await browser.submit(other, { code: '1' });
      expect(JSON.parse(disabled.body).reason).toBe(
        'The user does not exist or is disabled'
      );

      services.twoFactorService.verifyChallenge.mockRejectedValueOnce(
        new Error('down')
      );
      const failed = await browser.submit(await callbackOf(), { code: '1' });
      expect(failed.statusCode).toBe(500);
    });

    test('denies a user whose first 2FA code cannot be sent, and fails on another error', async () => {
      await start();
      services.authService.exchangeToken.mockResolvedValue(
        tokensOf(AuthScope.TwoFactor)
      );

      services.twoFactorService.sendChallenge.mockRejectedValueOnce(
        new AccountError(
          ErrorCode.AccountTwoFactorTooManyAttempts,
          'Too many codes',
          { maxAttempts: 5 }
        )
      );
      const denied = await callbackOf();
      expect(JSON.parse(denied.body).reason).toBe('Too many codes');

      services.twoFactorService.sendChallenge.mockRejectedValueOnce(
        new Error('down')
      );
      expect((await callbackOf()).statusCode).toBe(500);
    });

    test('denies the users the forms would ask, without the forms', async () => {
      await start({ forms: false });

      services.authService.exchangeToken.mockRejectedValueOnce(
        new AuthError(ErrorCode.AuthPasswordRequired, 'Password required')
      );
      const password = await callbackOf('&passwordRequired=true');
      expect(services.authService.exchangeToken).toHaveBeenCalledWith('ott');
      expect(JSON.parse(password.body).reason).toBe('Password required');

      services.authService.exchangeToken.mockResolvedValueOnce(
        tokensOf(AuthScope.TwoFactor)
      );
      expect(JSON.parse((await callbackOf()).body).reason).toBe(
        'The user must pass the two-factor authentication'
      );
      expect(services.twoFactorService.sendChallenge).not.toHaveBeenCalled();
    });

    test('signs a user in with the password form beside the providers', async () => {
      await start({ password: true });

      const page = await browser.get('/start');
      expect(page.body).toContain('Continue with Google</a>');
      expect(page.body).toContain('<p>or</p>');
      expect(page.body).toContain('name="username" autocomplete="username"');

      services.authService.login.mockResolvedValueOnce(
        tokensOf(AuthScope.Auth)
      );
      const back = await browser.submit(page, {
        username: 'user@test.com',
        password: 'secret'
      });

      expect(services.authService.login).toHaveBeenCalledWith(
        'user@test.com',
        'secret'
      );
      expect(JSON.parse(back.body).result.twoFactorVerified).toBe(false);
      // The state of a form is used once
      expectExpired(await browser.submit(page, { password: 'secret' }));
    });

    test('shows the password form again on a wrong password, up to the limit of the logins', async () => {
      const now = Date.now();
      jest.spyOn(Date, 'now').mockReturnValue(now - (now % 60000) + 30000);
      await start({ password: true });
      services.authService.login.mockRejectedValue(
        new AuthError(ErrorCode.AuthInvalidCredentials, 'Invalid')
      );

      let page = await browser.get('/start');
      for (let i = 0; i < 12; i++) {
        page = await browser.submit(page, {});
        expect(page.statusCode).toBe(401);
        expect(page.body).toContain('The email or the password is not valid.');
        expect(page.body).toContain('Sign in to test');
      }
      const limited = await browser.submit(page, {
        username: 'user@test.com',
        password: 'wrong'
      });

      expect(limited.statusCode).toBe(429);
      expect(limited.headers['retry-after']).toBe('30');
      expect(limited.body).toContain('Too many sign-in attempts.');
      expect(services.authService.login).toHaveBeenCalledTimes(12);
    });

    test('asks for the 2FA code after a password sign-in, or denies a refused user', async () => {
      await start({ password: true });
      const credentials = { username: 'user@test.com', password: 'secret' };

      services.authService.login.mockResolvedValueOnce(
        tokensOf(AuthScope.TwoFactor)
      );
      const next = await browser.submit(
        await browser.get('/start'),
        credentials
      );
      expect(next.body).toContain('Two-factor authentication');

      services.authService.login.mockRejectedValueOnce(
        new AuthError(ErrorCode.AuthPasswordDisabled, 'No password')
      );
      const denied = await browser.submit(
        await browser.get('/start'),
        credentials
      );
      expect(JSON.parse(denied.body).reason).toBe('No password');

      services.authService.login.mockRejectedValueOnce(new Error('down'));
      const failed = await browser.submit(
        await browser.get('/start'),
        credentials
      );
      expect(failed.statusCode).toBe(500);
    });

    test('shows the password form again while the store of the sign-ins fails', async () => {
      await start({ password: true });
      services.authService.login.mockRejectedValueOnce(
        new MemoryError(ErrorCode.MemoryUnavailable, 'Unavailable')
      );

      const page = await browser.submit(await browser.get('/start'), {});

      expect(page.statusCode).toBe(503);
      expect(page.headers['retry-after']).toBeUndefined();
      expect(page.body).toContain('The sign-in is unavailable at the moment.');
    });

    test('refuses the password form of a flow that offers it no more', async () => {
      expect.hasAssertions();
      await start({ password: true });
      const page = await browser.get('/start');
      registerSignInFlow({
        name: 'test',
        complete: jest.fn(),
        deny: jest.fn()
      });

      expectExpired(await browser.submit(page, {}));
    });
  });

  describe('bot checks', () => {
    const verified = (body: Record<string, unknown>, ok = true) =>
      jest.spyOn(global, 'fetch').mockResolvedValue({
        ok,
        statusText: 'Bad Gateway',
        json: async () => body
      } as Response);

    beforeEach(() => {
      configOverrides.SECURITY_TURNSTILE_ENABLED = true;
      configOverrides.SECURITY_TURNSTILE_SECRET = 'secret';
      configOverrides.SECURITY_TURNSTILE_AUTH_ROUTES = ['login'];
    });

    test('leaves the password form out while the login requires a bot check without a site key', async () => {
      await start({ password: true });

      const page = await browser.get('/start');

      expect(page.body).toContain('Continue with Google</a>');
      expect(page.body).not.toContain('name="password"');
      expect(logger.warn).toHaveBeenCalledWith(
        { flow: 'test' },
        expect.stringContaining('site key')
      );
    });

    test('shows the bot check of the login on the password form, and verifies its token', async () => {
      configOverrides.SECURITY_TURNSTILE_SITE_KEY = 'site-key';
      await start({ password: true });
      const fetch = verified({ success: true, action: 'login' });
      services.authService.login.mockResolvedValue(tokensOf(AuthScope.Auth));

      const page = await browser.get('/start');
      expect(page.body).toContain(
        '<div class="cf-turnstile" data-sitekey="site-key" data-action="login"></div>'
      );
      expect(page.headers['content-security-policy']).toContain(
        'frame-src https://challenges.cloudflare.com'
      );

      const back = await browser.submit(page, {
        username: 'user@test.com',
        password: 'secret',
        'cf-turnstile-response': 'captcha-token'
      });

      expect(JSON.parse(back.body).result.authUserId).toBe(1);
      expect(fetch.mock.calls[0][1]!.body as string).toContain(
        'response=captcha-token'
      );
    });

    test('shows the password form again when the bot check fails or is unavailable', async () => {
      configOverrides.SECURITY_TURNSTILE_SITE_KEY = 'site-key';
      await start({ password: true });

      const missing = await browser.submit(await browser.get('/start'), {});
      expect(missing.statusCode).toBe(400);
      expect(missing.body).toContain(
        'We could not verify that you are not a robot.'
      );

      verified({}, false);
      const unavailable = await browser.submit(missing, {
        'cf-turnstile-response': 'captcha-token'
      });
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.body).toContain(
        'The sign-in is unavailable at the moment.'
      );
      expect(services.authService.login).not.toHaveBeenCalled();
    });
  });

  describe('resetPasswordOffered', () => {
    test('offers the password reset with the pages, the reset, a mailer and the site keys', () => {
      expect(resetPasswordOffered()).toBe(false);
      configOverrides.SECURITY_PAGES_ENABLED = true;
      expect(resetPasswordOffered()).toBe(false);
      define({} as never, EmailService);
      expect(resetPasswordOffered()).toBe(true);

      configOverrides.SECURITY_RECAPTCHA_ENABLED = true;
      expect(resetPasswordOffered()).toBe(false);
      configOverrides.SECURITY_RECAPTCHA_SITE_KEY = 'site-key';
      expect(resetPasswordOffered()).toBe(true);

      configOverrides.SECURITY_ACCOUNT_RESET_PASSWORD_ENABLED = false;
      expect(resetPasswordOffered()).toBe(false);
    });

    test('links the page asking for a reset from the password form', async () => {
      configOverrides.SECURITY_PAGES_ENABLED = true;
      define({} as never, EmailService);
      await start({ password: true });

      expect((await browser.get('/start')).body).toContain(
        '<a href="/auth/forgot-password">Forgot your password?</a>'
      );
    });
  });

  describe('resetCaptcha', () => {
    test('requires every enabled bot check for the action', () => {
      expect(resetCaptcha('reset-password')).toEqual({});
      configOverrides.SECURITY_RECAPTCHA_ENABLED = true;
      configOverrides.SECURITY_TURNSTILE_ENABLED = true;

      expect(resetCaptcha('reset-password')).toEqual({
        recaptchaAction: 'reset-password',
        turnstileAction: 'reset-password'
      });
    });
  });
});
