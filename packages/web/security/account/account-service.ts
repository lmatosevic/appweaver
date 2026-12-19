import {
  OneTimeTokenPurpose,
  AuthSource,
  AuthUser,
  createLogger,
  ErrorCode,
  makeHash,
  ResourceId,
  SecurityStore,
  appConfig,
  AccountError,
  AuthError
} from '@appweaver/common';
import { accountConfig, authPagesConfig } from '../security-config';
import { AuthService } from '../auth-service';
import { hashPassword, isSameEmail, validatePassword } from '@appweaver/data';
import { validateRedirectUrl } from '../access-util';
import { inject, EmailService, SmsService } from '@appweaver/core';
import { OneTimeTokenData, PhoneVerificationData } from '../../types/http-auth';
import { TwoFactorService } from '../two-factor/two-factor-service';
import { TrustedDeviceService } from '../two-factor/trusted-device-service';
import { OAuth2Service } from '../oauth2/oauth2-service';
import {
  codeChallengeValidator,
  generateCode,
  matchesCodeHash
} from '../two-factor/utils/code-util';
import { sendAccountEmail } from './utils/account-email';
import { sendAccountSms } from './utils/account-sms';
import { appOrigin, authPagePath } from '../pages/page-util';
import { resetPasswordOffered } from '../pages/sign-in-flow';

const logger = createLogger('security');

type VerifyEmailData = {
  authUserId: ResourceId;
  /** Where the link of the email redirects to, the result page of `security.pages` without */
  redirectToUrl?: string;
  /** The address the token was sent to, which it verifies only while it is still the one of the user */
  email?: string;
};

type ResetPasswordData = OneTimeTokenData & {
  /** The digest of the password hash the token was issued for, so a password changed since then spends it */
  passwordDigest?: string;
  /** The address the token was sent to, which it resets the password of only while it is still the one of the user */
  email?: string;
};

export enum VerificationType {
  Auto = 'auto',
  Manual = 'manual'
}

export class AccountService {
  /** @internal */
  private readonly _authService = inject(AuthService);
  /** @internal */
  private readonly _securityStore = inject(SecurityStore);
  /** @internal */
  private readonly _emailService = inject(EmailService, false);
  /** @internal */
  private readonly _smsService = inject(SmsService, false);
  /** @internal */
  private readonly _twoFactorService = inject(TwoFactorService);
  /** @internal */
  private readonly _trustedDevices = inject(TrustedDeviceService);
  /** Optional, since an application with no OAuth2 provider never registers it.
   * @internal */
  private readonly _oauth2Service = inject(OAuth2Service, false);

