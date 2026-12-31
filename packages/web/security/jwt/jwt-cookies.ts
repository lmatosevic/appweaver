import { timingSafeEqual } from 'node:crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import {
  appConfig,
  AuthError,
  AuthScope,
  ConfigurationError,
  ErrorCode
} from '@appweaver/common';
import { AuthTokens, JwtPayload } from '../../types/http-auth';
import { authPagePath } from '../pages/page-util';
import { authCookiesConfig } from '../security-config';

/** The header of a request asking for the tokens it is answered as cookies. */
export const AUTH_COOKIES_HEADER = 'x-auth-cookies';

/** The headers a request authenticated by a cookie sends its CSRF token in, the second being the one axios and
 * Angular set from the `XSRF-TOKEN` cookie. */
export const CSRF_HEADERS = ['x-csrf-token', 'x-xsrf-token'];

/** The cookie a script of the site of the API reads the CSRF token from. */
const CSRF_COOKIE = 'XSRF-TOKEN';

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];

/** The requests authenticated by a cookie, answered their tokens as cookies. */
const cookieRequests = new WeakSet<FastifyRequest>();

function isSecure(): boolean {
  return appConfig.HOSTNAME.startsWith('https:');
}

/**
 * The names of the cookies of the tokens. Over HTTPS a `__Host-` cookie is set by this host alone, so no other host
 * of its domain plants tokens of its own in a browser. With `security.cookies.domain` the hosts of the domain share
 * the cookies, which `__Secure-` keeps a plain HTTP response from setting.
 */
function cookieNames(): { access: string; refresh: string } {
  const prefix = !isSecure()
    ? ''
    : authCookiesConfig.DOMAIN
      ? '__Secure-'
      : '__Host-';
  return { access: `${prefix}access_token`, refresh: `${prefix}refresh_token` };
}

/**
 * The path of the cookie of the refresh token: the refresh route as a browser requests it, under the path of
 * `app.hostname`, so no other request carries the token. A `__Host-` cookie is only accepted on every path.
 */
function refreshCookiePath(): string {
  if (isSecure() && !authCookiesConfig.DOMAIN) {
    return '/';
  }
  let base = '';
  try {
    base = new URL(appConfig.HOSTNAME).pathname.replace(/\/+$/, '');
  } catch {
    // Not a URL, so the application is served at the root
  }
  return `${base}${authPagePath('refresh')}`;
}

function readCookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim() || undefined;
    }
  }
  return undefined;
}

function cookie(
  name: string,
  value: string,
  maxAge: number,
  path: string,
  httpOnly: boolean
): string {
  const sameSite = authCookiesConfig.SAME_SITE;
  return [
    `${name}=${value}`,
    `Path=${path}`,
    `Max-Age=${maxAge}`,
    ...(authCookiesConfig.DOMAIN ? [`Domain=${authCookiesConfig.DOMAIN}`] : []),
    ...(httpOnly ? ['HttpOnly'] : []),
    ...(isSecure() ? ['Secure'] : []),
    `SameSite=${sameSite[0].toUpperCase()}${sameSite.slice(1)}`
  ].join('; ');
}

/**
 * Fails the startup with cookies no browser would keep: `SameSite=None` is only accepted on a `Secure` cookie.
 *
 * @throws {ConfigurationError} When `security.cookies.sameSite` is `none` while `app.hostname` is not on HTTPS.
 */
export function validateAuthCookies(): void {
  if (
    authCookiesConfig.ENABLED &&
    authCookiesConfig.SAME_SITE === 'none' &&
    !isSecure()
  ) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      'security.cookies.sameSite "none" needs app.hostname on HTTPS: a browser refuses a SameSite=None cookie that ' +
        'is not Secure'
    );
  }
}

/**
 * The token of the cookie of a request: the refresh token on the refresh route, otherwise the access token. A request
 * with an `Authorization` header is authenticated by it, never by the cookie its browser adds.
 *
 * @param {FastifyRequest} request - The request.
 * @return {string | undefined} The token, `undefined` without the cookie, with an `Authorization` header or while
 * the cookies are disabled.
 */
export function cookieToken(request: FastifyRequest): string | undefined {
  if (!authCookiesConfig.ENABLED || request.headers.authorization) {
    return undefined;
  }
  const names = cookieNames();
  return readCookie(
    request,
    request.routeOptions.url === authPagePath('refresh')
      ? names.refresh
      : names.access
  );
}

/**
 * The token a request is authenticated with: the bearer token of its `Authorization` header, otherwise the one of
 * its cookie.
 *
 * @param {FastifyRequest} request - The request.
 * @return {string | undefined} The token, `undefined` for a request without one or with a malformed header.
 */
