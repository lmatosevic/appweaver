import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import { lookup as dnsLookup, LookupAddress } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent } from 'undici';
import {
  ConfigurationError,
  ErrorCode,
  createLogger,
  OAuth2Error
} from '@appweaver/common';
import { oauth2Config, oauth2AppleConfig } from '../security-config';
import { AvatarFile } from '@appweaver/data';

const logger = createLogger('security');

const APPLE_TOKEN_AUDIENCE = 'https://appleid.apple.com';

/**
 * Calls an OAuth2 provider's user info endpoint with the access token and returns the parsed JSON body.
 *
 * @param {string} providerName - Provider name used in the error message.
 * @param {string} url - The user info endpoint to call.
 * @param {string} accessToken - The access token obtained from the authorization code flow.
 * @param {Record<string, string>} [headers] - Extra request headers required by the provider.
 * @return {Promise<Object>} A promise resolving to the parsed response body.
 * @throws {OAuth2Error} `OAUTH2_PROVIDER_ERROR` if the provider responds with a non-2xx status.
 */
export async function fetchUserInfo<T>(
  providerName: string,
  url: string,
  accessToken: string,
  headers: Record<string, string> = {}
): Promise<T> {
  const resp = await fetch(url, {
    method: 'GET',
    headers: { authorization: `Bearer ${accessToken}`, ...headers }
  });

  if (!resp.ok) {
    throw new OAuth2Error(
      ErrorCode.OAuth2ProviderError,
      `${providerName} API error: ${resp.status} ${resp.statusText}`,
      { provider: providerName, status: resp.status }
    );
  }

  return resp.json();
}

/**
 * Downloads the user's avatar image so it can be passed to the `registrationData` and `registrationFiles` callbacks as
 * `avatarFile`. Fetching is on by default (`SECURITY_OAUTH2_FETCH_AVATAR_ENABLED`), on Node only, since Bun cannot
 * connect to the checked address, and best-effort: every reason the image does not arrive is logged and `undefined` is
 * returned, so the registration flow is never blocked by it.
 *
 * @param {string | undefined} url - The avatar endpoint to call.
 * @param {string} id - The provider's user identifier, used to name the file.
 * @param {string} [accessToken] - Access token, for providers whose avatar endpoint requires authentication.
 * @return {Promise<AvatarFile | undefined>} A promise resolving to the downloaded avatar, or `undefined` when
 * fetching is disabled, no avatar URL is available, or the download fails.
 */
export async function fetchAvatarFile(
  url: string | undefined,
  id: string,
  accessToken?: string
): Promise<AvatarFile | undefined> {
  if (!oauth2Config.FETCH_AVATAR_ENABLED) {
    return undefined;
  }

  if (!url) {
    return undefined;
  }

  // Bun ignores the dispatcher of fetch, which connects to the addresses checked, so a host name could resolve to a
  // private address once checked (DNS rebinding)
  if (process.versions.bun) {
    logger.warn(
      { url },
      'OAuth2 avatar not fetched: Bun cannot pin the checked address'
    );
    return undefined;
  }

  try {
    const resp = await fetchPublicImage(url, accessToken);
    if (!resp) {
      return undefined;
    }

    const mimeType = resp.mimeType;
    const extension = mimeType.split('/')[1];

    return {
      name: `avatar-${id}.${extension}`,
      mimeType,
      size: resp.data.length,
      data: resp.data
    };
  } catch (e) {
    logger.error({ url, err: e }, 'OAuth2 avatar fetch error');
    return undefined;
  }
}

/** The largest avatar downloaded, the redirects followed and the time a download may take. */
const AVATAR_MAX_SIZE = 5 * 1024 * 1024;
const AVATAR_MAX_REDIRECTS = 3;
const AVATAR_TIMEOUT = 10_000;
const AVATAR_TYPES = /^image\/(jpeg|png|gif|webp|avif)$/;

// The addresses of the host, its network, the cloud metadata endpoints and the special-purpose ranges, never fetched
// from a URL a profile reports
const privateIpv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  privateIpv4.addSubnet(address, prefix, 'ipv4');
}
const privateIpv6 = new BlockList();
for (const [address, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['64:ff9b:1::', 48],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8]
] as const) {
  privateIpv6.addSubnet(address, prefix, 'ipv6');
}

/** Whether an address is the host, its network, a cloud metadata endpoint or a special-purpose one. */
function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return privateIpv4.check(address, 'ipv4');
  }
  if (family !== 6) {
    return false;
  }
  const embedded = embeddedIpv4(address);
  return (
    (embedded !== undefined && privateIpv4.check(embedded, 'ipv4')) ||
    privateIpv6.check(address, 'ipv6')
  );
}

/**
 * The IPv4 address an IPv6 address carries: IPv4-mapped (`::ffff:0:0/96`), IPv4-compatible (`::/96`), NAT64
 * (`64:ff9b::/96`) or 6to4 (`2002::/16`).
 */