  /**
   * Sends an email verification link to the specified user's email address.
   *
   * @param {AuthUser} authUser - The user object for whom the email verification is to be sent.
   * @param {string} [redirectToUrl] - The URL to which the user will be redirected after verifying their email
   * address. Without it, the link of the email shows the result page of `security.pages`.
   * @param {VerificationType} [verificationType=VerificationType.Auto] - The type of verification process to use.
   * Defaults to auto verification.
   * @param {string} [locale] - The locale of the email, rendered from the `emails/verify-email` templates. Defaults to
   * the `LOCALE_DEFAULT` config.
   * @return {Promise<string>} A promise that resolves to a confirmation message upon successful email delivery.
   * @throws {AccountError} `ACCOUNT_FEATURE_UNAVAILABLE` if email verification is not supported.
   * @throws {AccountError} `ACCOUNT_EMAIL_ALREADY_VERIFIED` if the user's email address is already verified.
   * @throws {AuthError} `AUTH_INVALID_REDIRECT_URL` if the provided redirect URL is invalid, or missing without the
   * pages of `security.pages` or for the manual verification.
   */
  public async sendEmailVerification(
    authUser: AuthUser,
    redirectToUrl?: string,
    verificationType: VerificationType = VerificationType.Auto,
    locale?: string
  ): Promise<string> {
    if (!this._emailService) {
      throw new AccountError(
        ErrorCode.AccountFeatureUnavailable,
        'Email verification is not supported',
        { feature: 'email-verification' }
      );
    }

    if (authUser.verifiedEmail) {
      throw new AccountError(
        ErrorCode.AccountEmailAlreadyVerified,
        'Email address is already verified'
      );
    }

    this.checkRedirectUrl(
      redirectToUrl,
      verificationType === VerificationType.Auto
    );

    const token =
      await this._securityStore.generateOneTimeToken<VerifyEmailData>(
        OneTimeTokenPurpose.EmailVerification,
        { authUserId: authUser.id, redirectToUrl, email: authUser.email },
        accountConfig.VERIFY_EMAIL_TOKEN_TTL
      );

    const accountPath = accountConfig.ROUTE_PREFIX.replace(/\/$/, '');

    const verifyLink =
      redirectToUrl === undefined || verificationType === VerificationType.Auto
        ? `${appConfig.HOSTNAME}${accountPath}/verify-email-redirect?token=${token}`
        : `${redirectToUrl}${redirectToUrl.includes('?') ? '&' : '?'}token=${token}`;

    await sendAccountEmail(
      this._emailService,
      {
        to: authUser.email,
        template: 'emails/verify-email',
        data: { email: authUser.email, link: verifyLink },
        locale
      },
      'emails.verifyEmail',
      (t) => [t('emails.verifyEmail.message'), verifyLink]
    );

    logger.debug({ id: authUser.id }, 'Verification email sent');

    return 'Verification email sent';
  }

