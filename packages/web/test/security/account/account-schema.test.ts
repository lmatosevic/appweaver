import { ErrorCode } from '@appweaver/common';
import {
  sendEmailVerificationSchema,
  sendPhoneVerificationSchema,
  sendResetPasswordSchema,
  verifyEmailRedirectSchema
} from '../../../security/account/account-schema';
import { ERROR_CODES_EXTENSION } from '../../../errors';

/** The error codes a schema lists, of every status. */
function errorCodes(schema: { response: Record<string, any> }): string[] {
  return ['4xx', '5xx'].flatMap((range) =>
    Object.values<string[]>(
      schema.response[range]?.[ERROR_CODES_EXTENSION] ?? {}
    ).flat()
  );
}

describe('account-schema', () => {
  test('lists the errors of the queued emails, never the ones of a job waited for', () => {
    for (const schema of [
      sendEmailVerificationSchema,
      sendResetPasswordSchema
    ]) {
      const codes = errorCodes(schema);
      expect(codes).toEqual(
        expect.arrayContaining([
          ErrorCode.MailerSenderMissing,
          ErrorCode.TemplateRenderFailed
        ])
      );
      expect(codes).not.toContain(ErrorCode.QueueJobTimeout);
      expect(codes).not.toContain(ErrorCode.QueueUnavailable);
    }
  });

  test('lists the timeout of the text message the phone verification waits for', () => {
    expect(errorCodes(sendPhoneVerificationSchema)).toEqual(
      expect.arrayContaining([
        ErrorCode.SmsSendFailed,
        ErrorCode.QueueJobTimeout
      ])
    );
  });

  test('lists only the invalid token for the verification redirect', () => {
    const codes = errorCodes(verifyEmailRedirectSchema);

    expect(codes).toContain(ErrorCode.AuthInvalidToken);
    expect(codes).not.toContain(ErrorCode.AuthUserNotFound);
    expect(codes).not.toContain(ErrorCode.AccountEmailAlreadyVerified);
  });
});
