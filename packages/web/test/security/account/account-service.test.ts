jest.mock('@appweaver/common', () => {
  const actual = jest.requireActual('@appweaver/common');
  Object.assign(actual.configOverrides, {
    APP_HOSTNAME: 'http://api.test',
    SECURITY_ALLOWED_REDIRECT_HOSTS: ['app.test']
  });
  return actual;
});

import {
  OneTimeTokenPurpose,
  AuthSource,
  configOverrides,
  ErrorCode,
  makeHash,
  SecurityStore,
  TemplateEngine,
  AuthError
} from '@appweaver/common';
import { accountConfig } from '../../../security/security-config';
import {
  define,
  EmailService,
  LocaleService,
  SmsService
} from '@appweaver/core';
import { AuthService } from '../../../security/auth-service';
import { TwoFactorService } from '../../../security/two-factor/two-factor-service';
import { TrustedDeviceService } from '../../../security/two-factor/trusted-device-service';
import { OAuth2Service } from '../../../security/oauth2/oauth2-service';
import {
  AccountService,
  VerificationType
} from '../../../security/account/account-service';
import { checkPassword } from '@appweaver/data';
import { resetContext } from '@appweaver/testing';
import { authUser } from '../../fixtures/server-fixture';

const STRONG_PASSWORD = 'N3w-Passw0rd!';