  /**
   * Verifies the email address associated with a given token and returns a success message. The token verifies only
   * the address it was sent to, so it is rejected once the user changed their address.
   *
   * @param {string} token The one-time token used for email verification.
   * @return {Promise<string>} A confirmation message indicating the email address has been verified.
   * @throws {AuthError} `AUTH_USER_NOT_FOUND` if the authentication user does not exist or is disabled,
   * `AUTH_INVALID_TOKEN` for an invalid token or one sent to another address than the current one of the user.
   * @throws {AccountError} `ACCOUNT_EMAIL_ALREADY_VERIFIED` if the email has already been verified.
   */
  public async verifyEmailAddress(token: string): Promise<string> {
    const { authUserId, email } =
      await this._securityStore.useOneTimeToken<VerifyEmailData>(
        token,
        OneTimeTokenPurpose.EmailVerification
      );

    const authUser = await this._authService.findById(authUserId);
    if (!authUser || !authUser.enabled) {
      throw new AuthError(
        ErrorCode.AuthUserNotFound,
        'Auth user does not exist or is disabled'
      );
    }

    if (!sentTo(authUser, email)) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'The email address changed since the verification was sent'
      );
    }

    if (authUser.verifiedEmail) {
      throw new AccountError(
        ErrorCode.AccountEmailAlreadyVerified,
        'Email address is already verified'
      );
    }

    await this._authService.updateAuthUser(authUserId, { verifiedEmail: true });

    logger.debug({ id: authUserId }, 'Email address verified');

    return 'E-mail address verified';
  }

  /**
   * Verify the email address associated with a one-time token and generates a redirection URL.
   *
   * @param {string} token - The one-time token used to verify the email address.
   * @return {Promise<{ status: 'ok' | 'error'; message: string; redirectUrl?: string }>} An object containing the
   * verification status, a message, and the constructed redirection URL, missing for a verification sent without one,
   * whose result is shown on a page of `security.pages`.
   */
  public async verifyEmailAddressRedirect(token: string): Promise<{
    status: 'ok' | 'error';
    message: string;
    redirectUrl?: string;
  }> {
    const { authUserId, redirectToUrl, email } =
      await this._securityStore.useOneTimeToken<VerifyEmailData>(
        token,
        OneTimeTokenPurpose.EmailVerification
      );

    const redirectUrl =
      redirectToUrl === undefined
        ? undefined
        : `${redirectToUrl}${redirectToUrl.includes('?') ? '&' : '?'}`;

    const authUser = await this._authService.findById(authUserId);
    if (!authUser || !authUser.enabled) {
      return {
        redirectUrl,
        status: 'error',
        message: 'Auth user does not exist or is disabled'
      };
    }

    if (!sentTo(authUser, email)) {
      return {
        redirectUrl,
        status: 'error',
        message: 'The email address changed since the verification was sent'
      };
    }

    if (authUser.verifiedEmail) {
      return {
        redirectUrl,
        status: 'error',
        message: 'Email address is already verified'
      };
    }

    await this._authService.updateAuthUser(authUserId, { verifiedEmail: true });

    return { redirectUrl, status: 'ok', message: 'E-mail address verified' };
  }

  /**
   * Sends a password reset email to the specified email address with a link for resetting the password. The same
   * confirmation is returned whether an email was sent or not, so the response does not reveal which addresses
   * belong to an enabled user with a password.
   *
   * @param {string} email - The email address of the user requesting a password reset.
   * @param {string} [redirectToUrl] - The URL to be appended with a token for the password reset link. Without it,
   * the link leads to the password reset page of `security.pages`, in the locale of the email.
   * @param {string} [locale] - The locale of the email, rendered from the `emails/password-reset` templates. Defaults
   * to the `LOCALE_DEFAULT` config.
   * @return {Promise<string>} A promise that resolves to a confirmation message, also when no user with a password
   * matches the email address and nothing is sent.
   * @throws {AccountError} `ACCOUNT_FEATURE_UNAVAILABLE` if the email service is not configured.
   * @throws {AuthError} `AUTH_INVALID_REDIRECT_URL` if the redirect URL is invalid, or missing without the pages of
   * `security.pages`.
   */
  public async sendResetPassword(
    email: string,
    redirectToUrl?: string,
    locale?: string
  ): Promise<string> {
    const sentMessage = 'Password reset email sent';

    if (!this._emailService) {
      throw new AccountError(
        ErrorCode.AccountFeatureUnavailable,
        'Password reset is not supported',
        { feature: 'password-reset' }
      );
    }

    this.checkRedirectUrl(redirectToUrl, resetPasswordOffered());
    // The page of the link is in the locale of its email
    const resetUrl =
      redirectToUrl ??
      `${appOrigin()}${authPagePath('reset-password')}${locale ? `?locale=${encodeURIComponent(locale)}` : ''}`;

    const authUser = await this._authService.findByUsername(email);
    if (!authUser || !authUser.enabled || !authUser.passwordHash) {
      // Answered the same, so the response tells nothing of the account
      logger.debug(
        { id: authUser?.id },
        'Password reset skipped, no enabled user with a password'
      );
      return sentMessage;
    }

    const token =
      await this._securityStore.generateOneTimeToken<ResetPasswordData>(
        OneTimeTokenPurpose.PasswordReset,
        {
          authUserId: authUser.id,
          authSource: AuthSource.Password,
          passwordDigest: makeHash(authUser.passwordHash),
          email: authUser.email
        },
        accountConfig.RESET_PASSWORD_TOKEN_TTL
      );

    const separator = resetUrl.includes('?') ? '&' : '?';
    const changePasswordLink = `${resetUrl}${separator}token=${token}`;

    await sendAccountEmail(
      this._emailService,
      {
        to: authUser.email,
        template: 'emails/password-reset',
        data: { email: authUser.email, link: changePasswordLink },
        locale
      },
      'emails.passwordReset',
      (t) => [
        t('emails.passwordReset.message'),
        changePasswordLink,
        t('emails.passwordReset.ignore')
      ]
    );

    logger.debug({ id: authUser.id }, 'Password reset email sent');

    return sentMessage;
  }

  /**
   * Resets the password for a user using a one-time token. The token is spent by any change of the password since it
   * was sent, i.e. another reset link used or the password changed, so every outstanding link stops working, and by a
   * change of the email address it was sent to.
   *
   * @param {string} token - The one-time token used for password reset.
   * @param {string} password - The new password to be set for the user.
   * @return {Promise<string>} A message indicating the success of the password reset operation.
   * @throws {AuthError} If the password does not meet the required complexity, if the token is invalid,
   *                     if the user does not exist, if the user is disabled, or if the user does not have
   *                     an existing password to reset.
   */
  public async resetPassword(token: string, password: string): Promise<string> {
    const result = await validatePassword(password);
    if (!result.valid) {
      throw new AuthError(ErrorCode.AuthPasswordWeak, result.message, {
        reason: result.message
      });
    }

    const { authUserId, passwordDigest, email } =
      await this._securityStore.useOneTimeToken<ResetPasswordData>(
        token,
        OneTimeTokenPurpose.PasswordReset
      );

    const authUser = await this._authService.findById(authUserId);
    if (!authUser || !authUser.enabled) {
      throw new AuthError(
        ErrorCode.AuthUserNotFound,
        'Auth user does not exist or is disabled'
      );
    }

    if (!authUser.passwordHash) {
      throw new AccountError(
        ErrorCode.AccountPasswordNotSet,
        'Auth user does not have already set password'
      );
    }

    // The link proves the address it was sent to, never the one the user changed to since
    if (!sentTo(authUser, email)) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'The email address changed since the reset was requested'
      );
    }

    // A reset, a change of the password, or another reset link used since the token was sent spends it
    if (
      passwordDigest !== undefined &&
      passwordDigest !== makeHash(authUser.passwordHash)
    ) {
      throw new AuthError(
        ErrorCode.AuthInvalidToken,
        'The password changed since the reset was requested'
      );
    }

    // The reset proves the address: the provider accounts linked while it was unverified may be someone else's
    if (!authUser.verifiedEmail) {
      await this._oauth2Service?.unlinkConnectedAccounts(authUser);
    }
    await this._authService.updateAuthUser(authUserId, {
      logoutAt: new Date(),
      passwordHash: await hashPassword(password),
      verifiedEmail: true
    });
    await this._trustedDevices.forgetAll(authUserId);

    logger.debug({ id: authUserId }, 'Password reset');

    return 'Password reset successfully';
  }

  /**
   * Sends a code to a phone number by SMS, which {@link verifyPhone} checks to set it as the verified phone number of
   * the user. A new number is verified before it replaces the current one.
   *
   * @param {AuthUser} authUser - The user verifying the phone number.
   * @param {string} [phone] - The phone number in the E.164 format, i.e. `+385911234567`. Defaults to the phone
   * number of the user.
   * @param {string} [locale] - The locale of the message, the `sms.verifyPhone` translation. Defaults to the
   * `LOCALE_DEFAULT` config.
   * @return {Promise<{ challengeId: string; expiresIn: number }>} The id of the challenge and its expiration time.
   * @throws {AccountError} `ACCOUNT_FEATURE_UNAVAILABLE` without an SMS sender, `ACCOUNT_PHONE_NOT_SET` without a
   * number given or stored, `ACCOUNT_PHONE_ALREADY_VERIFIED` for the verified number of the user.
   * @throws {SmsError} `SMS_SEND_FAILED` if the provider rejects the message, i.e. for an invalid number.
   */
  public async sendPhoneVerification(
    authUser: AuthUser,
    phone: string | undefined = authUser.phone ?? undefined,
    locale?: string
  ): Promise<{ challengeId: string; expiresIn: number }> {
    if (!this._smsService) {
      throw new AccountError(
        ErrorCode.AccountFeatureUnavailable,
        'Phone verification is not supported',
        { feature: 'phone-verification' }
      );
    }

    if (!phone) {
      throw new AccountError(
        ErrorCode.AccountPhoneNotSet,
        'No phone number to verify'
      );
    }

    if (authUser.verifiedPhone && authUser.phone === phone) {
      throw new AccountError(
        ErrorCode.AccountPhoneAlreadyVerified,
        'Phone number is already verified'
      );
    }

    const code = generateCode();
    const expiresIn = accountConfig.VERIFY_PHONE_CODE_TTL;
    const challengeId =
      await this._securityStore.generateOneTimeToken<PhoneVerificationData>(
        OneTimeTokenPurpose.PhoneVerification,
        {
          authUserId: authUser.id,
          phone,
          currentPhone: authUser.phone ?? null,
          codeHash: makeHash(code),
          attempts: 0
        },
        expiresIn
      );

    await sendAccountSms(
      this._smsService,
      {
        to: phone,
        template: 'sms/verify-phone',
        code,
        expiresInMinutes: Math.ceil(expiresIn / 60_000),
        locale
      },
      'sms.verifyPhone'
    );

    logger.debug({ id: authUser.id, challengeId }, 'Phone verification sent');

    return { challengeId, expiresIn };
  }

  /**
   * Verifies the code sent by {@link sendPhoneVerification}, setting the phone number as the verified one of the user.
   * A changed number removes the SMS 2FA method of the user, enabled again for the new number. A wrong code counts
   * against the `security.account.twoFactor.maxAttempts` of the challenge, and a change of the phone number of the
   * user since the code was sent revokes it.
   *
   * @param {AuthUser} authUser - The user verifying the phone number.
   * @param {string} challengeId - The id of the challenge.
   * @param {string} code - The code received by SMS.
   * @return {Promise<string>} A confirmation message.
   * @throws {AuthError} `AUTH_INVALID_TOKEN` for an expired challenge or the one of another user.
   * @throws {AccountError} `ACCOUNT_TWO_FACTOR_CODE_INVALID` for a wrong code, `ACCOUNT_TWO_FACTOR_TOO_MANY_ATTEMPTS` for the last
   * wrong code allowed, which revokes the challenge.
   */
  public async verifyPhone(
    authUser: AuthUser,
    challengeId: string,
    code: string
  ): Promise<string> {
    const { phone } =
      await this._securityStore.useOneTimeToken<PhoneVerificationData>(
        challengeId,
        OneTimeTokenPurpose.PhoneVerification,
        codeChallengeValidator(
          authUser.id,
          (data) => matchesCodeHash(data.codeHash, code),
          (data) =>
            data.currentPhone !== undefined &&
            data.currentPhone !== (authUser.phone ?? null)
        )
      );

    if (authUser.phone !== phone) {
      await this._twoFactorService.removeSmsMethod(authUser);
    }

    await this._authService.updateAuthUser(authUser.id, {
      phone,
      verifiedPhone: true
    });

    logger.debug({ id: authUser.id }, 'Phone number verified');

    return 'Phone number verified';
  }

  /**
   * Checks where the link of an account email leads to: an allowed URL, or without one a page of `security.pages`,
   * when the application serves it.
   *
   * @internal
   */
  private checkRedirectUrl(redirectToUrl?: string, page: boolean = true): void {
    if (redirectToUrl === undefined) {
      if (!page || !authPagesConfig.ENABLED) {
        throw new AuthError(
          ErrorCode.AuthInvalidRedirectUrl,
          'A redirect URL is required'
        );
      }
      return;
    }
    const result = validateRedirectUrl(redirectToUrl);
    if (!result.valid) {
      throw new AuthError(ErrorCode.AuthInvalidRedirectUrl, result.message);
    }
  }
}

/**
 * Whether the address of a user is still the one a token was sent to, letter case aside. A token issued without the
 * address, before it was recorded, stands for the current one.
 */
function sentTo(authUser: AuthUser, email?: string): boolean {
  return email === undefined || isSameEmail(email, authUser.email);
}
