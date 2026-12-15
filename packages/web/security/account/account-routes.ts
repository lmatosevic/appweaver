import { AuthType, isAppweaverError } from '@appweaver/common';
import { accountConfig, authPagesConfig } from '../security-config';
import {
  resetPasswordSchema,
  sendEmailVerificationSchema,
  sendPhoneVerificationSchema,
  sendResetPasswordSchema,
  verifyEmailRedirectSchema,
  verifyEmailSchema,
  verifyPhoneSchema
} from './account-schema';
import { AccountService } from './account-service';
import { EmailService, inject, SmsService } from '@appweaver/core';
import { Server } from '../../types/server';
import { sendEmailVerified } from '../pages/auth-page-routes';

/**
 * Registers the account routes: email and phone verification, and password reset, each with its config enabled and
 * the service sending its messages, a mailer for the email ones and an SMS sender for the phone ones.
 *
 * @param {Server} server - The server to register the routes on.
 */
export function accountRoutes(server: Server): void {
  const { authenticate, currentUser, recaptcha, turnstile } = server;

  // The bot checks enabled in the config, verified on the password reset routes
  const captcha = [recaptcha, turnstile].filter((hook) => hook !== undefined);

  const accountService = inject(AccountService);

  // Without the service sending their messages the routes could only answer 501
  const emailService = inject(EmailService, false);
  const smsService = inject(SmsService, false);

  if (accountConfig.VERIFY_EMAIL_ENABLED && emailService) {
    server.post(
      '/send-verify-email',
      {
        schema: sendEmailVerificationSchema,
        onRequest: authenticate(),
        config: {
          rateLimit: {
            secure: true,
            max: 10,
            timeWindow: 900000 // 15 minutes
          }
        }
      },
      async (request, reply) => {
        const authUser = currentUser();

        const message = await accountService.sendEmailVerification(
          authUser,
          request.body.redirectToUrl,
          request.body.verificationType
        );

        return reply.send({ message });
      }
    );

    server.post(
      '/verify-email',
      {
        schema: verifyEmailSchema,
        config: {
          rateLimit: {
            max: 12
          }
        }
      },
      async (request, reply) => {
        const message = await accountService.verifyEmailAddress(
          request.body.token
        );

        return reply.send({ message });
      }
    );

    server.get(
      '/verify-email-redirect',
      {
        schema: verifyEmailRedirectSchema,
        config: {
          rateLimit: {
            max: 12
          }
        }
      },
      async (request, reply) => {
        let result;
        try {
          result = await accountService.verifyEmailAddressRedirect(
            request.query.token
          );
        } catch (e) {
          // The link of an email is opened in a browser, told on a page when the application serves them
          if (!authPagesConfig.ENABLED || !isAppweaverError(e)) {
            throw e;
          }
          return sendEmailVerified(request, reply, false);
        }
        const { redirectUrl, status, message } = result;
        if (redirectUrl === undefined) {
          return sendEmailVerified(request, reply, status === 'ok');
        }

        return reply.redirect(
          `${redirectUrl}status=${status}&message=${message}`
        );
      }
    );
  }

  if (accountConfig.RESET_PASSWORD_ENABLED && emailService) {
    server.post(
      '/send-reset-password',
      {
        schema: sendResetPasswordSchema,
        onRequest: captcha,
        config: {
          recaptchaAction: 'send-reset-password',
          turnstileAction: 'send-reset-password',
          rateLimit: {
            secure: true,
            max: 10,
            timeWindow: 900000 // 15 minutes
          }
        }
      },
      async (request, reply) => {
        const message = await accountService.sendResetPassword(
          request.body.email,
          request.body.redirectToUrl
        );

        return reply.send({ message });
      }
    );

    server.post(
      '/reset-password',
      {
        schema: resetPasswordSchema,
        onRequest: captcha,
        config: {
          recaptchaAction: 'reset-password',
          turnstileAction: 'reset-password',
          rateLimit: {
            max: 12
          }
        }
      },
      async (request, reply) => {
        const message = await accountService.resetPassword(
          request.body.token,
          request.body.newPassword
        );

        return reply.send({ message });
      }
    );
  }

  if (accountConfig.VERIFY_PHONE_ENABLED && smsService) {
    server.post(
      '/send-verify-phone',
      {
        schema: sendPhoneVerificationSchema,
        onRequest: authenticate([AuthType.Jwt]),
        config: {
          rateLimit: {
            secure: true,
            max: 5,
            timeWindow: 900000 // 15 minutes
          }
        }
      },
      async (request, reply) => {
        const response = await accountService.sendPhoneVerification(
          currentUser(),
          request.body.phone
        );

        return reply.send(response);
      }
    );

    server.post(
      '/verify-phone',
      {
        schema: verifyPhoneSchema,
        onRequest: authenticate([AuthType.Jwt]),
        config: {
          rateLimit: {
            secure: true,
            max: 12
          }
        }
      },
      async (request, reply) => {
        const message = await accountService.verifyPhone(
          currentUser(),
          request.body.challengeId,
          request.body.code
        );

        return reply.send({ message });
      }
    );
  }
}
