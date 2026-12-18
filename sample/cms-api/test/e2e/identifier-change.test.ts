import {
  AuthSource,
  configOverrides,
  Database,
  Mailer,
  SmsSender
} from '@appweaver/common';
import { Application, createApp, inject, injectService } from '@appweaver/core';
import { withoutPolicies } from '@appweaver/data';
import { AuthService } from '@appweaver/web';
import { resetTestData } from './support/reset';

/**
 * Exercises a change of the email address and of the phone number of a user against the real database: what was
 * proven for, sent to or linked by the previous one is dismissed, and nothing else.
 */
describe('Email and phone change', () => {
  const email = 'identifier@example.com';
  const newEmail = 'identifier-new@example.com';
  const password = 'Id3ntifier!Pass';
  let app: Application;
  let db: any;
  let userId: number;
  let sendEmail: jest.SpyInstance;
  let sendSms: jest.SpyInstance;
  // A token of the auth scope, kept by the tests for the next ones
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
      // The schema of the bot-checked routes requires the header, which is not verified here
      headers: token
        ? { authorization: `Bearer ${token}` }
        : { 'x-recaptcha-token': 'test' }
    });

  const login = async (username: string) =>
    (
      await request('POST', '/auth/login', undefined, { username, password })
    ).json();

  /** The last email, sent by the queue of the mailer. */
  const lastEmail = async (): Promise<{ text: string }> => {
    for (let i = 0; i < 100 && sendEmail.mock.calls.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return sendEmail.mock.calls.at(-1)[0];
  };

  const textedCode = (): string =>
    sendSms.mock.calls.at(-1)[0].text.match(/^(\d{6}) /)[1];

  const methodTypes = async (): Promise<string[]> =>
    (await db.twoFactorMethod.findMany({ where: { userId } }))
      .map((method: { type: string }) => method.type)
      .sort();

  /** Passes the SMS challenge of a sign-in, returning the tokens of the auth scope. */
  const passSmsChallenge = async (twoFactorToken: string) => {
    const challenge = await request(
      'POST',
      '/auth/account/two-factor/challenge',
      twoFactorToken,
      { method: 'Sms' }
    );
    const verify = await request(
      'POST',
      '/auth/account/two-factor/verify',
      twoFactorToken,
      { challengeId: challenge.json().challengeId, code: textedCode() }
    );
    const exchanged = await request('POST', '/auth/exchange-token', undefined, {
      token: verify.json().token
    });
    return exchanged.json();
  };

  beforeAll(async () => {
    // The login route would otherwise verify a reCAPTCHA token with Google
    configOverrides.SECURITY_RECAPTCHA_ENABLED = false;
    configOverrides.SECURITY_ALLOWED_REDIRECT_HOSTS = ['app.test'];
    app = await createApp();
    db = inject<any>(Database).client();

    // The registration data of the sample connects the User role
    await db.role.upsert({
      where: { name: 'User' },
      update: {},
      create: { name: 'User' }
    });

    const authService = inject(AuthService);
    const user = await authService.registerAuthUser(
      AuthSource.Password,
      email,
      password,
      { firstName: 'Identifier', lastName: 'Change' }
    );
    userId = user.id as number;
    await authService.updateAuthUser(userId, { verifiedEmail: true });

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
    delete configOverrides.SECURITY_ALLOWED_REDIRECT_HOSTS;
  });

  afterAll(resetTestData, 10_000);

  test('an email change dismisses what depended on the previous address', async () => {
    const { accessToken } = await login(email);

    // A verified phone number, the SMS and email methods, a trusted device, a provider account and a wallet
    const sent = await request(
      'POST',
      '/auth/account/send-verify-phone',
      accessToken,
      { phone: '+385911234567' }
    );
    await request('POST', '/auth/account/verify-phone', accessToken, {
      challengeId: sent.json().challengeId,
      code: textedCode()
    });
    for (const method of ['Sms', 'Email']) {
      await request('POST', '/auth/account/two-factor/methods', accessToken, {
        method
      });
    }
    expect(await methodTypes()).toEqual(['Email', 'Sms']);
    await db.trustedDevice.create({
      data: {
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 60_000),
        userId
      }
    });
    for (const provider of [AuthSource.OAuth2Google, AuthSource.Wallet]) {
      await db.connectedAccount.create({
        data: {
          provider,
          providerAccountId: `${provider}-1`,
          lastLoginAt: new Date(),
          userId
        }
      });
    }

    // A reset link sent to the address the user is about to leave
    await request('POST', '/auth/account/send-reset-password', undefined, {
      email,
      redirectToUrl: 'https://app.test/reset'
    });
    const resetToken = (await lastEmail()).text.match(/token=([\w-]+)/)![1];

    await inject(AuthService).updateAuthUser(userId, { email: newEmail });

    const user = await db.user.findUnique({ where: { id: userId } });
    expect(user).toMatchObject({
      email: newEmail,
      verifiedEmail: false,
      phone: '+385911234567',
      verifiedPhone: true
    });
    expect(user.logoutAt).toEqual(expect.any(Date));
    expect(await methodTypes()).toEqual(['Sms']);
    expect(await db.trustedDevice.count({ where: { userId } })).toBe(0);
    expect(
      (await db.connectedAccount.findMany({ where: { userId } })).map(
        (account: { provider: string }) => account.provider
      )
    ).toEqual([AuthSource.Wallet]);

    // The session of the previous address is over, and its reset link resets nothing
    const me = await request('GET', '/auth/me', accessToken);
    expect(me.statusCode).toBe(401);
    const reset = await request(
      'POST',
      '/auth/account/reset-password',
      undefined,
      { token: resetToken, newPassword: 'An0ther!Passw0rd' }
    );
    expect(reset.json().code).toBe('AUTH_INVALID_TOKEN');

    // The previous address signs nobody in, the new one is challenged by the method left
    expect((await login(email)).code).toBe('AUTH_INVALID_CREDENTIALS');
    const tokens = await login(newEmail);
    expect(tokens.twoFactorMethods).toEqual(['Sms']);

    fullToken = (await passSmsChallenge(tokens.accessToken)).accessToken;
    expect((await request('GET', '/auth/me', fullToken)).json().email).toBe(
      newEmail
    );
  });

  test('a phone change dismisses what depended on the previous number', async () => {
    // A code texted to the number the user is about to leave
    const pending = await login(newEmail);
    const challenge = await request(
      'POST',
      '/auth/account/two-factor/challenge',
      pending.accessToken,
      { method: 'Sms' }
    );
    const code = textedCode();

    // By the service of the model, as the code of an application changes it
    await withoutPolicies(() =>
      injectService('User').update(userId, { phone: '+385910000000' } as any)
    );

    const user = await db.user.findUnique({ where: { id: userId } });
    expect(user).toMatchObject({
      phone: '+385910000000',
      verifiedPhone: false
    });
    expect(await methodTypes()).toEqual([]);
    expect(await db.twoFactorRecoveryCode.count({ where: { userId } })).toBe(0);
    expect(
      await db.connectedAccount.count({
        where: { userId, provider: AuthSource.Wallet }
      })
    ).toBe(1);

    // The code texted to the previous number passes no challenge
    const verify = await request(
      'POST',
      '/auth/account/two-factor/verify',
      pending.accessToken,
      { challengeId: challenge.json().challengeId, code }
    );
    expect(verify.json().code).toBe('AUTH_INVALID_TOKEN');

    // The session is kept, and without a method left the next sign-in is not challenged
    expect((await request('GET', '/auth/me', fullToken)).statusCode).toBe(200);
    expect(await login(newEmail)).not.toHaveProperty('twoFactorMethods');
  });
});
