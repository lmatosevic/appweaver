import fastifyCors from '@fastify/cors';
import { appConfig, isDevelopmentEnvironment } from '@appweaver/common';
import { Server } from '../types/server';
import { REQUEST_ID_HEADER } from './request-id';
import { corsConfig } from './server-config';
import { authCookiesConfig } from '../security/security-config';
import { AUTH_COOKIES_HEADER, CSRF_HEADERS } from '../security/jwt/jwt-cookies';

/** The headers a `*` of `cors.exposedHeaders` stands for in the answer of a request with cookies. */
const CREDENTIALED_EXPOSED_HEADERS = [
  'content-disposition',
  'etag',
  'retry-after',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset'
];

/**
 * Registers the CORS rules of the `cors` config. The headers correlating a client with its request are always
 * allowed (`traceparent`, `tracestate`, `baggage`, `x-request-id`) and exposed (`traceresponse`, `x-request-id`),
 * since a `*` covers no header of a request with credentials.
 *
 * @param {Server} server - The server.
 */
export function registerCors(server: Server): void {
  if (
    corsConfig.ORIGIN.includes('*') &&
    !isDevelopmentEnvironment(appConfig.ENV)
  ) {
    server.log.warn(
      { env: appConfig.ENV },
      'CORS allows any origin: set cors.origin to the origins of the clients'
    );
  }
  // A request with cookies has credentials, for which a `*` names no method and no header: the methods are listed,
  // the headers a preflight asks for are allowed back, which is what a `*` allows the other requests, and the headers
  // a client reads are exposed by name
  const withCookies = authCookiesConfig.ENABLED;
  const anyHeader = corsConfig.ALLOWED_HEADERS.includes('*');
  server.register(fastifyCors, {
    // @fastify/cors matches a '*' inside a list literally, so it goes alone
    origin: corsConfig.ORIGIN.includes('*') ? '*' : corsConfig.ORIGIN,
    methods:
      withCookies && corsConfig.METHODS.includes('*')
        ? ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
        : corsConfig.METHODS,
    ...(withCookies && anyHeader
      ? {}
      : {
          allowedHeaders: [
            ...corsConfig.ALLOWED_HEADERS,
            'traceparent',
            'tracestate',
            'baggage',
            REQUEST_ID_HEADER,
            ...(withCookies ? [AUTH_COOKIES_HEADER, ...CSRF_HEADERS] : [])
          ]
        }),
    exposedHeaders: [
      ...corsConfig.EXPOSED_HEADERS,
      'traceresponse',
      REQUEST_ID_HEADER,
      ...(withCookies ? [CSRF_HEADERS[0]] : []),
      ...(withCookies && corsConfig.EXPOSED_HEADERS.includes('*')
        ? CREDENTIALED_EXPOSED_HEADERS
        : [])
    ],
    // In seconds, the unit of Access-Control-Max-Age
    maxAge: Math.floor(corsConfig.MAX_AGE / 1000),
    credentials: corsConfig.CREDENTIALS
  });
}
