import { FastifyReply, FastifyRequest } from 'fastify';
import {
  ErrorCode,
  isAppweaverError,
  OneTimeTokenPurpose,
  SecurityStore
} from '@appweaver/common';
import { inject } from '@appweaver/core';
import { validateRedirectUrl } from '../access-util';
import { AccountService } from '../account/account-service';
import { AuthService } from '../auth-service';
import {
  authPagesConfig,
  oauth2Config,
  securityConfig
} from '../security-config';
import { OneTimeTokenData } from '../../types/http-auth';
import { Server } from '../../types/server';
import { requestLocale, sendAuthPage, translate } from './auth-pages';
import { browserId, verifyPageCaptcha } from './page-security';
import { authPagePath, authPageUrl } from './page-util';
import {
  pageRoute,
  registerFormParser,
  registerSignInFlow,
  registerSignInRoutes,
  RESET_CAPTCHA_ACTIONS,
  resetCaptcha,
  resetPasswordOffered,
  sendError,
  startSignIn,
  useFormState
} from './sign-in-flow';

/** The flow of the sign-in page of the application, ending with a redirect to its client. */
const REDIRECT_FLOW = 'redirect';

/** A sign-in of the page: where it redirects to, and the PKCE challenge the exchange of its token must answer. */
type RedirectSignIn = {
  redirectToUrl: string;
  codeChallenge?: string;
};

/** The state of the form asking for a password reset, or of the one setting the password with the token of a link. */
type AccountFormState = {
  step: 'forgotPassword' | 'resetPassword';
  browser: string;
  token?: string;
};

type Fields = Record<string, string | undefined>;

/**
 * Registers the pages of `security.pages`, in a scope parsing the bodies of their forms: the sign-in
 * (`GET <security.routePrefix>/sign-in?redirectToUrl=`), ending with a redirect to the given URL with a one-time
 * token the client exchanges at `/exchange-token`, and with the password reset and a mailer, the pages asking for
 * (`/forgot-password`) and setting (`/reset-password?token=`) a new password. Each page takes a `locale` query,
 * which its links and forms keep.
 *
 * @param {Server} server - The scope the pages are registered in.
 */
export function authPageRoutes(server: Server): void {
  registerSignInFlow<RedirectSignIn>({
    name: REDIRECT_FLOW,
    providers: authPagesConfig.PROVIDERS,
    password: authPagesConfig.PASSWORD_ENABLED,
    complete: async (_, reply, data, result) => {
      const authUser = await inject(AuthService).findById(result.authUserId);
      // Exchanged for the tokens of the scope of the user, a user who passed 2FA not challenged again, unless their
      // email address changed since
      const token = await inject(
        SecurityStore
      ).generateOneTimeToken<OneTimeTokenData>(
        OneTimeTokenPurpose.Authentication,
        {
          authUserId: result.authUserId,
          authSource: result.authSource,
          ...(authUser ? { email: authUser.email } : {}),
          ...(result.twoFactorVerified ? { twoFactorVerified: true } : {}),
          ...(data.codeChallenge ? { codeChallenge: data.codeChallenge } : {})
        },
        securityConfig.EXCHANGE_TOKEN_TTL
      );
      const separator = data.redirectToUrl.includes('?') ? '&' : '?';
      return reply.redirect(`${data.redirectToUrl}${separator}token=${token}`);
    },
    // Told nothing of the account, the user signs in again
    deny: (request, reply, data) =>
      startSignIn(request, reply, REDIRECT_FLOW, data, {
        error: translate('auth.signIn.failed', requestLocale(request)),
        status: 400
      })
  });
  registerSignInRoutes(server);
  // Also when another module registered the routes of the sign-in in its own scope
  registerFormParser(server);
  pageRoute(server, 'GET', authPagePath('sign-in'), signInPage);

  if (resetPasswordOffered()) {
    pageRoute(
      server,
      'GET',
      authPagePath('forgot-password'),
      (request, reply) => forgotPasswordPage(request, reply)
    );
    // Sends an email, so limited like the API route sending it
    pageRoute(server, 'POST', authPagePath('forgot-password'), forgotPassword, {
      max: 10,
      secure: true,
      timeWindow: 900000
    });
    pageRoute(server, 'GET', authPagePath('reset-password'), (request, reply) =>
      resetPasswordPage(request, reply, (request.query as Fields).token ?? '')
    );
    pageRoute(server, 'POST', authPagePath('reset-password'), resetPassword, {
      max: 12
    });
  }
}

/**
 * Sends the `message` page telling whether the link of a verification email verified its address.
 *
 * @param {FastifyRequest} request - The request of the link.
 * @param {FastifyReply} reply - The reply.
 * @param {boolean} verified - Whether the address was verified.
 * @return {Promise<FastifyReply>} The reply.
 */
export function sendEmailVerified(
  request: FastifyRequest,
  reply: FastifyReply,
  verified: boolean
): Promise<FastifyReply> {
  const locale = requestLocale(request);
  const title = translate('auth.verifyEmail.title', locale);
  return verified
    ? sendAuthPage(
        reply,
        'message',
        { title, message: translate('auth.verifyEmail.verified', locale) },
        { locale }
      )
    : sendAuthPage(
        reply,
        'message',
        { title, error: translate('auth.verifyEmail.failed', locale) },
        { locale, status: 400 }
      );
}