function embeddedIpv4(address: string): string | undefined {
  const words = ipv6Words(address);
  const ipv4 = (high: number, low: number) =>
    [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  const zeros = (from: number, to: number) =>
    words.slice(from, to).every((word) => word === 0);
  if (zeros(0, 5) && (words[5] === 0xffff || words[5] === 0)) {
    return ipv4(words[6], words[7]);
  }
  if (words[0] === 0x64 && words[1] === 0xff9b && zeros(2, 6)) {
    return ipv4(words[6], words[7]);
  }
  if (words[0] === 0x2002) {
    return ipv4(words[1], words[2]);
  }
  return undefined;
}

/** The eight 16-bit words of a valid IPv6 address, a trailing dotted IPv4 part included. */
function ipv6Words(address: string): number[] {
  let text = address.split('%')[0];
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number);
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const parse = (part: string | undefined) =>
    part ? part.split(':').map((word) => parseInt(word, 16)) : [];
  const start = parse(head);
  const end = parse(tail);
  return tail === undefined
    ? start
    : [...start, ...Array(8 - start.length - end.length).fill(0), ...end];
}

/**
 * Checks a URL a provider reported before it is fetched: HTTPS only, and never a local host or a private address
 * literal. A host name is checked when it is resolved, by {@link publicAddressLookup}.
 *
 * @param {string} url - The URL to check.
 * @return {URL | undefined} The parsed URL, or `undefined` when it must not be fetched.
 */
export function publicHttpsUrl(url: string): URL | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    parsed.protocol !== 'https:' ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    isPrivateAddress(host)
  ) {
    return undefined;
  }
  return parsed;
}

/**
 * Resolves a host name for the connection of a download, failing when any of its addresses is private, so a name
 * resolving to the host or its network is never fetched. The connection is made to the addresses checked here, so a
 * second resolution answering otherwise (DNS rebinding) is never used.
 *
 * @param {string} hostname - The host name.
 * @param {Object} options - The options of the resolution, `all` for every address.
 * @param {Function} callback - Receives the checked address, or every one with `all`.
 */
export function publicAddressLookup(
  hostname: string,
  options: { all?: boolean },
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number
  ) => void
): void {
  dnsLookup(hostname, { all: true }, (error, addresses) => {
    if (error) {
      callback(error, '', 0);
      return;
    }
    if (
      addresses.length === 0 ||
      addresses.some(({ address }) => isPrivateAddress(address))
    ) {
      callback(
        Object.assign(new Error(`${hostname} resolves to a private address`), {
          code: 'EPRIVATEADDRESS'
        }),
        '',
        0
      );
      return;
    }
    if (options.all) {
      callback(null, addresses);
    } else {
      callback(null, addresses[0].address, addresses[0].family);
    }
  });
}

// The connections of the avatar downloads, made only to the addresses publicAddressLookup checked
let avatarAgent: Agent | undefined;
const avatarDispatcher = () =>
  (avatarAgent ??= new Agent({
    connect: { lookup: publicAddressLookup }
  }));

/**
 * Downloads an image from a URL a provider reported, following its redirects only to other public HTTPS URLs, within
 * a size and a time limit, and only when it is a raster image.
 */
