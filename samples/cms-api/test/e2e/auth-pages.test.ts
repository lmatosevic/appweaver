import {
  AuthSource,
  configOverrides,
  Database,
  Mailer
} from '@appweaver/common';
import { Application, createApp, inject } from '@appweaver/core';
import { AuthService } from '@appweaver/web';
import { createHash, randomBytes } from 'node:crypto';
import { resetTestData } from './support/reset';

type Page = Awaited<ReturnType<Application['server']['inject']>>;

/**
 * Exercises the hosted authentication pages of `security.pages`, rendered by the templates of `templates/auth`: a
 * client application sends the browser to `/auth/sign-in`, gets it back with a one-time token and exchanges it with
 * its PKCE verifier, a user resets a forgotten password on the pages, and a German browser, or a client asking for
 * `locale=de`, gets them in German.
 */
describe('Authentication pages', () => {
  const email = 'pages@example.com';
  const password = 'Pages!Pass-1';
  const redirectToUrl = 'http://localhost:5001/app';
  let app: Application;
  let sendEmail: jest.SpyInstance;

  /** A browser of a language, keeping the cookie the forms of the pages are bound to. */
  const browser = (language?: string) => {
    let cookie = '';
    const send = async (
      method: 'GET' | 'POST',
      url: string,
      fields?: Record<string, string>
    ): Promise<Page> => {
      const page = await app.server.inject({
        method,
        url,
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(language ? { 'accept-language': language } : {}),
          ...(fields
            ? { 'content-type': 'application/x-www-form-urlencoded' }
            : {})
        },
        ...(fields ? { payload: new URLSearchParams(fields).toString() } : {})
      });
      if (page.headers['set-cookie']) {
        cookie = String(page.headers['set-cookie']).split(';')[0];
      }
      return page;
    };
    return {
      get: (url: string) => send('GET', url),
      /** Sends the form of a page with its single-use state, to its action as the template escapes it. */
      submit: (page: Page, fields: Record<string, string>) =>
        send(
          'POST',
          /<form[^>]* action="([^"]+)"/
            .exec(page.body)![1]
            .replaceAll('&#x3D;', '='),
          {
            state: /name="state" value="([^"]+)"/.exec(page.body)![1],
            ...fields
          }
        )
    };
  };

  const exchange = (payload: object) =>
    app.server.inject({ method: 'POST', url: '/auth/exchange-token', payload });

  /** The link of the last email, sent by the queue of the mailer. */
  const emailedLink = async (): Promise<URL> => {
    for (let i = 0; i < 100 && sendEmail.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { text } = sendEmail.mock.calls.at(-1)[0];
    return new URL(/https?:\/\/[^\s)]+/.exec(text)![0]);
  };

  beforeAll(async () => {
    // The forms of the password reset would otherwise need the site key of reCAPTCHA
    configOverrides.SECURITY_RECAPTCHA_ENABLED = false;
    app = await createApp();

    // The registration data of the sample connects the User role
    await inject<any>(Database)
      .client()
      .role.upsert({
        where: { name: 'User' },
        update: {},
        create: { name: 'User' }
      });

    const authService = inject(AuthService);
    const user = await authService.registerAuthUser(
      AuthSource.Password,
      email,
      password,
      { firstName: 'Paige', lastName: 'Turner' }
    );
    await authService.updateAuthUser(user.id, { verifiedEmail: true });

    sendEmail = jest.spyOn(inject(Mailer), 'sendEmail');
  });

  beforeEach(() => {
    sendEmail.mockClear();
  });

  afterAll(async () => {
    await app.stop();
    delete configOverrides.SECURITY_RECAPTCHA_ENABLED;
  });

  afterAll(resetTestData, 10_000);

  test('signs a user in for a client exchanging the token with its PKCE verifier', async () => {
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    const client = browser();

    const page = await client.get(
      `/auth/sign-in?${new URLSearchParams({ redirectToUrl, codeChallenge })}`
    );
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<title>Sign in · CMS API</title>');
    expect(page.body).toContain('class="button outline provider-google"');
    expect(page.body).toContain('href="/auth/forgot-password"');
    expect(page.headers['content-security-policy']).toContain(
      "frame-ancestors 'none'"
    );

    const wrong = await client.submit(page, { username: email, password: 'x' });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.body).toContain('The email or the password is not valid.');

    const back = await client.submit(wrong, { username: email, password });
    expect(back.statusCode).toBe(302);
    const location = new URL(back.headers.location as string);
    expect(location.origin + location.pathname).toBe(redirectToUrl);
    const token = location.searchParams.get('token')!;

    // The token is of no use without the verifier of the client that started the sign-in
    const stolen = await exchange({ token, codeVerifier: 'x'.repeat(43) });
    expect(stolen.statusCode).toBe(401);

    const again = await client.get(
      `/auth/sign-in?${new URLSearchParams({ redirectToUrl, codeChallenge })}`
    );
    const second = await client.submit(again, { username: email, password });
    const tokens = await exchange({
      token: new URL(second.headers.location as string).searchParams.get(
        'token'
      ),
      codeVerifier
    });
    expect(tokens.statusCode).toBe(200);
    expect(tokens.json().accessToken).toEqual(expect.any(String));
  });

  test('refuses a form sent from another browser', async () => {
    const page = await browser().get(
      `/auth/sign-in?${new URLSearchParams({ redirectToUrl })}`
    );

    const response = await browser().submit(page, {
      username: email,
      password
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain(
      'The page expired or was already used. Start again.'
    );
  });

  test('refuses a redirect URL that is not valid', async () => {
    const response = await browser().get(
      '/auth/sign-in?redirectToUrl=javascript:alert(1)'
    );

    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('<h1>Something went wrong</h1>');
  });

  test('renders the pages and the reset email in the language of the browser', async () => {
    const client = browser('de-DE,de;q=0.9,en;q=0.5');

    const page = await client.get(
      `/auth/sign-in?${new URLSearchParams({ redirectToUrl })}`
    );
    expect(page.body).toContain('<html lang="de-DE">');
    expect(page.body).toContain('<h1>Anmelden</h1>');
    expect(page.body).toContain('Weiter mit Google');
    expect(page.body).toContain('Passwort vergessen?');
    expect(page.body).toContain('Sichere Anmeldung bei CMS API.');

    const wrong = await client.submit(page, { username: email, password: 'x' });
    expect(wrong.body).toContain(
      'Die E-Mail-Adresse oder das Passwort ist ungültig.'
    );

    const forgot = await client.get('/auth/forgot-password');
    expect(forgot.body).toContain('<h1>Passwort zurücksetzen</h1>');
    const sent = await client.submit(forgot, { email });
    expect(sent.body).toContain('haben wir einen Link');
    await emailedLink();
    expect(sendEmail.mock.calls.at(-1)[0].subject).toBe(
      'Anfrage zum Zurücksetzen des Passworts'
    );
  });

  test('renders the pages in the locale the client asks for, whatever the browser', async () => {
    const client = browser('en-US');

    const page = await client.get(
      `/auth/sign-in?${new URLSearchParams({ redirectToUrl, locale: 'de' })}`
    );
    expect(page.body).toContain('<html lang="de">');
    expect(page.body).toContain('<h1>Anmelden</h1>');
    expect(page.body).toContain('action="/auth/sign-in?locale&#x3D;de"');
    expect(page.body).toContain('href="/auth/forgot-password?locale&#x3D;de"');

    // The next step stays in German
    const wrong = await client.submit(page, { username: email, password: 'x' });
    expect(wrong.body).toContain(
      'Die E-Mail-Adresse oder das Passwort ist ungültig.'
    );

    const forgot = await client.get('/auth/forgot-password?locale=de');
    await client.submit(forgot, { email });
    const link = await emailedLink();
    expect(link.searchParams.get('locale')).toBe('de');
    expect(sendEmail.mock.calls.at(-1)[0].subject).toBe(
      'Anfrage zum Zurücksetzen des Passworts'
    );
    const reset = await client.get(link.pathname + link.search);
    expect(reset.body).toContain('<h1>Neues Passwort wählen</h1>');
  });

  test('resets a forgotten password on the pages', async () => {
    const client = browser();
    const newPassword = 'Pages!Pass-2';

    const forgot = await client.get('/auth/forgot-password');
    expect(forgot.body).toContain('<h1>Reset your password</h1>');
    const sent = await client.submit(forgot, { email });
    expect(sent.statusCode).toBe(200);
    expect(sent.body).toContain('we sent it a link');

    const link = await emailedLink();
    expect(link.pathname).toBe('/auth/reset-password');
    const reset = await client.get(link.pathname + link.search);
    expect(reset.body).toContain('<h1>Choose a new password</h1>');

    const mismatch = await client.submit(reset, {
      password: newPassword,
      confirmPassword: 'other'
    });
    expect(mismatch.statusCode).toBe(400);
    expect(mismatch.body).toContain('The passwords do not match.');

    const done = await client.submit(mismatch, {
      password: newPassword,
      confirmPassword: newPassword
    });
    expect(done.statusCode).toBe(200);
    expect(done.body).toContain('Your password was changed.');

    const login = await app.server.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { username: email, password: newPassword }
    });
    expect(login.statusCode).toBe(200);
  });
});
