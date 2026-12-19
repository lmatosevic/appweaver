import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import {
  appConfig,
  CaptchaConfig,
  ErrorCode,
  isAppweaverError
} from '@appweaver/common';
import { recaptchaVerify } from '../recaptcha';
import { turnstileVerify } from '../turnstile';
import { CAPTCHA_FIELDS, recaptchaPageAction } from './auth-pages';

/** The outcome of the bot checks of a form: passed, failed by its token, or not verified at the moment. */
export type CaptchaOutcome = 'ok' | 'failed' | 'unavailable';

const BROWSER_COOKIE = 'auth-page';

/** The cookie of the pages: bound to the host and never sent over HTTP when the application is served over HTTPS. */
function cookieName(): string {
  return isSecure() ? `__Host-${BROWSER_COOKIE}` : BROWSER_COOKIE;
}

function isSecure(): boolean {
  return appConfig.HOSTNAME.startsWith('https:');
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

/** The cookie of the pages a request came with. */
function readCookie(request: FastifyRequest): string | undefined {
  const name = cookieName();
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return /^[A-Za-z0-9_-]{20,}$/.test(value) ? value : undefined;
    }
  }
  return undefined;
}

/**
 * Identifies the browser a page is sent to, by the cookie of the pages, set on the reply when the request came
 * without it. The states of the forms keep this identifier, so a form is only accepted from the browser it was sent
 * to (see {@link sameBrowser}).
 *
 * @param {FastifyRequest} request - The request of the page.
 * @param {FastifyReply} reply - The reply the cookie is set on.
 * @return {string} The identifier of the browser, the hash of its cookie.
 */
export function browserId(
  request: FastifyRequest,
  reply: FastifyReply
): string {
  let value = readCookie(request);
  if (!value) {
    value = randomBytes(32).toString('base64url');
    reply.header(
      'set-cookie',
      `${cookieName()}=${value}; Path=/; HttpOnly; SameSite=Lax${isSecure() ? '; Secure' : ''}`
    );
  }
  return hash(value);
}

/**
 * Checks that a request comes from the browser a form or a sign-in was sent to, against a cross-site request forgery:
 * another site can neither read the cookie of the pages nor a state bound to it.
 *
 * @param {FastifyRequest} request - The request.
 * @param {string} [browser] - The identifier the state keeps, of {@link browserId}.
 * @return {boolean} Whether the request comes with the cookie of that browser.
 */
export function sameBrowser(
  request: FastifyRequest,
  browser?: string
): boolean {
  const value = readCookie(request);
  if (!value || !browser) {
    return false;
  }
  const actual = Buffer.from(hash(value));
  const expected = Buffer.from(browser);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Whether a browser tells that the request was made by another site (`Sec-Fetch-Site`), which never posts a form of
 * the pages. A client sending no such header, i.e. not a browser, is not refused by it.
 *
 * @param {FastifyRequest} request - The request.
 * @return {boolean} Whether the request is made across sites.
 */
export function isCrossSite(request: FastifyRequest): boolean {
  const site = request.headers['sec-fetch-site'];
  return site !== undefined && site !== 'same-origin' && site !== 'none';
}

/**
 * Verifies the tokens of the bot checks of a form, set in its fields by their scripts.
 *
 * @param {FastifyRequest} request - The request of the form.
 * @param {Record<string, string | undefined>} body - The fields of the form.
 * @param {CaptchaConfig} captcha - The bot checks the form requires.
 * @return {Promise<CaptchaOutcome>} The outcome.
 */
export async function verifyPageCaptcha(
  request: FastifyRequest,
  body: Record<string, string | undefined>,
  captcha: CaptchaConfig
): Promise<CaptchaOutcome> {
  try {
    if (captcha.recaptchaAction) {
      const token = body[CAPTCHA_FIELDS.recaptcha];
      if (!token) {
        return 'failed';
      }
      await recaptchaVerify(
        token,
        request.ip,
        recaptchaPageAction(captcha.recaptchaAction)
      );
    }
    if (captcha.turnstileAction) {
      const token = body[CAPTCHA_FIELDS.turnstile];
      if (!token) {
        return 'failed';
      }
      await turnstileVerify(token, request.ip, captcha.turnstileAction);
    }
  } catch (e) {
    if (!isAppweaverError(e)) {
      throw e;
    }
    return e.code === (ErrorCode.RecaptchaUnavailable as string) ||
      e.code === (ErrorCode.TurnstileUnavailable as string)
      ? 'unavailable'
      : 'failed';
  }
  return 'ok';
}
