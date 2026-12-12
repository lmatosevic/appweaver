import { IncomingMessage } from 'node:http';
import { Server } from '../types/server';

/** The header a client sends its correlation ID in, answered with the ID of the request. */
export const REQUEST_ID_HEADER = 'x-request-id';

// An ID safe to log and to store, i.e. a UUID or a ULID
const REQUEST_ID_PATTERN = /^[\w.:-]{1,128}$/;

/**
 * The options of the Fastify server for the ID of a request: the `X-Request-Id` header of the client when it is a
 * valid ID, so the logs, the audit log and the problem details of the request carry the correlation ID of the client,
 * otherwise a generated one.
 *
 * @return {{ genReqId: Function }} The generator of the request IDs.
 */
export function requestIdOptions(): {
  genReqId: (request: IncomingMessage) => string;
} {
  let count = 0;
  return {
    genReqId: (request) => {
      const id = request.headers[REQUEST_ID_HEADER];
      return typeof id === 'string' && REQUEST_ID_PATTERN.test(id)
        ? id
        : `req-${(++count).toString(36)}`;
    }
  };
}

/**
 * Answers every request with its ID in the `X-Request-Id` header.
 *
 * @param {Server} server - The server.
 */
export function registerRequestId(server: Server): void {
  server.addHook('onRequest', (request, reply, done) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    done();
  });
}
