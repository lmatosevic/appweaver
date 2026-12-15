import { FastifyReply, FastifyRequest } from 'fastify';
import {
  AuthScope,
  AuthSource,
  CaptchaConfig,
  createLogger,
  ErrorCode,
  isAppweaverError,
  OneTimeTokenPurpose,
  ResourceId,
  SecurityStore,
  TwoFactorChallengeMethod
} from '@appweaver/common';
import { EmailService, inject, LocaleService } from '@appweaver/core';
import { AuthService } from '../auth-service';
import { authRouteCaptcha } from '../auth-routes';
import { checkLoginRateLimit } from '../login-rate-limit';
import {
  accountConfig,
  authPagesConfig,
  CaptchaAuthRoute,
  oauth2Config,
  recaptchaConfig,
  turnstileConfig
} from '../security-config';
import { TwoFactorService } from '../two-factor/two-factor-service';
import { AuthTokens, JwtPayload } from '../../types/http-auth';
import { Server } from '../../types/server';
import {
  captchaRenderable,
  requestLocale,
  sendAuthPage,
  translate
} from './auth-pages';
import {
  browserId,
  isCrossSite,
  sameBrowser,
  verifyPageCaptcha
} from './page-security';
import { appOrigin, authPagePath, authPageUrl } from './page-util';

const logger = createLogger('security');

/** The challenge method of the recovery codes. */
const RECOVERY = 'Recovery';
/** The errors of a method the user cannot use, leaving the current challenge in place. */
const RETRY_CODES = new Set<string>([
  ErrorCode.AccountTwoFactorMethodUnavailable,
  ErrorCode.AccountTwoFactorMethodNotEnabled,
  ErrorCode.AccountPhoneNotVerified
]);

/** The bot checks of the forms asking for and setting a new password, the ones of their API routes. */
export const RESET_CAPTCHA_ACTIONS = {
  send: 'send-reset-password',
  reset: 'reset-password'
};

/** The user a sign-in of the pages ended with. */
export type SignInResult = {
  authUserId: ResourceId;
  authSource: AuthSource;
  /** `auth`, or `enroll` for a user 2FA is forced for who has no method yet */
  scope: AuthScope;
  /** Whether the user passed a 2FA challenge */
  twoFactorVerified: boolean;
};

/**
 * What signs its users in with the pages: the pages of the application itself (`security.pages`), or another
 * module, i.e. the authorization server of the MCP clients. Its `data` is kept with the single-use states of the
 * sign-in, so it is plain JSON.
 */
export type SignInFlow<T = any> = {
  /** The name the states of its sign-ins keep */
  name: string;
  /** Ends a sign-in, i.e. redirecting to its client with a code. */
  complete: (
    request: FastifyRequest,
    reply: FastifyReply,
    data: T,
    result: SignInResult
  ) => unknown;
  /** Ends a sign-in that failed for a reason the user cannot fix on the page, told in English. */
  deny: (
    request: FastifyRequest,
    reply: FastifyReply,
    data: T,
    reason: string
  ) => unknown;
  /** The OAuth2 providers offered, by name. Default: every enabled one. */
  providers?: string[];
  /** Offer the email and password form. Default: `false`. */
  password?: boolean;
  /** Ask for the password of an account to link and for the 2FA code, otherwise deny these users. Default: `true`. */
  forms?: boolean;
  /** Who asks the user to sign in, shown on the sign-in page. */
  message?: (data: T, locale?: string) => string | undefined;
};

/** A sign-in waiting for its user to come back from an OAuth2 provider. */
type SignInRequest = {
  flow: string;
  data: unknown;
  browser: string;
};

/** The state of a form of a sign-in: the password form, or the password or the 2FA step. */
type SignInState = SignInRequest & {
  step: 'login' | 'password' | 'twoFactor';
  /** The token of the provider sign-in, exchanged with the password */
  token?: string;
  authUserId?: ResourceId;
  authSource?: AuthSource;
  challengeId?: string;
  method?: TwoFactorChallengeMethod;
  destination?: string | null;
  methods?: TwoFactorChallengeMethod[];
};

type Fields = Record<string, string | undefined>;

const flows = new Map<string, SignInFlow>();

/**
 * Registers what signs its users in with the pages, replacing the flow of its name.
 *
 * @param {SignInFlow} flow - The flow.
 */