/** Asks the user to sign in, for a client of an allowed redirect URL. */
async function signInPage(request: FastifyRequest, reply: FastifyReply) {
  const { redirectToUrl = '', codeChallenge } = request.query as Fields;
  if (
    !validateRedirectUrl(redirectToUrl).valid ||
    // An S256 challenge (RFC 7636)
    (codeChallenge !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge))
  ) {
    return sendError(reply, requestLocale(request), 'auth.error.invalid');
  }
  return startSignIn(request, reply, REDIRECT_FLOW, {
    redirectToUrl,
    ...(codeChallenge ? { codeChallenge } : {})
  } satisfies RedirectSignIn);
}

/** Sends the form of an account page, with a new single-use state bound to the browser. */
async function accountPage(
  request: FastifyRequest,
  reply: FastifyReply,
  page: 'forgot-password' | 'reset-password',
  state: Omit<AccountFormState, 'browser'>,
  error?: { key: string; status: number; params?: Record<string, string> }
) {
  const locale = requestLocale(request);
  const token = await inject(SecurityStore).generateOneTimeToken(
    OneTimeTokenPurpose.AuthPageForm,
    { ...state, browser: browserId(request, reply) } satisfies AccountFormState,
    oauth2Config.STATE_TTL
  );
  return sendAuthPage(
    reply,
    page,
    {
      action: authPageUrl(page, request),
      state: token,
      error: error && translate(error.key, locale, error.params)
    },
    {
      locale,
      status: error?.status,
      captcha: resetCaptcha(
        page === 'forgot-password'
          ? RESET_CAPTCHA_ACTIONS.send
          : RESET_CAPTCHA_ACTIONS.reset
      )
    }
  );
}

function forgotPasswordPage(
  request: FastifyRequest,
  reply: FastifyReply,
  error?: { key: string; status: number }
) {
  return accountPage(
    request,
    reply,
    'forgot-password',
    { step: 'forgotPassword' },
    error
  );
}

function resetPasswordPage(
  request: FastifyRequest,
  reply: FastifyReply,
  token: string,
  error?: { key: string; status: number; params?: Record<string, string> }
) {
  return accountPage(
    request,
    reply,
    'reset-password',
    { step: 'resetPassword', token },
    error
  );
}

/** The error of a form whose bot check did not pass. */
function captchaError(outcome: 'failed' | 'unavailable') {
  return outcome === 'failed'
    ? { key: 'auth.captcha.failed', status: 400 }
    : { key: 'auth.error.unavailable', status: 503 };
}

/** Emails the link resetting the password, answering the same whether the address is of a user or not. */
async function forgotPassword(request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body ?? {}) as Fields;
  const locale = requestLocale(request);
  const state = await useFormState<AccountFormState>(request);
  if (state?.step !== 'forgotPassword') {
    return sendError(reply, locale, 'auth.error.expired');
  }
  const checked = await verifyPageCaptcha(
    request,
    body,
    resetCaptcha(RESET_CAPTCHA_ACTIONS.send)
  );
  if (checked !== 'ok') {
    return forgotPasswordPage(request, reply, captchaError(checked));
  }
  try {
    await inject(AccountService).sendResetPassword(
      (body.email ?? '').trim(),
      undefined,
      locale
    );
  } catch (e) {
    if (!isAppweaverError(e)) {
      throw e;
    }
    return sendError(reply, locale, 'auth.error.unavailable', 503);
  }
  return sendAuthPage(
    reply,
    'message',
    {
      title: translate('auth.forgotPassword.title', locale),
      message: translate('auth.forgotPassword.sent', locale)
    },
    { locale }
  );
}

/** Sets the new password of the user of a reset link, whose token is used by a password that is accepted. */
async function resetPassword(request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body ?? {}) as Fields;
  const locale = requestLocale(request);
  const state = await useFormState<AccountFormState>(request);
  if (state?.step !== 'resetPassword') {
    return sendError(reply, locale, 'auth.error.expired');
  }
  const token = state.token ?? '';
  const checked = await verifyPageCaptcha(
    request,
    body,
    resetCaptcha(RESET_CAPTCHA_ACTIONS.reset)
  );
  if (checked !== 'ok') {
    return resetPasswordPage(request, reply, token, captchaError(checked));
  }
  if (body.password !== body.confirmPassword) {
    return resetPasswordPage(request, reply, token, {
      key: 'auth.resetPassword.mismatch',
      status: 400
    });
  }
  try {
    await inject(AccountService).resetPassword(token, body.password ?? '');
  } catch (e) {
    if (!isAppweaverError(e)) {
      throw e;
    }
    // A weak password leaves the token of the link unused
    if (e.code === (ErrorCode.AuthPasswordWeak as string)) {
      return resetPasswordPage(request, reply, token, {
        key: 'auth.resetPassword.weak',
        status: 400,
        params: { reason: e.message }
      });
    }
    return sendError(reply, locale, 'auth.resetPassword.expired');
  }
  return sendAuthPage(
    reply,
    'message',
    {
      title: translate('auth.resetPassword.title', locale),
      message: translate('auth.resetPassword.done', locale)
    },
    { locale }
  );
}