async function fetchPublicImage(
  url: string,
  accessToken?: string
): Promise<{ mimeType: string; data: Buffer } | undefined> {
  const signal = AbortSignal.timeout(AVATAR_TIMEOUT);
  let target = publicHttpsUrl(url);
  for (let redirects = 0; target; redirects++) {
    const resp = await fetch(target, {
      method: 'GET',
      // The token is only ever sent to the URL the provider gave, never to a redirect
      headers:
        accessToken && redirects === 0
          ? { authorization: `Bearer ${accessToken}` }
          : {},
      redirect: 'manual',
      signal,
      dispatcher: avatarDispatcher()
    } as RequestInit);

    const location = resp.headers.get('location');
    if (resp.status >= 300 && resp.status < 400 && location) {
      if (redirects >= AVATAR_MAX_REDIRECTS) {
        break;
      }
      target = publicHttpsUrl(new URL(location, target).toString());
      continue;
    }

    if (!resp.ok) {
      logger.error({ url, status: resp.status }, 'OAuth2 avatar fetch failed');
      return undefined;
    }

    const mimeType = (resp.headers.get('content-type') ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (!AVATAR_TYPES.test(mimeType)) {
      logger.warn({ url, mimeType }, 'OAuth2 avatar is not an image');
      return undefined;
    }

    const data = await readLimited(resp, AVATAR_MAX_SIZE);
    if (!data) {
      logger.warn({ url }, 'OAuth2 avatar is too large');
      return undefined;
    }
    return { mimeType, data };
  }

  logger.warn(
    { url },
    'OAuth2 avatar URL is not a public HTTPS URL, or redirects too often'
  );
  return undefined;
}

/** Reads a response body, `undefined` once it exceeds the size. */
async function readLimited(
  resp: Response,
  maxSize: number
): Promise<Buffer | undefined> {
  if (Number(resp.headers.get('content-length')) > maxSize) {
    await resp.body?.cancel();
    return undefined;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of resp.body ?? []) {
    size += chunk.length;
    if (size > maxSize) {
      await resp.body?.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * Splits a provider's single display name field into a first and last name. Everything after the first whitespace
 * separated word becomes the last name, so multipart surnames are kept intact.
 *
 * @param {string} [fullName] - The full name reported by the provider.
 * @return {{ firstName: string; lastName: string }} The split name parts, empty strings when no name is available.
 */
export function splitFullName(fullName?: string): {
  firstName: string;
  lastName: string;
} {
  const [firstName = '', ...rest] = (fullName ?? '').trim().split(/\s+/);

  return { firstName, lastName: rest.join(' ') };
}

/**
 * Reads a boolean claim, which some providers send as a string (Apple's `email_verified` is `"true"`).
 *
 * @param {unknown} value - The value of the claim.
 * @return {boolean} `true` for `true` or `"true"` only.
 */
export function isTrue(value: unknown): boolean {
  return value === true || value === 'true';
}

/**
 * Asserts that the provider returned an email address, which the framework needs to match or register the user.
 *
 * @param {string} providerName - Provider name used in the error message.
 * @param {string} [email] - The email address reported by the provider.
 * @return {string} The email address.
 * @throws {OAuth2Error} `OAUTH2_EMAIL_UNAVAILABLE` if the provider did not return an email address.
 */
export function requireEmail(providerName: string, email?: string): string {
  if (!email) {
    throw new OAuth2Error(
      ErrorCode.OAuth2EmailUnavailable,
      `${providerName} account has no email address available`,
      { provider: providerName }
    );
  }

  return email;
}

/**
 * Decodes the payload of a JWT without verifying its signature. Only safe for tokens received directly from a
 * provider's token endpoint over TLS, which OpenID Connect Core 3.1.3.7 explicitly allows.
 *
 * @param {string} providerName - Provider name used in the error message.
 * @param {string} [token] - The JWT to decode.
 * @return {T} The decoded payload.
 * @throws {OAuth2Error} `OAUTH2_PROVIDER_ERROR` if the token is missing or is not a well-formed JWT.
 */
export function decodeJwtPayload<T>(providerName: string, token?: string): T {
  const payload = token?.split('.')[1];
  if (!payload) {
    throw new OAuth2Error(
      ErrorCode.OAuth2ProviderError,
      `${providerName} identity token is missing`,
      { provider: providerName }
    );
  }

  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (e) {
    throw new OAuth2Error(
      ErrorCode.OAuth2ProviderError,
      `${providerName} identity token is malformed`,
      { provider: providerName },
      { cause: e }
    );
  }
}

/**
 * Builds the client secret Apple expects: a short-lived ES256 JWT signed with the team's `.p8` key. A literally
 * configured `SECURITY_OAUTH2_APPLE_CLIENT_SECRET` is used as-is and takes precedence.
 *
 * @return {string} The Apple client secret.
 * @throws {Error} If neither a literal secret nor a complete signing key configuration is available.
 */
export function createAppleClientSecret(): string {
  if (oauth2AppleConfig.CLIENT_SECRET) {
    return oauth2AppleConfig.CLIENT_SECRET;
  }

  const clientId = oauth2AppleConfig.CLIENT_ID;
  const teamId = oauth2AppleConfig.TEAM_ID;
  const keyId = oauth2AppleConfig.KEY_ID;
  const privateKey = readApplePrivateKey();

  if (!clientId || !teamId || !keyId || !privateKey) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      'Apple OAuth2 requires either a client secret, or a client ID, team ID, key ID and private key to generate one'
    );
  }

  const issuedAt = Math.floor(Date.now() / 1000);

  return signES256Jwt(
    { alg: 'ES256', kid: keyId, typ: 'JWT' },
    {
      iss: teamId,
      iat: issuedAt,
      exp:
        issuedAt +
        Math.floor(oauth2AppleConfig.CLIENT_SECRET_EXPIRES_IN / 1000),
      aud: APPLE_TOKEN_AUDIENCE,
      sub: clientId
    },
    privateKey
  );
}

/**
 * Reads the Apple `.p8` private key from its inline configuration value or from the configured file path.
 *
 * @return {string | undefined} The PEM encoded private key, or `undefined` when none is configured.
 */
function readApplePrivateKey(): string | undefined {
  // Escaped newlines survive the trip through an environment variable, so restore them.
  const inlineKey = oauth2AppleConfig.PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (inlineKey) {
    return inlineKey;
  }

  const keyPath = oauth2AppleConfig.PRIVATE_KEY_PATH;

  return keyPath ? fs.readFileSync(keyPath, 'utf8') : undefined;
}

/**
 * Signs a JWT with the ES256 algorithm.
 *
 * @param {Record<string, unknown>} header - The JOSE header.
 * @param {Record<string, unknown>} payload - The token claims.
 * @param {string} privateKey - The PEM encoded EC private key.
 * @return {string} The signed compact JWT.
 */
function signES256Jwt(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  privateKey: string
): string {
  const encode = (value: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');

  const signingInput = `${encode(header)}.${encode(payload)}`;

  // JOSE expects the raw R||S signature, not the DER encoding Node produces by default.
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363'
  });

  return `${signingInput}.${signature.toString('base64url')}`;
}