describe('account-service', () => {
  let authService: Record<string, jest.Mock>;
  let securityStore: Record<string, jest.Mock>;
  let sendEmail: jest.Mock;
  let sendPlainEmail: jest.Mock;
  let hasTemplate: jest.Mock;
  let sendSms: jest.Mock;
  let removeSmsMethod: jest.Mock;
  let forgetAll: jest.Mock;
  let unlinkConnectedAccounts: jest.Mock;
  let tokenData: Record<string, any>;
  let service: AccountService;

  /** Creates the service with the given dependencies defined, the email service and the template engine included
   * unless told otherwise. */
  function createService(
    withEmail: boolean = true,
    withTemplates: boolean = true,
    withSms: boolean = true
  ): AccountService {
    resetContext();
    define(authService, AuthService);
    define(securityStore, SecurityStore as any);
    define(LocaleService);
    define({ removeSmsMethod }, TwoFactorService);
    define({ forgetAll }, TrustedDeviceService);
    define({ unlinkConnectedAccounts }, OAuth2Service);
    if (withSms) {
      define({ sendSmsAndWait: sendSms }, SmsService);
    }
    if (withEmail) {
      // Tells the template emails apart from the plain text ones
      define(
        {
          sendEmail: (email: object) =>
            'template' in email ? sendEmail(email) : sendPlainEmail(email)
        },
        EmailService
      );
    }
    if (withTemplates) {
      define({ hasTemplate }, TemplateEngine as any);
    }
    return new AccountService();
  }

  const lastEmail = () => sendEmail.mock.calls.at(-1)[0];

  beforeEach(() => {
    tokenData = { authUserId: 1, redirectToUrl: 'https://app.test/verified' };

    authService = {
      findById: jest.fn().mockResolvedValue(authUser()),
      findByUsername: jest
        .fn()
        .mockResolvedValue(authUser({ passwordHash: 'hash' })),
      updateAuthUser: jest.fn().mockResolvedValue(authUser())
    };

    securityStore = {
      generateOneTimeToken: jest.fn().mockResolvedValue('ott'),
      // Runs the content validator the way the security stores do
      useOneTimeToken: jest
        .fn()
        .mockImplementation(async (_token, _purpose, validate) => {
          const result = validate?.(tokenData);
          if (result && !result.valid) {
            if (result.data) {
              tokenData = result.data;
            }
            throw (
              result.error ??
              new AuthError(ErrorCode.AuthInvalidToken, result.message)
            );
          }
          return tokenData;
        })
    };

    sendEmail = jest.fn().mockResolvedValue(true);
    sendPlainEmail = jest.fn().mockResolvedValue(true);
    hasTemplate = jest.fn().mockResolvedValue(true);
    sendSms = jest.fn().mockResolvedValue(undefined);
    removeSmsMethod = jest.fn().mockResolvedValue(true);
    forgetAll = jest.fn().mockResolvedValue(0);
    unlinkConnectedAccounts = jest.fn().mockResolvedValue(0);

    service = createService();
  });

  afterEach(() => {
    delete configOverrides.SECURITY_PAGES_ENABLED;
    delete configOverrides.SECURITY_RECAPTCHA_ENABLED;
  });

  afterAll(() => {
    resetContext();
  });

  describe('sendEmailVerification', () => {
    test('emails a link to the verification redirect route', async () => {
      await expect(
        service.sendEmailVerification(authUser(), 'https://app.test/verified')
      ).resolves.toBe('Verification email sent');

      expect(securityStore.generateOneTimeToken).toHaveBeenCalledWith(
        OneTimeTokenPurpose.EmailVerification,
        {
          authUserId: 1,
          redirectToUrl: 'https://app.test/verified',
          email: 'user@test.com'
        },
        accountConfig.VERIFY_EMAIL_TOKEN_TTL
      );
      expect(lastEmail()).toMatchObject({
        to: 'user@test.com',
        template: 'emails/verify-email'
      });
      expect(lastEmail().data.link).toMatch(
        /http:\/\/api\.test\/auth\/account\/verify-email-redirect\?token=ott$/
      );
    });

    test('emails a link to the redirect URL with manual verification', async () => {
      await service.sendEmailVerification(
        authUser(),
        'https://app.test/verify?lang=en',
        VerificationType.Manual
      );

      expect(lastEmail().data.link).toMatch(
        /https:\/\/app\.test\/verify\?lang=en&token=ott$/
      );
    });

    test('renders the templates of the application in the given locale', async () => {
      await service.sendEmailVerification(
        authUser(),
        'https://app.test/verified',
        VerificationType.Auto,
        'de'
      );

      expect(hasTemplate).toHaveBeenCalledWith(
        'emails/verify-email.html',
        'de'
      );
      expect(lastEmail().subject).toBeUndefined();
      expect(sendPlainEmail).not.toHaveBeenCalled();
    });

    test('sends the translated subject without a subject template', async () => {
      hasTemplate.mockImplementation(
        async (name: string) => !name.endsWith('.subject')
      );

      await service.sendEmailVerification(
        authUser(),
        'https://app.test/verified'
      );

      expect(lastEmail().subject).toBe('Verify your email address');
    });

    test('sends the plain text of the translations without a template of the application', async () => {
      hasTemplate.mockResolvedValue(false);

      await service.sendEmailVerification(
        authUser(),
        'https://app.test/verified'
      );

      expect(sendEmail).not.toHaveBeenCalled();
      expect(sendPlainEmail.mock.calls[0][0].subject).toBe(
        'Verify your email address'
      );
    });

    test('sends the plain text of the translations without the template engine', async () => {
      await createService(true, false).sendEmailVerification(
        authUser(),
        'https://app.test/verified'
      );

      const email = sendPlainEmail.mock.calls[0][0];
      expect(email.subject).toBe('Verify your email address');
      expect(email.text).toContain(
        'http://api.test/auth/account/verify-email-redirect?token=ott'
      );
    });

    test('rejects a user whose email is already verified', async () => {
      await expect(
        service.sendEmailVerification(
          authUser({ verifiedEmail: true }),
          'https://app.test/verified'
        )
      ).rejects.toMatchObject({ code: ErrorCode.AccountEmailAlreadyVerified });
      expect(sendEmail).not.toHaveBeenCalled();
    });

    test('rejects a redirect to a host that is not allowed', async () => {
      await expect(
        service.sendEmailVerification(authUser(), 'https://evil.test/phish')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidRedirectUrl });
      expect(securityStore.generateOneTimeToken).not.toHaveBeenCalled();
    });

    test('rejects a malformed redirect URL', async () => {
      await expect(
        service.sendEmailVerification(authUser(), 'not a url')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidRedirectUrl });
    });

    test('is not supported without the mailer', async () => {
      await expect(
        createService(false).sendEmailVerification(
          authUser(),
          'https://app.test/verified'
        )
      ).rejects.toMatchObject({ code: ErrorCode.AccountFeatureUnavailable });
    });

    test('emails a link showing the result on a page without a redirect URL', async () => {
      configOverrides.SECURITY_PAGES_ENABLED = true;

      await service.sendEmailVerification(authUser());

      expect(securityStore.generateOneTimeToken).toHaveBeenCalledWith(
        OneTimeTokenPurpose.EmailVerification,
        { authUserId: 1, redirectToUrl: undefined, email: 'user@test.com' },
        accountConfig.VERIFY_EMAIL_TOKEN_TTL
      );
      expect(lastEmail().data.link).toMatch(
        /\/auth\/account\/verify-email-redirect\?token=ott$/
      );
    });

    test('requires a redirect URL without the pages, and for the manual verification', async () => {
      await expect(
        service.sendEmailVerification(authUser())
      ).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidRedirectUrl,
        message: 'A redirect URL is required'
      });

      configOverrides.SECURITY_PAGES_ENABLED = true;
      await expect(
        service.sendEmailVerification(
          authUser(),
          undefined,
          VerificationType.Manual
        )
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidRedirectUrl });
      expect(securityStore.generateOneTimeToken).not.toHaveBeenCalled();
    });
  });

  describe('verifyEmailAddress', () => {
    test('marks the email of the token user as verified', async () => {
      await expect(service.verifyEmailAddress('ott')).resolves.toBe(
        'E-mail address verified'
      );

      expect(securityStore.useOneTimeToken).toHaveBeenCalledWith(
        'ott',
        OneTimeTokenPurpose.EmailVerification
      );
      expect(authService.updateAuthUser).toHaveBeenCalledWith(1, {
        verifiedEmail: true
      });
    });

    test('rejects a disabled or missing user', async () => {
      authService.findById.mockResolvedValue(authUser({ enabled: false }));
      await expect(service.verifyEmailAddress('ott')).rejects.toMatchObject({
        code: ErrorCode.AuthUserNotFound
      });

      authService.findById.mockResolvedValue(null);
      await expect(service.verifyEmailAddress('ott')).rejects.toMatchObject({
        code: ErrorCode.AuthUserNotFound
      });
      expect(authService.updateAuthUser).not.toHaveBeenCalled();
    });

    test('rejects an email that is already verified', async () => {
      authService.findById.mockResolvedValue(authUser({ verifiedEmail: true }));

      await expect(service.verifyEmailAddress('ott')).rejects.toMatchObject({
        code: ErrorCode.AccountEmailAlreadyVerified
      });
    });

    test('propagates an invalid token', async () => {
      securityStore.useOneTimeToken.mockRejectedValue(
        new AuthError(ErrorCode.AuthInvalidToken, 'Invalid token')
      );

      await expect(service.verifyEmailAddress('ott')).rejects.toThrow(
        'Invalid token'
      );
      expect(authService.updateAuthUser).not.toHaveBeenCalled();
    });

    test('verifies only the address the token was sent to', async () => {
      tokenData.email = 'user@test.com';
      authService.findById.mockResolvedValue(
        authUser({ email: 'changed@test.com' })
      );

      await expect(service.verifyEmailAddress('ott')).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidToken
      });
      expect(authService.updateAuthUser).not.toHaveBeenCalled();

      authService.findById.mockResolvedValue(authUser());
      await expect(service.verifyEmailAddress('ott')).resolves.toBe(
        'E-mail address verified'
      );
    });

    test('verifies the address the token was sent to in another letter case', async () => {
      tokenData.email = 'User@Test.com';

      await expect(service.verifyEmailAddress('ott')).resolves.toBe(
        'E-mail address verified'
      );
    });
  });

  describe('verifyEmailAddressRedirect', () => {
    test('verifies the email and returns the redirect URL', async () => {
      await expect(service.verifyEmailAddressRedirect('ott')).resolves.toEqual({
        redirectUrl: 'https://app.test/verified?',
        status: 'ok',
        message: 'E-mail address verified'
      });
      expect(authService.updateAuthUser).toHaveBeenCalledWith(1, {
        verifiedEmail: true
      });
    });

    test('appends to a redirect URL that has a query', async () => {
      tokenData.redirectToUrl = 'https://app.test/verified?lang=en';

      const result = await service.verifyEmailAddressRedirect('ott');

      expect(result.redirectUrl).toBe('https://app.test/verified?lang=en&');
    });

    test('returns no redirect URL for a verification sent without one', async () => {
      delete tokenData.redirectToUrl;

      await expect(service.verifyEmailAddressRedirect('ott')).resolves.toEqual({
        redirectUrl: undefined,
        status: 'ok',
        message: 'E-mail address verified'
      });
    });

    test('reports a disabled user as an error', async () => {
      authService.findById.mockResolvedValue(authUser({ enabled: false }));

      const result = await service.verifyEmailAddressRedirect('ott');

      expect(result.status).toBe('error');
      expect(authService.updateAuthUser).not.toHaveBeenCalled();
    });

    test('reports an address changed since the token was sent as an error', async () => {
      tokenData.email = 'user@test.com';
      authService.findById.mockResolvedValue(
        authUser({ email: 'changed@test.com' })
      );

      const result = await service.verifyEmailAddressRedirect('ott');

      expect(result).toMatchObject({
        status: 'error',
        message: 'The email address changed since the verification was sent'
      });
      expect(authService.updateAuthUser).not.toHaveBeenCalled();
    });

    test('reports an already verified email as an error', async () => {
      authService.findById.mockResolvedValue(authUser({ verifiedEmail: true }));

      const result = await service.verifyEmailAddressRedirect('ott');

      expect(result).toMatchObject({
        status: 'error',
        message: 'Email address is already verified'
      });
    });
  });

  describe('sendResetPassword', () => {
    test('emails a reset link with a password reset token', async () => {
      await expect(
        service.sendResetPassword('user@test.com', 'https://app.test/reset')
      ).resolves.toBe('Password reset email sent');

      expect(securityStore.generateOneTimeToken).toHaveBeenCalledWith(
        OneTimeTokenPurpose.PasswordReset,
        {
          authUserId: 1,
          authSource: AuthSource.Password,
          passwordDigest: makeHash('hash'),
          email: 'user@test.com'
        },
        accountConfig.RESET_PASSWORD_TOKEN_TTL
      );
      expect(lastEmail().template).toBe('emails/password-reset');
      expect(lastEmail().data.link).toMatch(
        /https:\/\/app\.test\/reset\?token=ott$/
      );
    });

    test('renders the email in the given locale', async () => {
      await service.sendResetPassword(
        'user@test.com',
        'https://app.test/reset',
        'de'
      );

      expect(lastEmail().locale).toBe('de');
    });

    test('sends the plain text of the translations without the template engine', async () => {
      await createService(true, false).sendResetPassword(
        'user@test.com',
        'https://app.test/reset'
      );

      const email = sendPlainEmail.mock.calls[0][0];
      expect(email.subject).toBe('Password reset request');
      expect(email.text).toContain('\n\nhttps://app.test/reset?token=ott\n\n');
      expect(email.text).toContain('you can safely ignore this email.');
    });

    test.each([
      ['an unknown user', null],
      ['a disabled user', authUser({ enabled: false, passwordHash: 'hash' })],
      ['a user without a password', authUser()]
    ])(
      'answers %s like any other user without sending an email',
      async (_, user) => {
        authService.findByUsername.mockResolvedValue(user);

        await expect(
          service.sendResetPassword('user@test.com', 'https://app.test/reset')
        ).resolves.toBe('Password reset email sent');

        expect(securityStore.generateOneTimeToken).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
      }
    );

    test('rejects a redirect to a host that is not allowed', async () => {
      await expect(
        service.sendResetPassword('user@test.com', 'https://evil.test/reset')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidRedirectUrl });
      expect(securityStore.generateOneTimeToken).not.toHaveBeenCalled();
    });

    test('rejects a redirect that is not allowed for an unknown user too', async () => {
      authService.findByUsername.mockResolvedValue(null);

      await expect(
        service.sendResetPassword('nobody@test.com', 'https://evil.test/reset')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidRedirectUrl });
    });

    test('is not supported without the mailer', async () => {
      await expect(
        createService(false).sendResetPassword(
          'user@test.com',
          'https://app.test/reset'
        )
      ).rejects.toMatchObject({ code: ErrorCode.AccountFeatureUnavailable });
    });

    test('emails a link to the password reset page without a redirect URL', async () => {
      configOverrides.SECURITY_PAGES_ENABLED = true;

      await service.sendResetPassword('user@test.com');

      expect(lastEmail().data.link).toMatch(
        /^http:\/\/api\.test\/auth\/reset-password\?token=ott$/
      );
    });

    test('links the password reset page in the locale of the email', async () => {
      configOverrides.SECURITY_PAGES_ENABLED = true;

      await service.sendResetPassword('user@test.com', undefined, 'de-AT');
      expect(lastEmail().data.link).toBe(
        'http://api.test/auth/reset-password?locale=de-AT&token=ott'
      );

      // A redirect URL of the client is left as given
      await service.sendResetPassword(
        'user@test.com',
        'https://app.test/reset',
        'de-AT'
      );
      expect(lastEmail().data.link).toBe('https://app.test/reset?token=ott');
    });

    test('requires a redirect URL while the pages cannot reset a password', async () => {
      configOverrides.SECURITY_PAGES_ENABLED = true;
      // The form of the page cannot render the bot check without its site key
      configOverrides.SECURITY_RECAPTCHA_ENABLED = true;

      await expect(
        service.sendResetPassword('user@test.com')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidRedirectUrl });
      await expect(
        service.sendResetPassword('user@test.com', 'https://app.test/reset')
      ).resolves.toBe('Password reset email sent');
    });

    test('requires a redirect URL without the pages', async () => {
      await expect(
        service.sendResetPassword('user@test.com')
      ).rejects.toMatchObject({
        code: ErrorCode.AuthInvalidRedirectUrl,
        message: 'A redirect URL is required'
      });
      expect(securityStore.generateOneTimeToken).not.toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    beforeEach(() => {
      authService.findById.mockResolvedValue(
        authUser({ passwordHash: 'hash' })
      );
    });

    test('stores the hash of the new password and logs the user out', async () => {
      await expect(service.resetPassword('ott', STRONG_PASSWORD)).resolves.toBe(
        'Password reset successfully'
      );

      expect(securityStore.useOneTimeToken).toHaveBeenCalledWith(
        'ott',
        OneTimeTokenPurpose.PasswordReset
      );
      const [id, data] = authService.updateAuthUser.mock.calls[0];
      expect(id).toBe(1);
      expect(data.logoutAt).toBeInstanceOf(Date);
      await expect(
        checkPassword(STRONG_PASSWORD, data.passwordHash)
      ).resolves.toBe(true);
      expect(forgetAll).toHaveBeenCalledWith(1);
      expect(data.verifiedEmail).toBe(true);
      expect(unlinkConnectedAccounts).toHaveBeenCalledWith(
        expect.objectContaining({ id: 1 })
      );
    });

    test('keeps the provider accounts of a verified address', async () => {
      authService.findById.mockResolvedValue(
        authUser({ passwordHash: 'hash', verifiedEmail: true })
      );

      await service.resetPassword('ott', STRONG_PASSWORD);

      expect(unlinkConnectedAccounts).not.toHaveBeenCalled();
    });

    test('rejects a weak password without using the token', async () => {
      await expect(service.resetPassword('ott', 'weak')).rejects.toMatchObject({
        code: ErrorCode.AuthPasswordWeak
      });
      expect(securityStore.useOneTimeToken).not.toHaveBeenCalled();
    });

    test('rejects a disabled user', async () => {
      authService.findById.mockResolvedValue(
        authUser({ enabled: false, passwordHash: 'hash' })
      );

      await expect(
        service.resetPassword('ott', STRONG_PASSWORD)
      ).rejects.toMatchObject({ code: ErrorCode.AuthUserNotFound });
      expect(authService.updateAuthUser).not.toHaveBeenCalled();
    });

    test('rejects a user without a password', async () => {
      authService.findById.mockResolvedValue(authUser());

      await expect(
        service.resetPassword('ott', STRONG_PASSWORD)
      ).rejects.toMatchObject({ code: ErrorCode.AccountPasswordNotSet });
    });

    test('rejects a token sent before the password changed', async () => {
      tokenData = {
        authUserId: 1,
        authSource: AuthSource.Password,
        passwordDigest: makeHash('previous-hash')
      };

      await expect(
        service.resetPassword('ott', STRONG_PASSWORD)
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidToken });
      expect(authService.updateAuthUser).not.toHaveBeenCalled();

      tokenData.passwordDigest = makeHash('hash');
      await expect(service.resetPassword('ott', STRONG_PASSWORD)).resolves.toBe(
        'Password reset successfully'
      );
    });

    test('rejects a token sent to an address the user changed since', async () => {
      tokenData = {
        authUserId: 1,
        authSource: AuthSource.Password,
        passwordDigest: makeHash('hash'),
        email: 'previous@test.com'
      };

      await expect(
        service.resetPassword('ott', STRONG_PASSWORD)
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidToken });
      expect(authService.updateAuthUser).not.toHaveBeenCalled();

      tokenData.email = 'user@test.com';
      await expect(service.resetPassword('ott', STRONG_PASSWORD)).resolves.toBe(
        'Password reset successfully'
      );
    });
  });

  describe('sendPhoneVerification', () => {
    beforeEach(() => {
      // The texts of the translations, the templates are tested with sendAccountSms
      hasTemplate.mockResolvedValue(false);
    });

    test('texts a code to the phone number and stores only its hash', async () => {
      const result = await service.sendPhoneVerification(
        authUser(),
        '+385911234567'
      );

      const { to, text } = sendSms.mock.calls[0][0];
      const code = text.match(/^(\d{6}) is your /)[1];
      expect(to).toBe('+385911234567');
      expect(text).toMatch(
        /phone verification code\. It expires in 10 minutes\.$/
      );
      expect(securityStore.generateOneTimeToken).toHaveBeenCalledWith(
        OneTimeTokenPurpose.PhoneVerification,
        {
          authUserId: 1,
          phone: '+385911234567',
          currentPhone: null,
          codeHash: makeHash(code),
          attempts: 0
        },
        accountConfig.VERIFY_PHONE_CODE_TTL
      );
      expect(result).toEqual({
        challengeId: 'ott',
        expiresIn: accountConfig.VERIFY_PHONE_CODE_TTL
      });
    });

    test('sends a code to change a verified phone number', async () => {
      await service.sendPhoneVerification(
        authUser({ phone: '+385911111111', verifiedPhone: true }),
        '+385912222222'
      );

      expect(sendSms.mock.calls[0][0].to).toBe('+385912222222');
    });

    test('sends the code to the stored phone number of the user', async () => {
      await service.sendPhoneVerification(
        authUser({ phone: '+385911111111', verifiedPhone: false })
      );

      expect(sendSms.mock.calls[0][0].to).toBe('+385911111111');
      expect(securityStore.generateOneTimeToken).toHaveBeenCalledWith(
        OneTimeTokenPurpose.PhoneVerification,
        expect.objectContaining({ phone: '+385911111111' }),
        accountConfig.VERIFY_PHONE_CODE_TTL
      );
    });

    test('rejects a user without a phone number to verify', async () => {
      await expect(
        service.sendPhoneVerification(authUser({ phone: null }))
      ).rejects.toMatchObject({ code: ErrorCode.AccountPhoneNotSet });
      expect(sendSms).not.toHaveBeenCalled();
    });

    test('rejects the verified phone number of the user', async () => {
      await expect(
        service.sendPhoneVerification(
          authUser({ phone: '+385911234567', verifiedPhone: true }),
          '+385911234567'
        )
      ).rejects.toMatchObject({ code: ErrorCode.AccountPhoneAlreadyVerified });
      expect(sendSms).not.toHaveBeenCalled();
    });

    test('is not supported without an SMS sender', async () => {
      await expect(
        createService(true, true, false).sendPhoneVerification(
          authUser(),
          '+385911234567'
        )
      ).rejects.toMatchObject({ code: ErrorCode.AccountFeatureUnavailable });
    });
  });

  describe('verifyPhone', () => {
    beforeEach(() => {
      tokenData = {
        authUserId: 1,
        phone: '+385911234567',
        codeHash: makeHash('123456'),
        attempts: 0
      };
    });

    test('sets the verified phone number of the user', async () => {
      await expect(
        service.verifyPhone(authUser(), 'challenge', '123456')
      ).resolves.toBe('Phone number verified');

      expect(securityStore.useOneTimeToken).toHaveBeenCalledWith(
        'challenge',
        OneTimeTokenPurpose.PhoneVerification,
        expect.any(Function)
      );
      expect(authService.updateAuthUser).toHaveBeenCalledWith(1, {
        phone: '+385911234567',
        verifiedPhone: true
      });
    });

    test('removes the SMS method of a changed phone number', async () => {
      const user = authUser({ phone: '+385910000000' });

      await service.verifyPhone(user, 'challenge', '123456');

      expect(removeSmsMethod).toHaveBeenCalledWith(user);
    });

    test('keeps the SMS method of the same phone number', async () => {
      await service.verifyPhone(
        authUser({ phone: '+385911234567' }),
        'challenge',
        '123456'
      );

      expect(removeSmsMethod).not.toHaveBeenCalled();
    });

    test('counts a wrong code', async () => {
      await expect(
        service.verifyPhone(authUser(), 'challenge', '654321')
      ).rejects.toMatchObject({
        code: ErrorCode.AccountTwoFactorCodeInvalid,
        details: { attemptsLeft: 4 }
      });
      expect(tokenData.attempts).toBe(1);
      expect(authService.updateAuthUser).not.toHaveBeenCalled();
    });

    test('rejects the challenge of another user', async () => {
      await expect(
        service.verifyPhone(authUser({ id: 2 }), 'challenge', '123456')
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidToken });
    });

    test('rejects a code sent before the phone number of the user changed', async () => {
      tokenData.currentPhone = '+385910000000';

      await expect(
        service.verifyPhone(
          authUser({ phone: '+385919999999' }),
          'challenge',
          '123456'
        )
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidToken });
      expect(authService.updateAuthUser).not.toHaveBeenCalled();

      await expect(
        service.verifyPhone(
          authUser({ phone: '+385910000000' }),
          'challenge',
          '123456'
        )
      ).resolves.toBe('Phone number verified');
    });

    test('rejects a code sent to a user without a phone number who has one since', async () => {
      tokenData.currentPhone = null;

      await expect(
        service.verifyPhone(
          authUser({ phone: '+385919999999' }),
          'challenge',
          '123456'
        )
      ).rejects.toMatchObject({ code: ErrorCode.AuthInvalidToken });

      await expect(
        service.verifyPhone(authUser(), 'challenge', '123456')
      ).resolves.toBe('Phone number verified');
    });
  });
});
