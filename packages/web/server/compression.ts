import { availableParallelism } from 'node:os';
import { promisify } from 'node:util';
import zlib, { constants } from 'node:zlib';
import { FastifyReply, FastifyRequest } from 'fastify';
import fastifyCompress, { FastifyCompressOptions } from '@fastify/compress';
import {
  CompressionEncoding,
  RouteCompressConfig,
  RouteConfig,
  textToBytes
} from '@appweaver/common';
import { accountConfig, securityConfig } from '../security/security-config';
import { Server } from '../types/server';
import { compressionConfig } from './server-config';

type CompressOptions = Pick<
  FastifyCompressOptions,
  'threshold' | 'encodings' | 'zlibOptions' | 'brotliOptions'
>;

const DEFAULT_LEVELS = { zstd: 3, br: 4, gzip: 6 };

// The content types compressed by the encoding of a cached response, as mime-db marks them compressible
const COMPRESSIBLE_TYPE =
  /^(?:text\/(?!event-stream)|application\/(?:json|xml|javascript|x-www-form-urlencoded)|[^;]*\+(?:json|xml))/i;

/** The compression of the responses of a route, `undefined` when it is not compressed. */
type RouteCompression = {
  threshold: number;
  encodings: CompressionEncoding[];
  levels: typeof DEFAULT_LEVELS;
};

// The compression of a route, by its config
const routeCompressions = new WeakMap<object, RouteCompression | null>();

/**
 * Registers the response compression of `server.compression`, every route taking the `compress` option of its
 * config. The routes of the authentication are not compressed unless they set it: their bodies carry tokens, which
 * a compression beside reflected input exposes to the BREACH attack.
 */
export function registerCompression(server: Server): void {
  const levels = { ...DEFAULT_LEVELS, ...compressionConfig.LEVELS };
  const encodings = compressionConfig.ENCODINGS as CompressionEncoding[];
  const secretPrefixes = [
    securityConfig.ROUTE_PREFIX,
    accountConfig.ROUTE_PREFIX
  ].map((prefix) => prefix.replace(/\/$/, ''));

  // Before the hook of the plugin, which reads the compress option of the route
  server.addHook('onRoute', (route) => {
    const compress = route.config?.compress;
    if (route.compress !== undefined) {
      return;
    }
    if (compress === undefined) {
      if (secretPrefixes.some((prefix) => isUnder(route.url, prefix))) {
        route.compress = false;
      }
      return;
    }
    route.compress =
      compress === false
        ? false
        : compressOptions(compress === true ? {} : compress, encodings, levels);
  });

  server.register(fastifyCompress, {
    global: true,
    // The request bodies stay as they are sent, so the body limits apply to what is read
    globalDecompression: false,
    respectNoTransform: compressionConfig.RESPECT_NO_TRANSFORM,
    ...(compressionConfig.SYNC_THRESHOLD !== undefined
      ? { syncThreshold: compressionConfig.SYNC_THRESHOLD }
      : {}),
    ...compressOptions({}, encodings, levels)
  });
}

/** The options of the plugin for the config of a route over the global config. */
function compressOptions(
  config: RouteCompressConfig,
  encodings: CompressionEncoding[],
  levels: typeof DEFAULT_LEVELS
): CompressOptions {
  const merged = { ...levels, ...config.levels };
  const threshold = config.threshold ?? compressionConfig.THRESHOLD;
  return {
    threshold:
      typeof threshold === 'number' ? threshold : textToBytes(threshold),
    encodings: config.encodings ?? encodings,
    // zstd reads its level from the zlib options, gzip and deflate ignore its params
    zlibOptions: {
      level: merged.gzip,
      params: { [constants.ZSTD_c_compressionLevel]: merged.zstd }
    } as CompressOptions['zlibOptions'],
    brotliOptions: {
      params: { [constants.BROTLI_PARAM_QUALITY]: merged.br }
    }
  };
}

/**
 * The encoding a response of a route is compressed with for a request, the one the plugin of the compression would
 * choose, so a cached response is stored compressed once instead of being compressed again on every hit.
 *
 * @param {FastifyRequest} request - The request.
 * @param {FastifyReply} reply - The reply, with its headers set.
 * @param {number} size - The size of the uncompressed payload, in bytes.
 * @return {CompressionEncoding | undefined} The encoding, or `undefined` when the response is sent uncompressed.
 */
export function responseEncoding(
  request: FastifyRequest,
  reply: FastifyReply,
  size: number
): CompressionEncoding | undefined {
  const compression = routeCompression(request);
  if (
    !compression ||
    size < compression.threshold ||
    request.headers['x-no-compression'] !== undefined ||
    !COMPRESSIBLE_TYPE.test(String(reply.getHeader('content-type') ?? '')) ||
    (compressionConfig.RESPECT_NO_TRANSFORM &&
      /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(
        String(reply.getHeader('cache-control') ?? '')
      ))
  ) {
    return undefined;
  }
  return negotiateEncoding(
    request.headers['accept-encoding'],
    compression.encodings
  );
}

/**
 * Whether a request accepts a content encoding.
 *
 * @param {FastifyRequest} request - The request.
 * @param {CompressionEncoding} encoding - The encoding.
 * @return {boolean} Whether its `Accept-Encoding` header accepts it.
 */
