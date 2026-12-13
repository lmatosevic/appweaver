import { Type } from 'typebox';
import { defineConfig, Duration, Size } from '@appweaver/common';

/** The store of the rate limit counters. */
export enum RateLimitStore {
  /** The connection of the `Memory` provider when it has one (`redis`), otherwise the process. */
  Auto = 'auto',
  /** The process, so every server counts on its own. */
  Local = 'local'
}

export const serverConfig = defineConfig('server', {
  /** HTTP server listening port. Default: `5000`. */
  PORT: Type.Integer({ default: 5000 }),
  /** HTTP server listening host/IP. Default: `'0.0.0.0'`. */
  HOST: Type.String({ default: '0.0.0.0' }),
  /** Listen for requests when the application starts, `false` to serve only `app.server.inject()`, i.e. in the
   *  end-to-end tests. Default: `true`. */
  LISTEN: Type.Boolean({ default: true }),
  /** Base path prefix for all API routes. Default: `'/api'`. */
  API_PREFIX: Type.String({ default: '/api' }),
  /** Maximum request body size, i.e. of a multipart file upload, bytes or a size string. Default: `'100MB'`. */
  BODY_MAX_SIZE: Size({ default: '100MB', minimum: 1 }),
  /** Maximum size of a JSON request body, parsed at once on the event loop, bytes or a size string. Default:
   * `'1MB'`. */
  JSON_BODY_MAX_SIZE: Size({ default: '1MB', minimum: 1 }),
  /** Enable serving static files from the disk. Default: `true`. */
  STATIC_ENABLED: Type.Boolean({ default: true }),
  /** Directory containing static files. Default: `'./public'`. */
  STATIC_DIR_PATH: Type.String({ default: './public' }),
  /** URL prefix for static file routes. Default: `'/public'`. */
  STATIC_ROUTE_PREFIX: Type.String({ default: '/public' }),
  /** HTTP headers for static files. Format of entry: "{header}: {value}". Default: `[]`. */
  STATIC_RESPONSE_HEADERS: Type.Array(Type.String(), { default: [] }),
  /** Cache-Control max-age for static files, milliseconds or a duration string. Default: `'30d'`. */
  STATIC_MAX_AGE: Duration({ default: '30d' }),
  /** Host allowed accessing static files (CORS). */
  STATIC_ALLOWED_HOST: Type.Optional(Type.String()),
  /** The time a request may take from its routing to its response, milliseconds or a duration string, before it answers `503`
   * `REQUEST_TIMEOUT` and its `request.signal` is aborted; `0` for none. The work of the request is not cancelled: a
   * synchronous SQLite query runs to its end. A route sets its own with its `timeout` option. Default: `60000`. */
  REQUEST_TIMEOUT: Duration({ default: 60_000, minimum: 0 }),
  /** The timeout of the routes transferring files: the file downloads and uploads, the exports and the static files,
   * milliseconds or a duration string; `0` for none. Default: `3600000` (an hour). */
  TRANSFER_TIMEOUT: Duration({ default: 3_600_000, minimum: 0 }),
  /** The reverse proxies whose `X-Forwarded-*` headers are trusted, `request.ip` (the key of the rate limits) then being
   * the address the nearest untrusted hop forwarded: `false` for none, the address of the connection; a number of
   * proxy hops in front of the server (`1` behind one load balancer), only for a server reachable through its proxies
   * alone, since a client connecting directly is then trusted as a proxy; or a comma-separated list of the IP addresses,
   * CIDR ranges and `loopback`, `linklocal`, `uniquelocal` of the proxies, the header being trusted only from them.
   * `true` trusts every hop, the first address of `X-Forwarded-For` then being chosen by the client unless every
   * request comes through a proxy replacing that header. Default: `false`. */
  TRUST_PROXY: Type.Union(
    [Type.Boolean(), Type.Integer({ minimum: 0 }), Type.String()],
    { default: false }
  ),
  /** Enable HTTP request/response logging. Default: `false`. */
  REQUEST_LOGGING_ENABLED: Type.Boolean({ default: false }),
  /** Append the message of the database to the detail of a database error response, in every environment. Default: `false`. */
  ERROR_DATABASE_MESSAGE_ENABLED: Type.Boolean({ default: false }),
  /** Maximum number of validation errors a failed request responds with. Above `1` the whole request is validated and
   * every failure is reported, otherwise the validation stops at the first one. Default: `20`. */
  ERROR_RESPONSE_MAX_COUNT: Type.Integer({ default: 20 })
});

