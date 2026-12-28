import { randomUUID } from 'node:crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import fastifyPlugin from 'fastify-plugin';
import { requestContext } from '@fastify/request-context';
import {
  AuthUser,
  CompressionEncoding,
  ConfigurationError,
  ErrorCode,
  isFunction,
  RouteCache,
  RouteCacheConfig,
  RouteConfig
} from '@appweaver/common';
import {
  CacheService,
  cacheConfig,
  inject,
  currentAuthUser
} from '@appweaver/core';
import {
  acceptsEncoding,
  compressPayload,
  responseEncoding
} from '../server/compression';
import { Server } from '../types/server';

type FullRouteConfig = RouteConfig & RouteCacheConfig;

export type CacheEntry = {
  statusCode: number;
  headers: Record<string, string | string[]>;
  payload: string;
  /** Identifies this entry, so a compressed variant stored under its own key is never one of a previous entry */
  id: string;
  /** When the entry expires, in milliseconds since the epoch, which its compressed variants expire with */
  expiresAt: number;
  /** The encoding of the compressed payload stored with the entry, the one the request caching it negotiated */
  encoding?: CompressionEncoding;
  /** The compressed payload, in base64 */
  encoded?: string;
};

/** A compressed variant of an entry in another encoding, stored under its own key by the first hit asking for it. */
type CacheVariant = { id: string; encoded: string };

// The headers describing the payload itself. The others belong to the request that produced it (the CORS origin, the
// rate limit counters, the cookies, the request ID) and are set again for every request instead
const CACHED_HEADERS = [
  'cache-control',
  'vary',
  'content-type',
  'content-disposition',
  'content-language',
  'etag',
  'last-modified'
];

// The key of a request, built once in preHandler and reused in onSend
const cacheKeys = new WeakMap<FastifyRequest, string>();