export function requestToken(request: FastifyRequest): string | undefined {
  const { authorization } = request.headers;
  // As `hasBearerAuth` tells a bearer token
  if (authorization?.toLowerCase().startsWith('bearer')) {
    const parts = authorization.split(' ');
    return parts.length === 2 ? parts[1] : undefined;
  }
  return cookieToken(request);
}

/**
 * Accepts the token of a cookie a request was authenticated with: a request changing something comes with the CSRF
 * token of its tokens in a header, which another site can neither read nor send. The refresh token is exempt: a
 * refresh forged by another site only replaces the cookies of the browser, and its answer is where a frontend on
 * another origin reads the CSRF token after a reload.
 *
 * @param {FastifyRequest} request - The request, authenticated by a cookie.
 * @param {JwtPayload} payload - The payload of its token.
 * @throws {AuthError} `AUTH_CSRF_INVALID` without the CSRF token of the tokens.
 */
export function acceptCookieToken(
  request: FastifyRequest,
  payload: JwtPayload
): void {
  if (
    !SAFE_METHODS.includes(request.method) &&
    payload.scope !== AuthScope.Refresh
  ) {
    const sent = CSRF_HEADERS.map((name) => request.headers[name]).find(
      (value) => typeof value === 'string'
    );
    const actual = Buffer.from(typeof sent === 'string' ? sent : '');
    const expected = Buffer.from(payload.csrf ?? '');
    if (
      expected.length === 0 ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new AuthError(
        ErrorCode.AuthCsrfInvalid,
        `A request authenticated by a cookie needs its CSRF token in the ${CSRF_HEADERS[0]} header`
      );
    }
  }
  cookieRequests.add(request);
}

/**
 * Whether the tokens a request is answered are set as cookies: the request asked for it with the `x-auth-cookies`
 * header, or was authenticated by a cookie itself.
 *
 * @param {FastifyRequest} request - The request.
 * @return {boolean} Whether its tokens go into cookies.
 */
export function wantsAuthCookies(request: FastifyRequest): boolean {
  if (!authCookiesConfig.ENABLED) {
    return false;
  }
  const header = request.headers[AUTH_COOKIES_HEADER];
  return cookieRequests.has(request) || header === 'true' || header === '1';
}

/**
 * Sets the tokens as cookies of a reply, both out of the reach of scripts, and the CSRF token for the scripts of the
 * site of the API, also in the `x-csrf-token` header for the ones of another origin. The access token cookie outlives
 * its token, so an expired one is still answered `AUTH_TOKEN_EXPIRED` and refreshed. Without a refresh token there is
 * no cookie of it, and the others live as long as the access token.
 *
 * @param {FastifyReply} reply - The reply.
 * @param {AuthTokens} tokens - The tokens.
 * @param {string} csrf - The CSRF token of the tokens, their `csrf` claim.
 */
export function setAuthCookies(
  reply: FastifyReply,
  tokens: AuthTokens,
  csrf: string
): void {
  const names = cookieNames();
  // Without a refresh token (`security.jwt.refreshEnabled`) the cookies live as long as the access token
  const maxAge = tokens.refreshToken
    ? tokens.refreshExpiresIn
    : tokens.expiresIn;
  // Added to the cookies a route set itself
  reply.header('set-cookie', [
    cookie(names.access, tokens.accessToken, maxAge, '/', true),
    ...(tokens.refreshToken
      ? [
          cookie(
            names.refresh,
            tokens.refreshToken,
            maxAge,
            refreshCookiePath(),
            true
          )
        ]
      : []),
    cookie(CSRF_COOKIE, csrf, maxAge, '/', false)
  ]);
  reply.header(CSRF_HEADERS[0], csrf);
}

/**
 * Removes the cookies of the tokens from the browser, for a logout or an ended session. Nothing while the cookies
 * are disabled.
 *
 * @param {FastifyReply} reply - The reply.
 */
export function clearAuthCookies(reply: FastifyReply): void {
  if (!authCookiesConfig.ENABLED) {
    return;
  }
  const names = cookieNames();
  reply.header('set-cookie', [
    cookie(names.access, '', 0, '/', true),
    cookie(names.refresh, '', 0, refreshCookiePath(), true),
    cookie(CSRF_COOKIE, '', 0, '/', false)
  ]);
}

/**
 * Tells the tokens of a sign-in or a refresh in the body of a response.
 *
 * @param {unknown} payload - The body.
 * @return {boolean} Whether it is the tokens.
 */
export function isAuthTokens(payload: unknown): payload is AuthTokens {
  const tokens = payload as Partial<AuthTokens> | null;
  return (
    typeof tokens === 'object' &&
    tokens !== null &&
    typeof tokens.accessToken === 'string' &&
    tokens.accessToken !== '' &&
    typeof tokens.refreshToken === 'string' &&
    typeof tokens.refreshExpiresIn === 'number'
  );
}
