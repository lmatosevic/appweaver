import fastifyCors from '@fastify/cors';
import { appConfig, isDevelopmentEnvironment } from '@appweaver/common';
import { Server } from '../types/server';
import { REQUEST_ID_HEADER } from './request-id';
import { corsConfig } from './server-config';
import { authCookiesConfig } from '../security/security-config';
import { AUTH_COOKIES_HEADER, CSRF_HEADERS } from '../security/jwt/jwt-cookies';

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
  server.register(fastifyCors, {
    // @fastify/cors matches a '*' inside a list literally, so it goes alone
    origin: corsConfig.ORIGIN.includes('*') ? '*' : corsConfig.ORIGIN,
    methods: corsConfig.METHODS,
    allowedHeaders: [
      ...corsConfig.ALLOWED_HEADERS,
      'traceparent',
      'tracestate',
      'baggage',
      REQUEST_ID_HEADER,
      // A request with cookies has credentials, so its headers are allowed by name
      ...(authCookiesConfig.ENABLED
        ? [AUTH_COOKIES_HEADER, ...CSRF_HEADERS, 'content-type']
        : [])
    ],
    exposedHeaders: [
      ...corsConfig.EXPOSED_HEADERS,
      'traceresponse',
      REQUEST_ID_HEADER
    ],
    // In seconds, the unit of Access-Control-Max-Age
    maxAge: Math.floor(corsConfig.MAX_AGE / 1000),
    credentials: corsConfig.CREDENTIALS
  });
}
