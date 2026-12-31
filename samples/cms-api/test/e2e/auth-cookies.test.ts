import { configOverrides } from '@appweaver/common';
import { Application, createApp, injectService } from '@appweaver/core';
import { hashPassword } from '@appweaver/data';
import { resetTestData } from './support/reset';

/**
 * The tokens kept in `HttpOnly` cookies (`security.cookies`): a browser signs in, reads, changes, refreshes and signs
 * out without a token in the reach of its scripts, each changing request with the CSRF token of its tokens.
 */
describe('Auth cookies', () => {
  let app: Application;

  const email = 'cookies@example.com';
  const password = 'Cookies!Pass1';

  const request = async (
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    headers: Record<string, string> = {},
    payload?: any
  ) => {
    const response = await app.server.inject({
      method,
      url,
      payload,
      headers
    });
    const json = response.headers['content-type']?.includes('json');
    return {
      status: response.statusCode,
      body: json ? response.json() : response.body,
      setCookie: [response.headers['set-cookie'] ?? []].flat().map(String)
    };
  };

  /** The cookies a response sets, as the `Cookie` header of the next request. */
  const cookieHeader = (setCookie: string[]) =>
    setCookie.map((cookie) => cookie.split(';')[0]).join('; ');

  const login = async () => {
    const response = await request(
      'POST',
      '/auth/login',
      { 'x-auth-cookies': 'true' },
      { username: email, password }
    );
    return {
      ...response,
      cookie: cookieHeader(response.setCookie),
      csrf: response.body.csrfToken as string
    };
  };

  beforeAll(async () => {
    configOverrides.SECURITY_COOKIES_ENABLED = true;
    configOverrides.SECURITY_RECAPTCHA_ENABLED = false;
    app = await createApp();
    const users: any = injectService('User');
    await users.client.deleteMany({ where: { email } });
    await users.client.create({
      data: {
        firstName: 'Cookie',
        lastName: 'User',
        email,
        passwordHash: await hashPassword(password),
        roles: {
          connectOrCreate: [
            { where: { name: 'Admin' }, create: { name: 'Admin' } }
          ]
        }
      }
    });
  }, 30_000);

  afterAll(async () => {
    await app.stop();
    delete configOverrides.SECURITY_COOKIES_ENABLED;
    delete configOverrides.SECURITY_RECAPTCHA_ENABLED;
  });

  afterAll(resetTestData, 10_000);

  test('signs in with the tokens as cookies, out of the body', async () => {
    const { status, body, setCookie } = await login();

    expect(status).toBe(200);
    expect(body).toMatchObject({ accessToken: '', refreshToken: '' });
    expect(body.csrfToken).toEqual(expect.any(String));
    expect(setCookie).toEqual([
      expect.stringMatching(
        /^access_token=ey.*; Path=\/; .*HttpOnly; SameSite=Lax$/
      ),
      expect.stringMatching(
        /^refresh_token=ey.*; Path=\/auth\/refresh; .*HttpOnly; SameSite=Lax$/
      ),
      expect.stringMatching(
        /^XSRF-TOKEN=.+; Path=\/; Max-Age=\d+; SameSite=Lax$/
      )
    ]);
  });

  test('still answers the tokens of a client that did not ask for cookies', async () => {
    const { body, setCookie } = await request(
      'POST',
      '/auth/login',
      {},
      { username: email, password }
    );

    expect(body.accessToken).toMatch(/^ey/);
    expect(setCookie).toEqual([]);
    expect(
      (
        await request('GET', '/auth/me', {
          authorization: `Bearer ${body.accessToken}`
        })
      ).status
    ).toBe(200);
  });

  test('reads with the cookie, and changes only with the CSRF token', async () => {
    const { cookie, csrf } = await login();

    const me = await request('GET', '/auth/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(email);

    const tag = { name: 'Cookie', slug: 'cookie' };
    const forged = await request('POST', '/api/tags', { cookie }, tag);
    expect(forged.status).toBe(403);
    expect(forged.body.code).toBe('AUTH_CSRF_INVALID');

    const created = await request(
      'POST',
      '/api/tags',
      { cookie, 'x-csrf-token': csrf },
      tag
    );
    expect(created.status).toBe(201);
  });

  test('refreshes by the cookie of the refresh token, replacing the cookies', async () => {
    const first = await login();

    const refreshed = await request('POST', '/auth/refresh', {
      cookie: first.cookie
    });

    expect(refreshed.status).toBe(200);
    expect(refreshed.body).toMatchObject({ accessToken: '', refreshToken: '' });
    expect(refreshed.body.csrfToken).not.toBe(first.csrf);
    const cookie = cookieHeader(refreshed.setCookie);
    expect(cookie).not.toBe(first.cookie);
    expect((await request('GET', '/auth/me', { cookie })).status).toBe(200);
    // The sessions of the user tell the one of the cookie
    const sessions = await request('GET', '/auth/sessions', { cookie });
    expect(
      sessions.body.sessions.filter((session: any) => session.current)
    ).toHaveLength(1);
  });

  test('signs out, removing the cookies', async () => {
    const { cookie, csrf } = await login();

    const logout = await request('POST', '/auth/logout', {
      cookie,
      'x-csrf-token': csrf
    });

    expect(logout.status).toBe(200);
    expect(logout.setCookie).toEqual([
      expect.stringContaining('access_token=; Path=/; Max-Age=0'),
      expect.stringContaining('refresh_token=; Path=/auth/refresh; Max-Age=0'),
      expect.stringContaining('XSRF-TOKEN=; Path=/; Max-Age=0')
    ]);
    expect((await request('GET', '/auth/me', { cookie })).status).toBe(401);
  });
});
