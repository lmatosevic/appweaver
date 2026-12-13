import { RedisOptions } from 'ioredis';
import { ConfigurationError, ErrorCode } from '@appweaver/common';

/** The part of a connection URL after its credentials: host, port, database, query and fragment. */
const ADDRESS =
  /^(\[[0-9A-Fa-f:.]+\]|[^\s:/?#[\]@]*)(?::(\d*))?(?:\/(\d*))?(?:\?([^#]*))?(?:#.*)?$/;

/**
 * The options of a `redis://` or `rediss://` (TLS) connection URL, read like ioredis reads it: the port defaulting to
 * 6379, the credentials percent-decoded, a user alone being the password (`redis://secret@host`), and the query
 * parameters (`?family=6`) as options. The credentials end at the last `@`, so a password may hold a raw `/`, `?` or
 * `#`. A URL that cannot be read throws a `ConfigurationError` naming the config key, never echoing the URL, which
 * holds the password.
 */
export function parseRedisUrl(url: string): RedisOptions {
  const scheme = /^(rediss?):\/\//i.exec(url.trim());
  if (!scheme) {
    return invalid('must start with redis:// or rediss://');
  }
  const rest = url.trim().slice(scheme[0].length);
  const at = rest.lastIndexOf('@');
  const address = ADDRESS.exec(rest.slice(at + 1));
  if (!address) {
    return invalid(
      'must be redis://[[user]:password@]host[:port][/db], with a bracketed IPv6 host'
    );
  }

  const [, host, port, db, query] = address;
  const options: Record<string, unknown> = {};
  if (at >= 0) {
    const credentials = rest.slice(0, at);
    const colon = credentials.indexOf(':');
    const user = decode(colon < 0 ? credentials : credentials.slice(0, colon));
    const secret = colon < 0 ? '' : decode(credentials.slice(colon + 1));
    if (secret) {
      options.username = user || undefined;
    }
    options.password = secret || user || undefined;
  }
  const portNumber = port ? parseInt(port, 10) : 6379;
  if (portNumber > 65535) {
    return invalid('must have a port from 0 to 65535');
  }
  options.host = host.replace(/^\[(.*)\]$/, '$1') || 'localhost';
  options.port = portNumber;
  options.db = db ? parseInt(db, 10) : undefined;
  if (scheme[1].toLowerCase() === 'rediss') {
    options.tls = {};
  }
  // As ioredis reads them, never overriding what the rest of the URL sets
  for (const [key, value] of new URLSearchParams(query ?? '')) {
    if (options[key] === undefined) {
      options[key] =
        key === 'family' && /^\d+$/.test(value) ? parseInt(value, 10) : value;
    }
  }
  return options;
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // A raw % is ambiguous with an encoded character
    return invalid(
      'must percent-encode the credentials, a % of the password written %25'
    );
  }
}

function invalid(reason: string): never {
  const error = `MEMORY_REDIS_URL (config.memory.redis.url): ${reason}`;
  throw new ConfigurationError(
    ErrorCode.ConfigurationInvalid,
    `Invalid config of section "memory.redis": ${error}`,
    { errors: [error] }
  );
}