/** A content encoding of the response compression. */
export enum CompressionEncodingType {
  Zstd = 'zstd',
  Brotli = 'br',
  Gzip = 'gzip',
  Deflate = 'deflate'
}

export const compressionConfig = defineConfig('server.compression', {
  /** Compress the responses the client accepts compressed, `false` when a reverse proxy or a CDN compresses them
   * already. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** The size from which a response is compressed, smaller ones are sent as they are, bytes or a size string.
   * Default: `'1KB'`. */
  THRESHOLD: Size({ default: '1KB' }),
  /** The encodings in the server's order of preference, among those the client accepts. `br` compresses about half
   * as fast as `zstd` and `gzip`. Default: `['zstd', 'gzip']`. */
  ENCODINGS: Type.Array(Type.Enum(CompressionEncodingType), {
    default: [CompressionEncodingType.Zstd, CompressionEncodingType.Gzip]
  }),
  /** The level of each encoding by its name (`zstd`, `br`, `gzip`, the last one also for `deflate`), over the
   * defaults `{ zstd: 3, br: 4, gzip: 6 }`. Default: `{}`. */
  LEVELS: Type.Record(Type.String(), Type.Integer({ minimum: 0 }), {
    default: {}
  }),
  /** The size up to which a response is compressed on the event loop, the larger ones and the streams in the thread
   * pool of libuv, bytes or a size string. Default: the plugin's, by the number of CPUs. */
  SYNC_THRESHOLD: Type.Optional(Size({ minimum: 0 })),
  /** Send a response with `Cache-Control: no-transform` as it is. Default: `true`. */
  RESPECT_NO_TRANSFORM: Type.Boolean({ default: true })
});

export const rateLimitConfig = defineConfig('rateLimit', {
  /** Enable global rate limiting middleware. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** Maximum requests allowed per time window. Default: `1000`. */
  MAX: Type.Integer({ default: 1000 }),
  /** Rate limit window, milliseconds or a duration string. Default: `60000` (1 min). */
  WINDOW: Duration({ default: 60000, minimum: 1 }),
  /** IP addresses/patterns exempt from rate limiting. */
  ALLOW_LIST: Type.Optional(Type.Array(Type.String())),
  /** Store of the counters. Values: `auto` (the connection of the `Memory` provider when it has one, i.e. `redis`,
   * otherwise the process), `local` (the process). Default: `'auto'`. */
  STORE: Type.Enum(RateLimitStore, { default: RateLimitStore.Auto }),
  /** Skip rate limiting instead of failing requests when the store errors, e.g. while Redis is down. Default: `true`. */
  SKIP_ON_ERROR: Type.Boolean({ default: true }),
  /** The same for the secure routes (`rateLimit.secure`), which otherwise respond with `503`. Default: `false`. */
  SECURE_SKIP_ON_ERROR: Type.Boolean({ default: false })
});

export const swaggerConfig = defineConfig('swagger', {
  /** Enable Swagger/OpenAPI documentation UI. Default: `true`. */
  ENABLED: Type.Boolean({ default: true }),
  /** URL path for the Swagger UI. Default: `'/swagger'`. */
  PATH: Type.String({ default: '/swagger' }),
  /** Hide untagged endpoints from documentation. Default: `false`. */
  HIDE_UNTAGGED: Type.Boolean({ default: false })
});

export const corsConfig = defineConfig('cors', {
  /** Allowed origins for CORS requests, where `'*'` allows any origin, logged as a warning at startup outside of the
   * `dev`, `local` and `test` environments. Default: `['*']`. */
  ORIGIN: Type.Array(Type.String(), { default: ['*'] }),
  /** Allowed HTTP methods. Default: `['*']`. */
  METHODS: Type.Array(Type.String(), { default: ['*'] }),
  /** Allowed request headers. `traceparent`, `tracestate`, `baggage` and `x-request-id` are always allowed. Default:
   * `['*']`. */
  ALLOWED_HEADERS: Type.Array(Type.String(), { default: ['*'] }),
  /** Headers exposed to the browser. `traceresponse` and `x-request-id` are always exposed. Default: `['*']`. */
  EXPOSED_HEADERS: Type.Array(Type.String(), { default: ['*'] }),
  /** Preflight response cache duration, milliseconds or a duration string of whole seconds. Default: `'1d'`. */
  MAX_AGE: Duration({ default: '1d' }),
  /** Allow credentials (cookies, auth headers). Default: `true`. */
  CREDENTIALS: Type.Boolean({ default: true })
});