export function registerSignInFlow<T>(flow: SignInFlow<T>): void {
  flows.set(flow.name, flow);
  if (flow.password && !passwordOffered(flow)) {
    logger.warn(
      { flow: flow.name },
      'The password form of the sign-in is left out: it needs the forms, and the site key of each bot check of the login'
    );
  }
}

/**
 * Tells how the users of a flow may sign in.
 *
 * @param {Server} server - The server, with its OAuth2 providers.
 * @param {string} name - The name of the flow.
 * @return {{ providers: string[]; password: boolean }} The names of the OAuth2 providers offered, and whether the
 * password form is.
 */
export function signInMethods(
  server: Server,
  name: string
): { providers: string[]; password: boolean } {
  const flow = flows.get(name);
  if (!flow) {
    return { providers: [], password: false };
  }
  const allowed = (flow.providers ?? []).map((provider) =>
    provider.toLowerCase()
  );
  return {
    providers: Object.values(AuthSource)
      .filter(
        (source) =>
          source.startsWith('oauth2') &&
          (server as unknown as Record<string, unknown>)[source] !== undefined
      )
      .map((source) => source.replace('oauth2', '').toLowerCase())
      .filter((provider) => !allowed.length || allowed.includes(provider)),
    password: passwordOffered(flow)
  };
}

/**
 * Asks the user to sign in for a flow, with the links of its OAuth2 providers and its password form, each with a
 * single-use state bound to the browser. The flow ends the sign-in with its `complete` or its `deny`.
 *
 * @param {FastifyRequest} request - The request.
 * @param {FastifyReply} reply - The reply.
 * @param {string} name - The name of the flow, registered with {@link registerSignInFlow}.
 * @param {unknown} data - The data of the sign-in the flow ends it with, plain JSON.
 * @param {{ error?: string; status?: number }} [options] - An error shown on the page, and the status of the
 * response.
 * @return {Promise<FastifyReply>} The reply.
 */
export async function startSignIn(
  request: FastifyRequest,
  reply: FastifyReply,
  name: string,
  data: unknown,
  options: { error?: string; status?: number } = {}
): Promise<FastifyReply> {
  const flow = flows.get(name);
  const locale = requestLocale(request);
  const { providers, password } = signInMethods(request.server, name);
  if (!flow || (!providers.length && !password)) {
    logger.warn(
      { flow: name },
      'No OAuth2 provider of security.oauth2 nor the password form to sign the users in'
    );
    return sendError(reply, locale, 'auth.error.unavailable', 503);
  }

  const store = inject(SecurityStore);
  const pending: SignInRequest = {
    flow: name,
    data,
    browser: browserId(request, reply)
  };
  let callbackUrl = '';
  if (providers.length) {
    const token = await store.generateOneTimeToken(
      OneTimeTokenPurpose.SignInRequest,
      pending,
      oauth2Config.STATE_TTL
    );
    const callback = authPageUrl('sign-in/callback', request);
    callbackUrl = `${appOrigin()}${callback}${callback.includes('?') ? '&' : '?'}request=${encodeURIComponent(token)}`;
  }
  const captcha = authRouteCaptcha(CaptchaAuthRoute.Login);
  const form = password
    ? {
        action: authPageUrl('sign-in', request),
        state: await store.generateOneTimeToken(
          OneTimeTokenPurpose.AuthPageForm,
          { ...pending, step: 'login' } satisfies SignInState,
          oauth2Config.STATE_TTL
        ),
        ...(resetPasswordOffered()
          ? { forgotPasswordUrl: authPageUrl('forgot-password', request) }
          : {})
      }
    : {};

  return sendAuthPage(
    reply,
    'sign-in',
    {
      message: flow.message?.(data, locale),
      providers: providers.map((provider) => {
        const key = `auth.signIn.providers.${provider}`;
        return {
          name: provider,
          label: inject(LocaleService).hasTranslation(key, locale)
            ? translate(key, locale)
            : provider,
          url: `${authPagePath(`login/${provider}`)}?redirectToUrl=${encodeURIComponent(callbackUrl)}`
        };
      }),
      ...form,
      error: options.error
    },
    { locale, status: options.status, captcha: password ? captcha : {} }
  );
}

