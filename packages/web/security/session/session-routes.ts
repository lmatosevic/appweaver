import { AuthType, ErrorCode, ResourceError } from '@appweaver/common';
import { inject } from '@appweaver/core';
import { JwtPayload } from '../../types/http-auth';
import { clearAuthCookies } from '../jwt';
import { Server } from '../../types/server';
import {
  authEndOtherSessionsSchema,
  authEndSessionSchema,
  authSessionsSchema
} from './session-schema';
import { SessionService } from './session-service';

/**
 * Registers the routes of the sessions of the signed-in user: their list, and ending one of them or all the others.
 * Left out without a session store (`security.sessionStore.provider: none`) or without refresh tokens
 * (`security.jwt.refreshEnabled`).
 *
 * @param {Server} server - The server to register the routes on.
 */
export async function sessionRoutes(server: Server): Promise<void> {
  const { authenticate, currentUser } = server;

  const sessions = inject(SessionService);
  if (!sessions.enabled()) {
    return;
  }

  /** The session of the tokens of a request. */
  const currentId = (user: unknown) => (user as JwtPayload).sid;

  server.get(
    '/',
    {
      schema: authSessionsSchema,
      onRequest: authenticate([AuthType.Jwt])
    },
    async (request, reply) =>
      reply.send({
        sessions: await sessions.list(currentUser(), currentId(request.user))
      })
  );

  server.delete(
    '/:id',
    {
      schema: authEndSessionSchema,
      onRequest: authenticate([AuthType.Jwt])
    },
    async (request, reply) => {
      const current = currentId(request.user);
      const id = request.params.id === 'current' ? current : request.params.id;
      if (!id || !(await sessions.end(currentUser(), id, current))) {
        throw new ResourceError(
          ErrorCode.ResourceNotFound,
          'Session not found',
          { model: 'AuthSession', id: request.params.id }
        );
      }
      if (id === current) {
        clearAuthCookies(reply);
      }
      return reply.code(204).send(null);
    }
  );

  server.delete(
    '/',
    {
      schema: authEndOtherSessionsSchema,
      onRequest: authenticate([AuthType.Jwt])
    },
    async (request, reply) => {
      await sessions.endOthers(currentUser(), currentId(request.user));
      return reply.code(204).send(null);
    }
  );
}
