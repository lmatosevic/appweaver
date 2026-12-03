import {
  AuthSource,
  configOverrides,
  Database,
  Mailer,
  SmsSender
} from '@appweaver/common';
import { Application, createApp, inject } from '@appweaver/core';
import { AuthService } from '@appweaver/web';
import { createHmac } from 'node:crypto';
import { resetTestData } from './support/reset';

/** The TOTP code of RFC 6238 of a Base32 secret, as an authenticator app computes it. */
function totp(secret: string, offset = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of secret) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  }
  const key = Buffer.from(
    bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2))
  );
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const hmac = createHmac('sha1', key).update(counter).digest();
  const binary = hmac.readUInt32BE(hmac[hmac.length - 1] & 15) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, '0');
}

/**
 * Exercises the two-factor authentication against the real database: an authenticator app (TOTP) set up and
 * confirmed, the email and SMS methods with a verified phone number, the sign-in challenged by the default method or
 * another one, and the methods ordered and disabled.
 */
describe('Two-factor authentication', () => {
  const email = 'two-factor@example.com';
  const password = 'Tw0-Factor!Pass';
  let app: Application;
  let sendEmail: jest.SpyInstance;
  let sendSms: jest.SpyInstance;
  // The secret of the authenticator app, and a token of the auth scope, kept by the tests for the next ones
  let secret: string;
  let fullToken: string;

  const request = async (
    method: string,
    url: string,
    token?: string,
    payload?: object
  ) =>
    app.server.inject({
      method: method as any,
      url,
      payload,
      headers: token ? { authorization: `Bearer ${token}` } : {}
    });

  const login = async () =>
    (
      await request('POST', '/auth/login', undefined, {
        username: email,
        password
      })
    ).json();

  /** The code of the last email, sent by the queue of the mailer. */
  const emailedCode = async (): Promise<string> => {
    for (let i = 0; i < 100 && sendEmail.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const { text } = sendEmail.mock.calls.at(-1)[0];
    return text.match(/\b(\d{6})\b/)[1];
  };

  const textedCode = (): string =>
    sendSms.mock.calls.at(-1)[0].text.match(/^(\d{6}) /)[1];

  beforeAll(async () => {
    // The login route would otherwise verify a reCAPTCHA token with Google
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
      { firstName: 'Two', lastName: 'Factor' }
    );
    await authService.updateAuthUser(user.id, { verifiedEmail: true });

    sendEmail = jest.spyOn(inject(Mailer), 'sendEmail');
    sendSms = jest.spyOn(inject(SmsSender), 'sendSms');
  });

  beforeEach(() => {
    sendEmail.mockClear();
    sendSms.mockClear();
  });

  afterAll(async () => {
    await app.stop();
    delete configOverrides.SECURITY_RECAPTCHA_ENABLED;
  });

  afterAll(resetTestData, 10_000);

  test('signs in without 2FA before a method is enabled', async () => {
    const tokens = await login();

    expect(tokens.accessToken).toEqual(expect.any(String));
    expect(tokens).not.toHaveProperty('twoFactorMethods');

    const methods = await request(
      'GET',
      '/auth/account/two-factor/methods',
      tokens.accessToken
    );
    expect(methods.json()).toEqual({
      enabled: [],
      available: ['Email', 'Sms', 'Totp']
    });
  });

  test('enables an authenticator app with its first code', async () => {
    const { accessToken } = await login();

    const setup = await request(
      'POST',
      '/auth/account/two-factor/totp/setup',
      accessToken
    );
    const { otpauthUrl } = setup.json();
    secret = setup.json().secret;
    expect(otpauthUrl).toBe(
      `otpauth://totp/CMS:two-factor%40example.com?secret=${secret}&issuer=CMS&algorithm=SHA1&digits=6&period=30`
    );

    const wrong = await request(
      'POST',
      '/auth/account/two-factor/totp/confirm',
      accessToken,
      {
        code: totp(secret, 5)
      }
    );
    expect(wrong.json().code).toBe('ACCOUNT_TWO_FACTOR_CODE_INVALID');

    const confirm = await request(
      'POST',
      '/auth/account/two-factor/totp/confirm',
      accessToken,
      {
        code: totp(secret)
      }
    );
    expect(confirm.json().enabled).toEqual(['Totp']);
  });

  test('challenges the sign-in with the default method', async () => {
    const tokens = await login();
    expect(tokens.twoFactorMethods).toEqual(['Totp']);

    // The token of the twoFactor scope only passes the challenge
    const me = await request('GET', '/auth/me', tokens.accessToken);
    expect(me.json().code).toBe('AUTH_SCOPE_FORBIDDEN');

    // Nor is its refresh token refreshed into the auth scope
    const refreshed = await request(
      'POST',
      '/auth/refresh',
      tokens.refreshToken
    );
    expect(refreshed.json().code).toBe('AUTH_SCOPE_FORBIDDEN');

    const challenge = await request(
      'POST',
      '/auth/account/two-factor/challenge',
      tokens.accessToken,
      {}
    );
    expect(challenge.json()).toMatchObject({
      method: 'Totp',
      destination: null,
      methods: ['Totp']
    });
    const { challengeId } = challenge.json();

    // The code that confirmed the setup is never accepted again
    const replayed = await request(
      'POST',
      '/auth/account/two-factor/verify',
      tokens.accessToken,
      {
        challengeId,
        code: totp(secret)
      }
    );
    expect(replayed.json()).toMatchObject({
      code: 'ACCOUNT_TWO_FACTOR_CODE_INVALID',
      details: { attemptsLeft: 4 }
    });

    const verify = await request(
      'POST',
      '/auth/account/two-factor/verify',
      tokens.accessToken,
      {
        challengeId,
        code: totp(secret, 1)
      }
    );
    const { token } = verify.json();

    const exchanged = await request('POST', '/auth/exchange-token', undefined, {
      token
    });
    expect(exchanged.json()).not.toHaveProperty('twoFactorMethods');

    fullToken = exchanged.json().accessToken;
    const authenticated = await request('GET', '/auth/me', fullToken);
    expect(authenticated.json().email).toBe(email);
  });

  test('verifies a phone number and challenges by the requested method', async () => {
    // Every code of the authenticator app in the window was used, so the user keeps their session
    const accessToken = fullToken;

    const notVerified = await request(
      'POST',
      '/auth/account/two-factor/methods',
      accessToken,
      {
        method: 'Sms'
      }
    );
    expect(notVerified.json().code).toBe('ACCOUNT_PHONE_NOT_VERIFIED');

    const sent = await request(
      'POST',
      '/auth/account/send-verify-phone',
      accessToken,
      {
        phone: '+385911234567'
      }
    );
    expect(sendSms).toHaveBeenCalledWith(
      expect.objectContaining({ to: '+385911234567' })
    );
    const verified = await request(
      'POST',
      '/auth/account/verify-phone',
      accessToken,
      {
        challengeId: sent.json().challengeId,
        code: textedCode()
      }
    );
    expect(verified.json().message).toBe('Phone number verified');

    const sms = await request(
      'POST',
      '/auth/account/two-factor/methods',
      accessToken,
      {
        method: 'Sms'
      }
    );
    const mail = await request(
      'POST',
      '/auth/account/two-factor/methods',
      accessToken,
      {
        method: 'Email'
      }
    );
    expect(sms.json().enabled).toEqual(['Totp', 'Sms']);
    expect(mail.json().enabled).toEqual(['Totp', 'Sms', 'Email']);

    // Signed in again, the user picks the SMS code over the default method
    const next = await login();
    expect(next.twoFactorMethods).toEqual(['Totp', 'Sms', 'Email']);
    const texted = await request(
      'POST',
      '/auth/account/two-factor/challenge',
      next.accessToken,
      {
        method: 'Sms'
      }
    );
    expect(texted.json()).toMatchObject({
      method: 'Sms',
      destination: '+385*******67'
    });
    const passed = await request(
      'POST',
      '/auth/account/two-factor/verify',
      next.accessToken,
      {
        challengeId: texted.json().challengeId,
        code: textedCode()
      }
    );
    expect(passed.json().token).toEqual(expect.any(String));
  });

  test('orders the methods and challenges by email', async () => {
    const tokens = await login();
    const challenge = await request(
      'POST',
      '/auth/account/two-factor/challenge',
      tokens.accessToken,
      {
        method: 'Email'
      }
    );
    expect(challenge.json().destination).toBe('t***@example.com');
    const verify = await request(
      'POST',
      '/auth/account/two-factor/verify',
      tokens.accessToken,
      {
        challengeId: challenge.json().challengeId,
        code: await emailedCode()
      }
    );
    const { accessToken } = (
      await request('POST', '/auth/exchange-token', undefined, {
        token: verify.json().token
      })
    ).json();

    const ordered = await request(
      'PUT',
      '/auth/account/two-factor/methods/order',
      accessToken,
      {
        methods: ['Email', 'Totp', 'Sms']
      }
    );
    expect(ordered.json().enabled).toEqual(['Email', 'Totp', 'Sms']);

    const disabled = await request(
      'DELETE',
      '/auth/account/two-factor/methods/Totp',
      accessToken,
      {
        password
      }
    );
    expect(disabled.json().enabled).toEqual(['Email', 'Sms']);

    expect((await login()).twoFactorMethods).toEqual(['Email', 'Sms']);
  });

  test('signs in once with a recovery code', async () => {
    const generated = await request(
      'POST',
      '/auth/account/two-factor/recovery-codes',
      fullToken,
      { password }
    );
    const { codes } = generated.json();
    expect(codes).toHaveLength(10);
    expect(codes[0]).toMatch(/^\w{4}-\w{4}-\w{4}-\w{4}$/);

    const signIn = async (code: string) => {
      const tokens = await login();
      const challenge = await request(
        'POST',
        '/auth/account/two-factor/challenge',
        tokens.accessToken,
        { method: 'Recovery' }
      );
      expect(challenge.json()).toMatchObject({
        method: 'Recovery',
        destination: null
      });
      return request(
        'POST',
        '/auth/account/two-factor/verify',
        tokens.accessToken,
        {
          challengeId: challenge.json().challengeId,
          code
        }
      );
    };

    const verified = await signIn(codes[0].toLowerCase());
    const exchanged = await request('POST', '/auth/exchange-token', undefined, {
      token: verified.json().token
    });
    const me = await request('GET', '/auth/me', exchanged.json().accessToken);
    expect(me.json().email).toBe(email);

    for (let i = 0; i < 100 && sendEmail.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(sendEmail.mock.calls.at(-1)[0].subject).toBe(
      'A recovery code was used'
    );

    const reused = await signIn(codes[0]);
    expect(reused.json().code).toBe('ACCOUNT_TWO_FACTOR_CODE_INVALID');
  });

  test('remembers a device, skipping 2FA on it until forgotten', async () => {
    const { codes } = (
      await request(
        'POST',
        '/auth/account/two-factor/recovery-codes',
        fullToken,
        { password }
      )
    ).json();
    const tokens = await login();
    const challenge = await request(
      'POST',
      '/auth/account/two-factor/challenge',
      tokens.accessToken,
      { method: 'Recovery' }
    );
    const verified = await request(
      'POST',
      '/auth/account/two-factor/verify',
      tokens.accessToken,
      {
        challengeId: challenge.json().challengeId,
        code: codes[0],
        rememberDevice: true
      }
    );
    const exchanged = (
      await request('POST', '/auth/exchange-token', undefined, {
        token: verified.json().token
      })
    ).json();
    expect(exchanged.deviceToken).toEqual(expect.any(String));
    expect(exchanged.deviceTokenExpiresIn).toBe(30 * 86_400);

    const signIn = async (deviceToken: string) =>
      (
        await request('POST', '/auth/login', undefined, {
          username: email,
          password,
          deviceToken
        })
      ).json();

    // The device skips 2FA, its token rotated
    const remembered = await signIn(exchanged.deviceToken);
    expect(remembered).not.toHaveProperty('twoFactorMethods');
    expect(remembered.deviceToken).not.toBe(exchanged.deviceToken);
    const me = await request('GET', '/auth/me', remembered.accessToken);
    expect(me.json().email).toBe(email);

    // The replaced token asks for 2FA again
    expect(
      (await signIn(exchanged.deviceToken)).twoFactorMethods
    ).toBeDefined();

    const devices = await request(
      'GET',
      '/auth/account/two-factor/devices',
      remembered.accessToken
    );
    expect(devices.json().devices).toHaveLength(1);

    const forgotten = await request(
      'DELETE',
      '/auth/account/two-factor/devices',
      remembered.accessToken
    );
    expect(forgotten.statusCode).toBe(204);
    expect(
      (await signIn(remembered.deviceToken)).twoFactorMethods
    ).toBeDefined();
  });
});