/**
 * Whether the pages asking for and setting a new password are served: with the pages, the password reset, a mailer
 * and the site key of each bot check.
 *
 * @return {boolean} Whether the password can be reset on the pages.
 */
export function resetPasswordOffered(): boolean {
  return (
    authPagesConfig.ENABLED &&
    accountConfig.RESET_PASSWORD_ENABLED &&
    !!inject(EmailService, false) &&
    captchaRenderable(resetCaptcha(RESET_CAPTCHA_ACTIONS.send)) &&
    captchaRenderable(resetCaptcha(RESET_CAPTCHA_ACTIONS.reset))
  );
}

/**
 * The bot checks of a password reset form: every enabled one, as the hooks of its API route.
 *
 * @param {string} action - The action of the form, of `RESET_CAPTCHA_ACTIONS`.
 * @return {CaptchaConfig} The bot checks.
 */
export function resetCaptcha(action: string): CaptchaConfig {
  return {
    ...(recaptchaConfig.ENABLED ? { recaptchaAction: action } : {}),
    ...(turnstileConfig.ENABLED ? { turnstileAction: action } : {})
  };
}

/**
 * Registers the routes every flow shares, once: the forms of a sign-in (`POST <security.routePrefix>/sign-in`) and
 * the return from an OAuth2 provider (`GET <security.routePrefix>/sign-in/callback`). The forms post a URL-encoded
 * body, parsed in the scope of the given server only.
 *
 * @param {Server} server - The scope the routes are registered in.
 */
export function registerSignInRoutes(server: Server): void {
  const url = authPagePath('sign-in');
  if (server.hasRoute({ method: 'POST', url })) {
    return;
  }
  registerFormParser(server);
  // Failing while the rate limiter fails, since it takes passwords and 2FA codes
  pageRoute(server, 'POST', url, signInStep, { max: 12, secure: true });
  pageRoute(server, 'GET', authPagePath('sign-in/callback'), callback);
}

/** Parses the bodies of the forms in a scope. */
export function registerFormParser(server: Server): void {
  if (!server.hasContentTypeParser('application/x-www-form-urlencoded')) {
    server.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string' },
      (_, body: string, done) =>
        done(null, Object.fromEntries(new URLSearchParams(body)))
    );
  }
}

/** Registers a route of the pages, out of the OpenAPI document and never compressed (BREACH). */
export function pageRoute(
  server: Server,
  method: 'GET' | 'POST',
  url: string,
  handler: (request: FastifyRequest, reply: FastifyReply) => unknown,
  rateLimit?: { max: number; secure?: boolean; timeWindow?: number }
): void {
  server.route({
    method,
    url,
    handler,
    schema: { hide: true },
    config: { compress: false, ...(rateLimit ? { rateLimit } : {}) }
  } as never);
}

/**
 * Reads the state of a form of the pages, used once, from the browser the form was sent to.
 *
 * @param {FastifyRequest} request - The request of the form.
 * @return {Promise<T | undefined>} The state, undefined for an unknown or used one, a request of another site or of
 * another browser.
 */
export async function useFormState<T extends { browser: string }>(
  request: FastifyRequest
): Promise<T | undefined> {
  if (isCrossSite(request)) {
    return undefined;
  }
  let state: T;
  try {
    state = await inject(SecurityStore).useOneTimeToken<T>(
      (request.body as Fields | undefined)?.state ?? '',
      OneTimeTokenPurpose.AuthPageForm
    );
  } catch {
    return undefined;
  }
  return sameBrowser(request, state.browser) ? state : undefined;
}

/** Sends the `message` page with an error. */
export function sendError(
  reply: FastifyReply,
  locale: string | undefined,
  key: string,
  status: number = 400
): Promise<FastifyReply> {
  return sendAuthPage(
    reply,
    'message',
    {
      title: translate('auth.error.title', locale),
      error: translate(key, locale)
    },
    { locale, status }
  );
}

