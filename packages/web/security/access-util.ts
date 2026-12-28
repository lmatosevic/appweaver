import { createHash, timingSafeEqual } from 'node:crypto';
import { appConfig, AuthScope, ValidationResult } from '@appweaver/common';
import { accountConfig, securityConfig } from './security-config';

/** The schemes a redirect URL may not have, whatever its host: a link of them runs a script or opens a document. */
const UNSAFE_REDIRECT_PROTOCOLS = [
  'javascript:',
  'vbscript:',
  'data:',
  'blob:',
  'file:'
];

/**
 * Validates a URL and checks if it's allowed based on the configured list of allowed hosts. A URL of a scheme running
 * a script or holding a document (`javascript:`, `vbscript:`, `data:`, `blob:`, `file:`) is never allowed, while the
 * custom schemes of the mobile apps are, by their host.
 *
 * @param {string} url - The URL string to validate.
 * @return {ValidationResult} An object containing validation result and message.
 */
export function validateRedirectUrl(url: string): ValidationResult {
  let checkUrl: URL;
  try {
    checkUrl = new URL(url);
  } catch {
    return {
      valid: false,
      message: `Invalid URL format: ${url}`
    };
  }

  // A link of these schemes runs or holds a document instead of leading to the client, whatever its host
  if (UNSAFE_REDIRECT_PROTOCOLS.includes(checkUrl.protocol)) {
    return {
      valid: false,
      message: `The URL scheme '${checkUrl.protocol}' is not allowed`
    };
  }

  const allowedHosts = securityConfig.ALLOWED_REDIRECT_HOSTS ?? [appHost()];
  if (
    !allowedHosts.includes('*') &&
    !allowedHosts.includes(checkUrl.hostname)
  ) {
    return {
      valid: false,
      message: `The URL hostname '${checkUrl.hostname}' is not allowed`
    };
  }

  return {
    valid: true,
    message: 'URL is valid and allowed'
  };
}

/** The host of `app.hostname`, the one the redirects may lead to by default. */
function appHost(): string {
  try {
    return new URL(appConfig.HOSTNAME).hostname;
  } catch {
    return appConfig.HOSTNAME;
  }
}

/**
 * Checks whether the provided URL is accessible based on the user's JWT payload `scope` property. The URL is the route
 * the request matched (`request.routeOptions.url`), not the URL of the request: the router ignores the case and
 * decodes the path, so a query string, another case or an encoded character would otherwise pass as another path.
 * Both are compared without their query string, case and repeated or trailing slashes.
 *
 * @param {string} url - The route being accessed, i.e. `/auth/refresh`.
 * @param {AuthScope} authScope - The `scope` property from the decoded JWT payload.
 * @return {boolean} Returns true if the URL is accessible based on the scope; false otherwise.
 */
export function checkScopeAccess(url: string, authScope: AuthScope): boolean {
  const securityPrefix = securityConfig.ROUTE_PREFIX.replace(/\/$/, '');
  const accountPrefix = accountConfig.ROUTE_PREFIX.replace(/\/$/, '');

  const refreshPath = `${securityPrefix}/refresh`;
  const twoFactorChallengePath = `${accountPrefix}/two-factor/challenge`;
  const twoFactorVerifyPath = `${accountPrefix}/two-factor/verify`;

  const scopeConfigs: {
    scope: AuthScope;
    allowedPaths?: string[];
    disallowedPaths?: string[];
  }[] = [
    {
      scope: AuthScope.Auth,
      disallowedPaths: [
        refreshPath,
        twoFactorChallengePath,
        twoFactorVerifyPath
      ]
    },
    {
      scope: AuthScope.Refresh,
      allowedPaths: [refreshPath]
    },
    {
      scope: AuthScope.TwoFactor,
      allowedPaths: [twoFactorChallengePath, twoFactorVerifyPath]
    },
    {
      // A forced user without a method: the 2FA setup, the verification of the address or number a method needs
      scope: AuthScope.Enroll,
      allowedPaths: [
        `${accountPrefix}/two-factor/methods`,
        `${accountPrefix}/two-factor/totp/setup`,
        `${accountPrefix}/two-factor/totp/confirm`,
        `${accountPrefix}/send-verify-email`,
        `${accountPrefix}/verify-email`,
        `${accountPrefix}/send-verify-phone`,
        `${accountPrefix}/verify-phone`,
        `${securityPrefix}/logout`,
        `${securityPrefix}/me`
      ]
    }
  ];

  const scopeConfig = scopeConfigs.find(({ scope }) => scope === authScope);
  if (!scopeConfig) {
    return false;
  }

  const path = normalizePath(url);
  const allowed = scopeConfig.allowedPaths?.map(normalizePath);
  const disallowed = scopeConfig.disallowedPaths?.map(normalizePath);

  return (
    (allowed !== undefined && allowed.includes(path)) ||
    (disallowed !== undefined && !disallowed.includes(path))
  );
}

/**
 * Checks whether a token issued for one route of the application (its `aud` claim) may be used on another.
 *
 * @param {string} url - The route being accessed, i.e. `/mcp`.
 * @param {string} [audience] - The URL of the route the token is for, under `app.hostname`.
 * @return {boolean} Whether the route is the audience of the token, or the token has none.
 */
export function checkAudience(url: string, audience?: string): boolean {
  if (audience === undefined) {
    return true;
  }
  const origin = appConfig.HOSTNAME.replace(/\/+$/, '');
  return (
    typeof audience === 'string' &&
    audience.startsWith(`${origin}/`) &&
    normalizePath(audience.slice(origin.length)) === normalizePath(url)
  );
}

/** A path as the router matches it: without its query string, in lower case, without repeated or trailing slashes. */
function normalizePath(url: string): string {
  const path = url
    .split('?')[0]
    .toLowerCase()
    .replace(/\/{2,}/g, '/');
  return path.length > 1 ? path.replace(/\/$/, '') : path;
}

/**
 * Checks a PKCE code verifier against the `S256` challenge it was made for (RFC 7636).
 *
 * @param {unknown} verifier - The code verifier of the exchange.
 * @param {string} challenge - The code challenge of the request.
 * @return {boolean} Whether they match.
 */
export function verifyCodeChallenge(
  verifier: unknown,
  challenge: string
): boolean {
  if (
    typeof verifier !== 'string' ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
  ) {
    return false;
  }
  const expected = Buffer.from(
    createHash('sha256').update(verifier).digest('base64url')
  );
  const actual = Buffer.from(challenge);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