export function acceptsEncoding(
  request: FastifyRequest,
  encoding: CompressionEncoding
): boolean {
  return (
    request.headers['x-no-compression'] === undefined &&
    negotiateEncoding(request.headers['accept-encoding'], [encoding]) ===
      encoding
  );
}

const compressAsync = {
  zstd: promisify(zlib.zstdCompress),
  br: promisify(zlib.brotliCompress),
  gzip: promisify(zlib.gzip),
  deflate: promisify(zlib.deflate)
};

/**
 * Compresses a payload with the levels of the compression of its route, like the plugin of the compression: up to
 * `server.compression.syncThreshold` bytes on the event loop, a larger payload in the thread pool.
 *
 * @param {FastifyRequest} request - The request of the response.
 * @param {string | Buffer} payload - The payload.
 * @param {CompressionEncoding} encoding - The encoding.
 * @return {Promise<Buffer>} The compressed payload.
 */
export async function compressPayload(
  request: FastifyRequest,
  payload: string | Buffer,
  encoding: CompressionEncoding
): Promise<Buffer> {
  const levels = routeCompression(request)?.levels ?? DEFAULT_LEVELS;
  const options = {
    zstd: { params: { [constants.ZSTD_c_compressionLevel]: levels.zstd } },
    br: { params: { [constants.BROTLI_PARAM_QUALITY]: levels.br } },
    gzip: { level: levels.gzip },
    deflate: { level: levels.gzip }
  }[encoding];

  if (Buffer.byteLength(payload) > syncThreshold()) {
    return compressAsync[encoding](payload, options);
  }
  switch (encoding) {
    case 'zstd':
      return zlib.zstdCompressSync(payload, options);
    case 'br':
      return zlib.brotliCompressSync(payload, options);
    case 'gzip':
      return zlib.gzipSync(payload, options);
    default:
      return zlib.deflateSync(payload, options);
  }
}

/**
 * The size up to which a payload is compressed on the event loop: `server.compression.syncThreshold`, or the default
 * of the plugin, by the cores of the process (64 KB on one core, divided by 8 for each other one, at least 4 KB).
 */
function syncThreshold(): number {
  if (compressionConfig.SYNC_THRESHOLD !== undefined) {
    return compressionConfig.SYNC_THRESHOLD;
  }
  const cores = Math.min(availableParallelism(), 4);
  return Math.min(Math.max(65536 >> (3 * (cores - 1)), 4096), 65536);
}

/** The compression of the route of a request, resolved once per route. */
function routeCompression(
  request: FastifyRequest
): RouteCompression | undefined {
  if (!compressionConfig.ENABLED) {
    return undefined;
  }

  const config: RouteConfig = request.routeOptions.config;
  let compression = routeCompressions.get(config);
  if (compression === undefined) {
    compression = resolveRouteCompression(
      config.compress,
      request.routeOptions.url ?? ''
    );
    routeCompressions.set(config, compression);
  }
  return compression ?? undefined;
}

function resolveRouteCompression(
  compress: RouteConfig['compress'],
  url: string
): RouteCompression | null {
  if (
    compress === false ||
    (compress === undefined &&
      [securityConfig.ROUTE_PREFIX, accountConfig.ROUTE_PREFIX].some((prefix) =>
        isUnder(url, prefix.replace(/\/$/, ''))
      ))
  ) {
    return null;
  }

  const config = compress === true || compress === undefined ? {} : compress;
  const threshold = config.threshold ?? compressionConfig.THRESHOLD;
  return {
    threshold:
      typeof threshold === 'number' ? threshold : textToBytes(threshold),
    encodings: config.encodings ?? compressionConfig.ENCODINGS,
    levels: { ...DEFAULT_LEVELS, ...compressionConfig.LEVELS, ...config.levels }
  };
}

/**
 * Chooses the encoding of the highest quality an `Accept-Encoding` header gives, the first of the preferred ones on a
 * tie, as `@fastify/accept-negotiator` does.
 */
function negotiateEncoding(
  header: string | string[] | undefined,
  preferred: CompressionEncoding[]
): CompressionEncoding | undefined {
  if (header === undefined) {
    return undefined;
  }

  const qualities = new Map<string, number>();
  for (const part of String(header).toLowerCase().split(',')) {
    const [token, ...params] = part.split(';').map((value) => value.trim());
    if (!token) {
      continue;
    }
    const q = params.find((param) => param.startsWith('q='));
    const quality = q ? Number(q.slice(2)) : 1;
    qualities.set(
      token === 'x-gzip' ? 'gzip' : token,
      Number.isNaN(quality) ? 0 : quality
    );
  }

  let best: CompressionEncoding | undefined;
  let bestQuality = 0;
  for (const encoding of preferred) {
    const quality = qualities.get(encoding) ?? qualities.get('*') ?? 0;
    if (quality > bestQuality) {
      best = encoding;
      bestQuality = quality;
    }
  }
  return best;
}

function isUnder(url: string, prefix: string): boolean {
  return url === prefix || url.startsWith(`${prefix}/`);
}