export default fastifyPlugin((server: Server) => {
  const cacheService = inject(CacheService);

  // A public scope on an authenticated route would serve one user's response to another
  server.addHook('onRoute', (route) => {
    const config: FullRouteConfig | undefined = route.config;
    const cache = config ? routeCache(config) : undefined;
    if (cache?.scope === 'public' && !config?.public) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The cache of the authenticated route ${route.method} ${route.url} cannot have the public scope, use the ` +
          `shared scope for a response that does not depend on the user`
      );
    }
  });

  server.addHook('preHandler', async (request, reply) => {
    const config = getRouteConfig(request);
    const cache = cacheOf(request, config);
    if (!cache) {
      return;
    }

    const key = buildCacheKey(request, config, cache, cacheService);
    cacheKeys.set(request, key);

    const entry = await cacheService.getCachedValue<CacheEntry>(key);
    if (entry) {
      requestContext.set('cached', true);
      reply.code(entry.statusCode).headers(entry.headers);

      // The compression plugin leaves a payload with a Content-Encoding as it is
      const encoded = await compressedVariant(request, reply, key, entry);
      if (encoded) {
        return reply
          .header('content-encoding', encoded.encoding)
          .header('vary', varyAcceptEncoding(reply))
          .send(encoded.payload);
      }
      return reply.send(entry.payload);
    }
  });

  /**
   * The compressed payload of an entry in the encoding a request negotiates: the one stored with the entry, a variant
   * stored by an earlier hit, or one compressed now and stored until the entry expires.
   */
  async function compressedVariant(
    request: FastifyRequest,
    reply: FastifyReply,
    key: string,
    entry: CacheEntry
  ): Promise<{ encoding: CompressionEncoding; payload: Buffer } | undefined> {
    if (
      entry.encoding &&
      entry.encoded &&
      acceptsEncoding(request, entry.encoding)
    ) {
      return {
        encoding: entry.encoding,
        payload: Buffer.from(entry.encoded, 'base64')
      };
    }

    const encoding =
      typeof entry.payload === 'string'
        ? responseEncoding(request, reply, Buffer.byteLength(entry.payload))
        : undefined;
    if (!encoding) {
      return undefined;
    }

    const storedKey = variantKey(key, encoding);
    const stored = await cacheService.getCachedValue<CacheVariant>(storedKey);
    if (stored?.id === entry.id) {
      return { encoding, payload: Buffer.from(stored.encoded, 'base64') };
    }

    const payload = await compressPayload(request, entry.payload, encoding);
    const ttl = entry.expiresAt - Date.now();
    if (ttl > 0) {
      const variant: CacheVariant = {
        id: entry.id,
        encoded: payload.toString('base64')
      };
      await cacheService.addToCache(storedKey, variant, ttl, true);
    }
    return { encoding, payload };
  }

  server.addHook('onSend', async (request, reply, payload) => {
    const key = cacheKeys.get(request);
    if (
      key === undefined ||
      reply.statusCode < 200 ||
      reply.statusCode >= 300 ||
      requestContext.get('cached')
    ) {
      return payload;
    }

    const ttl = routeCache(getRouteConfig(request))?.ttl;
    const entry: CacheEntry = {
      statusCode: reply.statusCode,
      headers: cachedHeaders(reply.getHeaders()),
      payload: payload as string,
      id: randomUUID(),
      expiresAt: Date.now() + (ttl ?? cacheConfig.DEFAULT_TTL)
    };

    // Compressed once here, and stored with the entry, instead of on every hit
    let response: unknown = payload;
    const encoding =
      typeof payload === 'string' &&
      !reply.hasHeader('content-encoding') &&
      responseEncoding(request, reply, Buffer.byteLength(payload));
    if (encoding) {
      const compressed = await compressPayload(request, payload, encoding);
      response = compressed;
      entry.encoding = encoding;
      entry.encoded = compressed.toString('base64');
      reply
        .header('content-encoding', encoding)
        .header('vary', varyAcceptEncoding(reply));
    }

    await cacheService.addToCache(key, entry, ttl);

    return response;
  });
});

/** The cache of a route config: `true` for the defaults, an object for its options. */
export function routeCache(config: RouteCacheConfig): RouteCache | undefined {
  const { cache } = config;
  if (!cache) {
    return undefined;
  }
  return cache === true ? {} : cache;
}

/**
 * The key of the compressed variant of an entry, ending like the key of the entry so the invalidation of its models
 * removes it too.
 */
function variantKey(key: string, encoding: CompressionEncoding): string {
  return key.endsWith(':inv')
    ? `${key.slice(0, -4)}:${encoding}:inv`
    : `${key}:${encoding}`;
}

/** The Vary header of a reply with `Accept-Encoding` added. */
function varyAcceptEncoding(reply: FastifyReply): string {
  const vary = reply.getHeader('vary');
  const values = (Array.isArray(vary) ? vary.join(',') : `${vary ?? ''}`)
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (
    values.includes('*') ||
    values.some((value) => value.toLowerCase() === 'accept-encoding')
  ) {
    return values.join(', ');
  }
  return [...values, 'accept-encoding'].join(', ');
}

function cachedHeaders(
  headers: Record<string, unknown>
): Record<string, string | string[]> {
  const cached: Record<string, string | string[]> = {};
  for (const name of CACHED_HEADERS) {
    const value = headers[name];
    if (value !== undefined) {
      cached[name] = value as string | string[];
    }
  }
  return cached;
}

function getRouteConfig(req: FastifyRequest): FullRouteConfig {
  return req.routeOptions.config;
}

/** The cache of the request, for the reading methods of a route caching them. */
function cacheOf(
  req: FastifyRequest,
  config: FullRouteConfig
): RouteCache | undefined {
  const cache = routeCache(config);
  if (
    !cache ||
    (req.method !== 'GET' && req.method !== 'POST') ||
    (cache.ttl !== undefined && cache.ttl <= 0)
  ) {
    return undefined;
  }
  return cache;
}

function buildCacheKey(
  req: FastifyRequest,
  config: FullRouteConfig,
  cache: RouteCache,
  cacheService: CacheService
): string {
  // An entry per user only in the user scope, the default of an authenticated route. A public route also knows a user
  // sending credentials, whose response is never the one of the anonymous requests
  const requested = cache.scope ?? (config.public ? 'public' : 'user');
  const scope =
    requested === 'public' && currentAuthUser() ? 'user' : requested;
  const user: AuthUser | undefined =
    scope === 'user' ? (currentAuthUser() ?? undefined) : undefined;
  // A custom key replaces the request, never the scope or the models evicting the entry
  const custom = isFunction(cache.key) ? cache.key(req, user) : cache.key;

  return cacheService.buildCacheKey({
    baseKey: scope === 'shared' ? 'req:shared' : 'req',
    ...(custom
      ? { url: custom }
      : { method: req.method, url: req.raw.url, body: req.body }),
    modelName: cache.modelName,
    relations: cache.relations,
    skipInvalidation: cache.skipInvalidation,
    authUser: user
  });
}
