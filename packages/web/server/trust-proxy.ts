import { isIP } from 'node:net';
import { ConfigurationError, ErrorCode } from '@appweaver/common';

/** The names `proxy-addr` of Fastify accepts for its address ranges. */
const RANGE_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

/** The `trustProxy` option of Fastify. */
export type TrustProxyOption =
  | boolean
  | string[]
  | ((address: string, hop: number) => boolean);

/**
 * Converts the `SERVER_TRUST_PROXY` value into the `trustProxy` option of Fastify: `true`/`false`, a number of proxy
 * hops, or the list of the addresses, CIDR ranges and range names of the trusted proxies.
 *
 * @param {boolean | number | string} value - The config value, a string of the environment as is.
 * @return {TrustProxyOption} The option of Fastify.
 * @throws {ConfigurationError} When the value is neither of them.
 */
export function trustProxyOption(
  value: boolean | number | string
): TrustProxyOption {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return hops(value);
  }
  const text = value.trim().toLowerCase();
  if (['true', 'yes', 'on'].includes(text)) {
    return true;
  }
  if (['false', 'no', 'off', ''].includes(text)) {
    return false;
  }
  if (/^\d+$/.test(text)) {
    return hops(Number(text));
  }
  const entries = text
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  const invalid = entries.filter((entry) => !isProxyAddress(entry));
  if (invalid.length) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Invalid config of section "server": SERVER_TRUST_PROXY (config.server.trustProxy): must be true, false, a number of proxy hops or a comma-separated list of IP addresses, CIDR ranges, loopback, linklocal or uniquelocal, not ${invalid.join(', ')}`,
      { errors: [`SERVER_TRUST_PROXY: ${invalid.join(', ')}`] }
    );
  }
  return entries;
}

function hops(count: number): TrustProxyOption {
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `Invalid config of section "server": SERVER_TRUST_PROXY (config.server.trustProxy): a number of proxy hops must be a positive integer, not ${count}`,
      { errors: [`SERVER_TRUST_PROXY: ${count}`] }
    );
  }
  // Fastify ignores a number, unable to check the connection is a proxy: a function trusts the hops anyway, which
  // is safe only for a server reachable through its proxies alone (documented)
  return count === 0 ? false : (_address, hop) => hop < count;
}

function isProxyAddress(entry: string): boolean {
  if (RANGE_NAMES.has(entry)) {
    return true;
  }
  const [address, prefix, ...rest] = entry.split('/');
  const version = isIP(address);
  if (!version || rest.length) {
    return false;
  }
  if (prefix === undefined) {
    return true;
  }
  return /^\d+$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128);
}