/** Signs in a user back from a provider, asking for the password of an account to link first. */
async function callback(request: FastifyRequest, reply: FastifyReply) {
  const query = request.query as Fields;
  const locale = requestLocale(request);
  let pending: SignInRequest;
  try {
    pending = await inject(SecurityStore).useOneTimeToken<SignInRequest>(
      query.request ?? '',
      OneTimeTokenPurpose.SignInRequest
    );
  } catch {
    return sendError(reply, locale, 'auth.error.expired');
  }
  const flow = flows.get(pending.flow);
  // A link of another browser would sign its user in as someone else
  if (!flow || !sameBrowser(request, pending.browser)) {
    return sendError(reply, locale, 'auth.error.expired');
  }
  // Without the forms, the exchange refuses a password it needs
  if (query.passwordRequired === 'true' && flow.forms !== false) {
    return sendStep(reply, locale, {
      ...pending,
      step: 'password',
      token: query.token ?? ''
    });
  }
  return signIn(request, reply, flow, pending, () =>
    inject(AuthService).exchangeToken(query.token ?? '')
  );
}

/** Completes the password form, or the password or the 2FA step of a sign-in. */
async function signInStep(request: FastifyRequest, reply: FastifyReply) {
  const body = (request.body ?? {}) as Fields;
  const locale = requestLocale(request);
  const state = await useFormState<SignInState>(request);
  const flow = state && flows.get(state.flow);
  if (!state || !flow) {
    return sendError(reply, locale, 'auth.error.expired');
  }
  if (state.step === 'login') {
    return passwordLogin(request, reply, flow, state, body);
  }
  if (state.step === 'password') {
    // A wrong password uses the token up, so the user starts again
    return signIn(request, reply, flow, state, () =>
      inject(AuthService).exchangeToken(state.token!, body.password ?? '')
    );
  }

  const authUser = await inject(AuthService).findById(state.authUserId!);
  if (!authUser?.enabled) {
    return flow.deny(
      request,
      reply,
      state.data,
      'The user does not exist or is disabled'
    );
  }
  try {
    if (body.action === 'resend') {
      const method = body.method as TwoFactorChallengeMethod | undefined;
      return await sendChallenge(reply, locale, state, method);
    }
    const { token } = await inject(TwoFactorService).verifyChallenge(
      authUser,
      state.challengeId!,
      body.code ?? ''
    );
    return await signIn(
      request,
      reply,
      flow,
      state,
      () => inject(AuthService).exchangeToken(token),
      true
    );
  } catch (e) {
    if (!isAppweaverError(e)) {
      throw e;
    }
    // A wrong code keeps the challenge for another try, a method the user cannot use keeps the current one
    if (e.code === (ErrorCode.AccountTwoFactorCodeInvalid as string)) {
      return sendStep(
        reply,
        locale,
        state,
        translate('auth.twoFactor.invalid', locale)
      );
    }
    if (RETRY_CODES.has(e.code)) {
      return sendStep(
        reply,
        locale,
        state,
        translate('auth.twoFactor.unavailable', locale)
      );
    }
    return flow.deny(request, reply, state.data, e.message);
  }
}

/**
 * Signs a user in with the password form of the sign-in page, counted with the logins of the API and after its bot
 * checks. A wrong password, a failed bot check or too many sign-ins show the page again with a new state.
 */
async function passwordLogin(
  request: FastifyRequest,
  reply: FastifyReply,
  flow: SignInFlow,
  state: SignInState,
  body: Fields
) {
  const locale = requestLocale(request);
  if (!passwordOffered(flow)) {
    return sendError(reply, locale, 'auth.error.expired');
  }
  const again = (key: string, status: number, retryAfter?: number) => {
    if (retryAfter) {
      reply.header('retry-after', retryAfter);
    }
    return startSignIn(request, reply, flow.name, state.data, {
      error: translate(key, locale),
      status
    });
  };
  let tokens: AuthTokens;
  try {
    await checkLoginRateLimit(request);
    const checked = await verifyPageCaptcha(
      request,
      body,
      authRouteCaptcha(CaptchaAuthRoute.Login)
    );
    if (checked !== 'ok') {
      return await (checked === 'failed'
        ? again('auth.captcha.failed', 400)
        : again('auth.signIn.unavailable', 503));
    }
    tokens = await inject(AuthService).login(
      body.username ?? '',
      body.password ?? ''
    );
  } catch (e) {
    if (!isAppweaverError(e)) {
      throw e;
    }
    const retryAfter = (e.details as { retryAfter?: number } | undefined)
      ?.retryAfter;
    switch (e.code as ErrorCode) {
      case ErrorCode.AuthInvalidCredentials:
        return again('auth.signIn.invalid', 401);
      case ErrorCode.RateLimited:
        return again('auth.signIn.rateLimited', 429, retryAfter);
      case ErrorCode.MemoryUnavailable:
        return again('auth.signIn.unavailable', 503, retryAfter);
      default:
        return flow.deny(request, reply, state.data, e.message);
    }
  }
  return signIn(request, reply, flow, state, async () => tokens);
}

