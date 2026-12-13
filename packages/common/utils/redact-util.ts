import { camelToSnakeCase } from './string-util';

/** The value a redacted secret is replaced with. */
export const REDACTED = '[Redacted]';

/** The usual names of the credentials a log record or an audit entry may carry, each a name {@link isSecretName} tells. */
export const SECRET_NAMES = [
  'password',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'apiKey',
  'secret'
];

// Matched against the name in upper snake case, so `clientSecret`, `DB_PASSWORD` and `x-api-key` are secrets
const SECRET_NAME = new RegExp(
  [
    // The end of any name
    '(PASSWORDS?|PASSWORD_HASH|PASSWD|PASSPHRASE|SECRETS?|TOKEN|CREDENTIALS?)$',
    '(API|PRIVATE|SECRET|SECRET_ACCESS|SIGNING|ENCRYPTION)_KEYS?$',
    // A last word: `SMTP_PASS`, never `bypass`
    '(^|_)PASS$',
    // The tokens themselves, never the token counts `inputTokens` or `maxTokens`
    '(ACCESS|REFRESH|ID|AUTH|API|BEARER|SESSION)_TOKENS$',
    // A whole name only, `isAuthorization` or `cookieName` holding no secret
    '^((PROXY_)?AUTHORIZATION|(SET_)?COOKIES?|SESSION_ID)$'
  ].join('|')
);

const MAX_DEPTH = 32;

/**
 * Tells whether a name holds a secret: a password, a secret, a token, a private or secret key, credentials or an API
 * key, in any case (`clientSecret`, `DB_PASSWORD`, `x-api-key`, `apiKeys`, `SMTP_PASS`), an `authorization`, `cookie`,
 * `set-cookie` or `sessionId`, or one of the extra names, compared case-insensitively. The counts named after tokens
 * (`maxTokens`, `inputTokens`) and the names merely starting with a secret word (`passwordUpdatedAt`) are no secret.
 *
 * @param {string} name - The name of a key, a field or a header.
 * @param {string[]} [extra=[]] - Other names to treat as secrets.
 * @return {boolean} True for the name of a secret.
 */
export function isSecretName(name: string, extra: string[] = []): boolean {
  let secret = secretNames.get(name);
  if (secret === undefined) {
    secret = SECRET_NAME.test(
      camelToSnakeCase(name).replaceAll('-', '_').toUpperCase()
    );
    if (secretNames.size < MAX_CACHED_NAMES) {
      secretNames.set(name, secret);
    }
  }
  if (secret || extra.length === 0) {
    return secret;
  }
  const lower = name.toLowerCase();
  return extra.some((key) => key.toLowerCase() === lower);
}

// The names already told, since the logger checks the same keys in every record
const secretNames = new Map<string, boolean>();

const MAX_CACHED_NAMES = 10_000;

// The most objects and arrays `containsSecrets` walks, a larger value being left to `redactSecrets`
const MAX_WALKED = 1000;

/**
 * Tells whether a value has a key holding a secret (see {@link isSecretName}) with a value, in its nested objects and
 * arrays too, the ones {@link redactSecrets} redacts, without copying it. A value of more than a thousand objects and
 * arrays counts as one holding a secret, so the caller redacts it rather than walk it.
 *
 * @param {unknown} value - The value to check.
 * @param {string[]} [extra=[]] - Other key names to treat as secrets.
 * @return {boolean} True when {@link redactSecrets} may redact a key of the value.
 */
export function containsSecrets(value: unknown, extra: string[] = []): boolean {
  return hasSecret(value, extra, [], { left: MAX_WALKED });
}

function hasSecret(
  value: unknown,
  extra: string[],
  ancestors: object[],
  budget: { left: number }
): boolean {
  if (
    value === null ||
    typeof value !== 'object' ||
    ancestors.length > MAX_DEPTH ||
    ancestors.includes(value) ||
    !(Array.isArray(value) || isRecord(value))
  ) {
    return false;
  }
  if (--budget.left < 0) {
    return true;
  }
  ancestors.push(value);
  let found = false;
  if (Array.isArray(value)) {
    found = value.some((item) => hasSecret(item, extra, ancestors, budget));
  } else {
    for (const key in value) {
      const item = (value as Record<string, unknown>)[key];
      if (
        item !== undefined &&
        item !== null &&
        Object.hasOwn(value, key) &&
        (isSecretName(key, extra) || hasSecret(item, extra, ancestors, budget))
      ) {
        found = true;
        break;
      }
    }
  }
  ancestors.pop();
  return found;
}

/** The value a reference back to one of its own ancestors is replaced with, as the logger writes it. */
const CIRCULAR = '[Circular]';

/**
 * Copies a value with the values of its secret keys (see {@link isSecretName}) replaced with {@link REDACTED}, in its
 * nested objects and arrays too. A value referenced by several keys is copied once, and a reference back to one of its
 * own ancestors is replaced with `[Circular]`.
 *
 * @param {unknown} value - The value to redact.
 * @param {string[]} [extra=[]] - Other key names to redact.
 * @return {unknown} The redacted copy, or the value itself when it is neither an object nor an array.
 */
export function redactSecrets<T>(value: T, extra: string[] = []): T {
  return redactValue(value, extra, 0, new Map(), new Set()) as T;
}

function redactValue(
  value: unknown,
  extra: string[],
  depth: number,
  copies: Map<object, unknown>,
  ancestors: Set<object>
): unknown {
  if (depth > MAX_DEPTH || value === null || typeof value !== 'object') {
    return value;
  }
  if (ancestors.has(value)) {
    return CIRCULAR;
  }
  if (copies.has(value)) {
    return copies.get(value);
  }
  if (!Array.isArray(value) && !isRecord(value)) {
    return value;
  }

  ancestors.add(value);
  const redact = (item: unknown) =>
    redactValue(item, extra, depth + 1, copies, ancestors);
  const copy = Array.isArray(value)
    ? value.map(redact)
    : Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          item !== undefined && item !== null && isSecretName(key, extra)
            ? REDACTED
            : redact(item)
        ])
      );
  ancestors.delete(value);
  copies.set(value, copy);
  return copy;
}

/**
 * Tells whether an object is a record rather than a class instance: a literal, an `Object.create(null)` object, one of
 * another realm, or one made by a constructor whose prototype has no prototype (the query of Fastify).
 */
function isRecord(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return (
    prototype === null ||
    prototype === Object.prototype ||
    Object.getPrototypeOf(prototype) === null
  );
}
