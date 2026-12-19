import {
  AuthError,
  AuthScope,
  AuthSource,
  configOverrides,
  createLogger,
  ErrorCode,
  MailerError,
  OneTimeTokenPurpose,
  SecurityStore
} from '@appweaver/common';
import { define, EmailService, inject } from '@appweaver/core';
import { PageResponse, PageTestClient, resetContext } from '@appweaver/testing';
import {
  authPageRoutes,
  sendEmailVerified
} from '../../../security/pages/auth-page-routes';
import { registerSignInRoutes } from '../../../security/pages/sign-in-flow';
import { Server } from '../../../types/server';
import {
  clearConfigOverrides,
  definePageServices,
  PageServices,
  startPagesServer
} from '../../fixtures/pages-fixture';

const logger = createLogger('security');
const done = 'http://app.test/done';
const signInUrl = `/auth/sign-in?redirectToUrl=${encodeURIComponent(done)}`;

describe('auth-page-routes', () => {
  let server: Server;
  let browser: PageTestClient;
  let sign: (scope: AuthScope, sub?: number) => string;
  let services: PageServices;

  const start = async (providers?: AuthSource[]) => {
    const app = await startPagesServer((scope) => {
      authPageRoutes(scope);
      scope.get('/verified/:result', (request, reply) =>
        sendEmailVerified(
          request,
          reply,
          (request.params as { result: string }).result === 'ok'
        )
      );
    }, providers);
    ({ server, browser, sign } = app);
  };

  const credentials = { username: 'user@test.com', password: 'secret' };

  const expectExpired = (response: PageResponse) => {
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('The page expired or was already used.');
  };

  beforeEach(() => {
    resetContext();
    services = definePageServices();
    configOverrides.SECURITY_PAGES_ENABLED = true;
    configOverrides.SECURITY_ALLOWED_REDIRECT_HOSTS = ['app.test'];
    define({} as never, EmailService);
    jest.spyOn(logger, 'warn').mockImplementation();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await server?.close();
    clearConfigOverrides();
  });

  afterAll(() => {
    resetContext();
  });

  describe('authPageRoutes', () => {
    test('parses its forms when another scope registered the routes of the sign-in', async () => {
      const app = await startPagesServer((scope) => {
        scope.register(async (other: Server) => registerSignInRoutes(other));
        scope.register(async (pages: Server) => authPageRoutes(pages));
      });
      ({ server, browser } = app);

      const sent = await browser.submit(
        await browser.get('/auth/forgot-password'),
        { email: 'user@test.com' }
      );

      expect(sent.statusCode).toBe(200);
      expect(services.accountService.sendResetPassword).toHaveBeenCalledTimes(
        1
      );
    });

    test('signs a user in with the password, redirecting with a token of the exchange', async () => {
      await start();
      services.authService.login.mockResolvedValue({
        accessToken: sign(AuthScope.Auth)
      });

      const page = await browser.get(signInUrl);
      expect(page.statusCode).toBe(200);
      expect(page.body).toContain('Continue with Google</a>');
      expect(page.body).toContain('name="password"');
      expect(page.body).toContain('Forgot your password?');
      const back = await browser.submit(page, credentials);

      expect(back.statusCode).toBe(302);
      const location = new URL(back.headers.location as string);
      expect(location.origin + location.pathname).toBe(done);
      await expect(
        inject(SecurityStore).useOneTimeToken(
          location.searchParams.get('token')!,
          OneTimeTokenPurpose.Authentication
        )
      ).resolves.toEqual({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        email: 'user@test.com'
      });
    });

    test('issues a token without an email address for a user removed since the sign-in', async () => {
      await start();
      services.authService.login.mockResolvedValue({
        accessToken: sign(AuthScope.Auth)
      });
      services.authService.findById.mockResolvedValue(null);

      const back = await browser.submit(
        await browser.get(signInUrl),
        credentials
      );

      const location = new URL(back.headers.location as string);
      await expect(
        inject(SecurityStore).useOneTimeToken(
          location.searchParams.get('token')!,
          OneTimeTokenPurpose.Authentication
        )
      ).resolves.toEqual({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google
      });
    });

    test('keeps the query of the redirect URL, the PKCE challenge and a passed 2FA with the token', async () => {
      await start();
      const challenge = 'c'.repeat(43);
      services.authService.login.mockResolvedValue({
        accessToken: sign(AuthScope.TwoFactor)
      });
      services.authService.exchangeToken.mockResolvedValue({
        accessToken: sign(AuthScope.Auth)
      });

      const page = await browser.get(
        `/auth/sign-in?redirectToUrl=${encodeURIComponent(`${done}?from=app`)}&codeChallenge=${challenge}`
      );
      const twoFactor = await browser.submit(page, credentials);
      const back = await browser.submit(twoFactor, { code: '123456' });

      const location = new URL(back.headers.location as string);
      expect(location.searchParams.get('from')).toBe('app');
      await expect(
        inject(SecurityStore).useOneTimeToken(
          location.searchParams.get('token')!,
          OneTimeTokenPurpose.Authentication
        )
      ).resolves.toEqual({
        authUserId: 1,
        authSource: AuthSource.OAuth2Google,
        email: 'user@test.com',
        twoFactorVerified: true,
        codeChallenge: challenge
      });
    });

    test('refuses a redirect URL of another host, or a challenge that is not S256', async () => {
      await start();

      for (const url of [
        '/auth/sign-in',
        '/auth/sign-in?redirectToUrl=https://evil.test/done',
        `${signInUrl}&codeChallenge=plain`
      ]) {
        const page = await browser.get(url);
        expect(page.statusCode).toBe(400);
        expect(page.body).toContain('The link of the sign-in is not valid.');
      }
    });

    test('shows the sign-in again, telling nothing, when it is denied', async () => {
      await start();
      services.authService.login.mockRejectedValue(
        new AuthError(ErrorCode.AuthPasswordDisabled, 'No password')
      );

      const page = await browser.submit(
        await browser.get(signInUrl),
        credentials
      );

      expect(page.statusCode).toBe(400);
      expect(page.body).toContain('The sign-in failed. Try again.');
      expect(page.body).not.toContain('No password');
      expect(page.body).toContain('name="password"');
    });

    test('offers the providers and the password form of the config', async () => {
      configOverrides.SECURITY_PAGES_PROVIDERS = ['github'];
      configOverrides.SECURITY_PAGES_PASSWORD_ENABLED = false;
      await start([AuthSource.OAuth2Google, AuthSource.OAuth2Github]);

      const page = await browser.get(signInUrl);

      expect(page.body).toContain('Continue with GitHub</a>');
      expect(page.body).not.toContain('Continue with Google</a>');
      expect(page.body).not.toContain('name="password"');
    });

    test('leaves the password reset pages out without a mailer', async () => {
      resetContext();
      services = definePageServices();
      configOverrides.SECURITY_PAGES_ENABLED = true;
      configOverrides.SECURITY_ALLOWED_REDIRECT_HOSTS = ['app.test'];
      await start();

      expect((await browser.get('/auth/forgot-password')).statusCode).toBe(404);
      expect((await browser.get('/auth/reset-password')).statusCode).toBe(404);
      expect((await browser.get(signInUrl)).body).not.toContain(
        'Forgot your password?'
      );
    });

    test('emails the link of a password reset, answering the same for any address', async () => {
      await start();

      const page = await browser.get('/auth/forgot-password', {
        'accept-language': 'en-GB'
      });
      expect(page.body).toContain('<h1>Reset your password</h1>');
      const sent = await browser.submit(
        page,
        { email: ' user@test.com ' },
        { 'accept-language': 'en-GB' }
      );

      expect(sent.statusCode).toBe(200);
      expect(sent.body).toContain(
        'If an account with this email address exists'
      );
      expect(services.accountService.sendResetPassword).toHaveBeenCalledWith(
        'user@test.com',
        undefined,
        'en-GB'
      );
      // The state of the form is used once, and never for another form
      expectExpired(await browser.submit(page, { email: 'user@test.com' }));
      const other = await browser.get('/auth/reset-password?token=t');
      expectExpired(
        await browser.post('/auth/forgot-password', {
          state: browser.stateOf(other)!
        })
      );
    });

    test('tells when the email of a password reset cannot be sent', async () => {
      await start();
      services.accountService.sendResetPassword.mockRejectedValueOnce(
        new MailerError(ErrorCode.MailerSenderMissing, 'No sender')
      );
      const failed = await browser.submit(
        await browser.get('/auth/forgot-password'),
        {}
      );
      expect(failed.statusCode).toBe(503);
      expect(failed.body).toContain('This is unavailable at the moment.');
      expect(services.accountService.sendResetPassword).toHaveBeenCalledWith(
        '',
        undefined,
        undefined
      );

      services.accountService.sendResetPassword.mockRejectedValueOnce(
        new Error('down')
      );
      const broken = await browser.submit(
        await browser.get('/auth/forgot-password'),
        {}
      );
      expect(broken.statusCode).toBe(500);
    });

    test('sets the new password of the user of a reset link', async () => {
      await start();

      const page = await browser.get('/auth/reset-password?token=reset-token');
      expect(page.body).toContain('<h1>Choose a new password</h1>');
      expect(page.body).not.toContain('reset-token');
      const changed = await browser.submit(page, {
        password: 'New-password-1',
        confirmPassword: 'New-password-1'
      });

      expect(changed.statusCode).toBe(200);
      expect(changed.body).toContain('Your password was changed.');
      expect(services.accountService.resetPassword).toHaveBeenCalledWith(
        'reset-token',
        'New-password-1'
      );
      expectExpired(await browser.submit(page, {}));
      const other = await browser.get('/auth/forgot-password');
      expectExpired(
        await browser.post('/auth/reset-password', {
          state: browser.stateOf(other)!
        })
      );
    });

    test('resets a password in the locale of the query, of the page and of its email', async () => {
      await start();
      const english = { 'accept-language': 'en' };

      const signIn = await browser.get(`${signInUrl}&locale=de`, english);
      expect(signIn.body).toContain('href="/auth/forgot-password?locale=de"');

      const forgot = await browser.get('/auth/forgot-password?locale=de');
      expect(forgot.body).toContain('action="/auth/forgot-password?locale=de"');
      await browser.submit(forgot, { email: 'user@test.com' }, english);
      expect(services.accountService.sendResetPassword).toHaveBeenCalledWith(
        'user@test.com',
        undefined,
        'de'
      );

      const reset = await browser.get(
        '/auth/reset-password?locale=de&token=reset-token'
      );
      expect(reset.body).toContain('action="/auth/reset-password?locale=de"');
      await browser.submit(reset, {
        password: 'New-password-1',
        confirmPassword: 'New-password-1'
      });
      expect(services.accountService.resetPassword).toHaveBeenCalledWith(
        'reset-token',
        'New-password-1'
      );
    });

    test('asks again for passwords that differ or are weak, keeping the link', async () => {
      await start();
      const page = await browser.get('/auth/reset-password?token=reset-token');

      const mismatch = await browser.submit(page, {
        password: 'New-password-1',
        confirmPassword: 'New-password-2'
      });
      expect(mismatch.statusCode).toBe(400);
      expect(mismatch.body).toContain('The passwords do not match.');
      expect(services.accountService.resetPassword).not.toHaveBeenCalled();

      services.accountService.resetPassword.mockRejectedValueOnce(
        new AuthError(ErrorCode.AuthPasswordWeak, 'Too short', {
          reason: 'Too short'
        })
      );
      const weak = await browser.submit(mismatch, {});
      expect(weak.statusCode).toBe(400);
      expect(weak.body).toContain(
        'The password is not strong enough: Too short'
      );
      expect(services.accountService.resetPassword).toHaveBeenCalledWith(
        'reset-token',
        ''
      );

      await browser.submit(weak, { password: 'p', confirmPassword: 'p' });
      expect(services.accountService.resetPassword).toHaveBeenLastCalledWith(
        'reset-token',
        'p'
      );
    });

    test('tells of a reset link that expired, and fails on another error', async () => {
      await start();
      services.accountService.resetPassword.mockRejectedValueOnce(
        new AuthError(ErrorCode.AuthInvalidToken, 'Invalid token')
      );
      const expired = await browser.submit(
        await browser.get('/auth/reset-password'),
        {}
      );
      expect(expired.statusCode).toBe(400);
      expect(expired.body).toContain('The link expired or was already used.');
      expect(services.accountService.resetPassword).toHaveBeenCalledWith(
        '',
        ''
      );

      services.accountService.resetPassword.mockRejectedValueOnce(
        new Error('down')
      );
      const broken = await browser.submit(
        await browser.get('/auth/reset-password?token=t'),
        {}
      );
      expect(broken.statusCode).toBe(500);
    });

    test('limits the forms of the password reset like its API routes', async () => {
      const routes: { url: string; method: unknown; config?: any }[] = [];
      const app = await startPagesServer((scope) => {
        scope.addHook('onRoute', (route) => {
          routes.push(route);
        });
        authPageRoutes(scope);
      });
      server = app.server;
      const limit = (url: string) =>
        routes.find((route) => route.url === url && route.method === 'POST')!
          .config.rateLimit;

      expect(limit('/auth/forgot-password')).toEqual({
        max: 10,
        secure: true,
        timeWindow: 900000
      });
      expect(limit('/auth/reset-password')).toEqual({ max: 12 });
    });

    describe('with a bot check', () => {
      const verified = (ok: boolean) =>
        jest.spyOn(global, 'fetch').mockResolvedValue({
          ok,
          statusText: 'Bad Gateway',
          json: async () => ({ success: true })
        } as Response);

      beforeEach(() => {
        configOverrides.SECURITY_TURNSTILE_ENABLED = true;
        configOverrides.SECURITY_TURNSTILE_SECRET = 'secret';
        configOverrides.SECURITY_TURNSTILE_SITE_KEY = 'site-key';
      });

      test('shows the bot check of the password reset forms, asking again when it fails', async () => {
        await start();

        const forgot = await browser.get('/auth/forgot-password');
        expect(forgot.body).toContain('data-action="send-reset-password"');
        const failed = await browser.submit(forgot, { email: 'a@test.com' });
        expect(failed.statusCode).toBe(400);
        expect(failed.body).toContain(
          'We could not verify that you are not a robot.'
        );
        expect(failed.body).toContain('name="email"');
        expect(
          services.accountService.sendResetPassword
        ).not.toHaveBeenCalled();

        const reset = await browser.get('/auth/reset-password?token=t');
        expect(reset.body).toContain('data-action="reset-password"');
        verified(false);
        const unavailable = await browser.submit(reset, {
          'cf-turnstile-response': 'token'
        });
        expect(unavailable.statusCode).toBe(503);
        expect(unavailable.body).toContain(
          'This is unavailable at the moment.'
        );
        expect(unavailable.body).toContain('name="confirmPassword"');
        expect(services.accountService.resetPassword).not.toHaveBeenCalled();
      });

      test('leaves the password reset pages out without the site key', async () => {
        delete configOverrides.SECURITY_TURNSTILE_SITE_KEY;
        await start();

        expect((await browser.get('/auth/forgot-password')).statusCode).toBe(
          404
        );
      });
    });
  });

  describe('sendEmailVerified', () => {
    test('tells whether the link of an email verified its address', async () => {
      await start();

      const verified = await browser.get('/verified/ok');
      expect(verified.statusCode).toBe(200);
      expect(verified.body).toContain('<h1>Email verification</h1>');
      expect(verified.body).toContain('<p>Your email address is verified.</p>');

      const failed = await browser.get('/verified/error');
      expect(failed.statusCode).toBe(400);
      expect(failed.body).toContain('role="alert"');
      expect(failed.body).toContain('The link expired, was already used');
    });
  });
});