/**
 * Signs the user in with the tokens of an exchange, starting the 2FA challenge of a user who must pass it, otherwise
 * ending the sign-in of the flow.
 */
async function signIn(
  request: FastifyRequest,
  reply: FastifyReply,
  flow: SignInFlow,
  pending: SignInRequest,
  exchange: () => Promise<AuthTokens>,
  twoFactorVerified: boolean = false
) {
  let payload: JwtPayload;
  try {
    // Signs the user in like the OAuth2 login, linking the provider account
    payload = request.server.jwt.decode<JwtPayload>(
      (await exchange()).accessToken
    )!;
  } catch (e) {
    if (!isAppweaverError(e)) {
      logger.error({ err: e }, 'Sign-in of the pages failed');
    }
    return flow.deny(
      request,
      reply,
      pending.data,
      isAppweaverError(e) ? e.message : 'The sign-in failed'
    );
  }
  if (payload.scope === AuthScope.TwoFactor) {
    if (flow.forms === false) {
      return flow.deny(
        request,
        reply,
        pending.data,
        'The user must pass the two-factor authentication'
      );
    }
    try {
      return await sendChallenge(reply, requestLocale(request), {
        flow: pending.flow,
        data: pending.data,
        browser: pending.browser,
        step: 'twoFactor',
        authUserId: payload.sub,
        authSource: payload.source
      });
    } catch (e) {
      // A code that cannot be sent, i.e. too many of them asked for, ends the sign-in on a page
      if (!isAppweaverError(e)) {
        throw e;
      }
      return flow.deny(request, reply, pending.data, e.message);
    }
  }
  return flow.complete(request, reply, pending.data, {
    authUserId: payload.sub,
    authSource: payload.source,
    scope: payload.scope,
    twoFactorVerified
  });
}

/** Sends a 2FA challenge of the method, the default one of the user without, and asks for its code. */
async function sendChallenge(
  reply: FastifyReply,
  locale: string | undefined,
  state: SignInState,
  method?: TwoFactorChallengeMethod
) {
  const authUser = (await inject(AuthService).findById(state.authUserId!))!;
  const challenge = await inject(TwoFactorService).sendChallenge(authUser, {
    method,
    authSource: state.authSource,
    locale
  });
  return sendStep(reply, locale, {
    ...state,
    challengeId: challenge.challengeId,
    method: challenge.method,
    destination: challenge.destination,
    methods: [...challenge.methods, RECOVERY]
  });
}

/** Asks for the password or the 2FA code of a step, its state kept for the single use of the form. */
async function sendStep(
  reply: FastifyReply,
  locale: string | undefined,
  state: SignInState,
  error?: string
) {
  const token = await inject(SecurityStore).generateOneTimeToken(
    OneTimeTokenPurpose.AuthPageForm,
    state,
    oauth2Config.STATE_TTL
  );
  const action = authPageUrl('sign-in', reply.request);
  if (state.step === 'password') {
    return sendAuthPage(
      reply,
      'password',
      { action, state: token, error },
      { locale }
    );
  }
  const hint =
    state.method === RECOVERY
      ? translate('auth.twoFactor.recovery', locale)
      : state.destination
        ? translate('auth.twoFactor.sent', locale, {
            destination: state.destination
          })
        : translate('auth.twoFactor.app', locale);
  return sendAuthPage(
    reply,
    'two-factor',
    {
      action,
      state: token,
      error,
      hint,
      methods: state.methods!.map((value) => ({
        value,
        label: translate(`auth.twoFactor.methods.${value}`, locale),
        selected: value === state.method
      }))
    },
    { locale }
  );
}

/** Whether a flow offers the password form: it posts to the forms, and the login passes its bot checks. */
function passwordOffered(flow: SignInFlow): boolean {
  return (
    !!flow.password &&
    flow.forms !== false &&
    captchaRenderable(authRouteCaptcha(CaptchaAuthRoute.Login))
  );
}
