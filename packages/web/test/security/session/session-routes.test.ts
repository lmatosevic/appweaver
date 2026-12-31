import { AsyncResource } from 'node:async_hooks';
import Fastify from 'fastify';
import { fastifyRequestContext } from '@fastify/request-context';
import { configOverrides } from '@appweaver/common';
import { define, runInAuthContext, setAuthContext } from '@appweaver/core';
import { errorHandler } from '../../../errors/error-handler';
import { sessionRoutes } from '../../../security/session';
import { SessionService } from '../../../security/session/session-service';
import { requestValidation } from '../../../server/request-validation';
import schemas from '../../../server/schemas';
import { Server } from '../../../types/server';

describe('session-routes', () => {
  const user = { id: 1, email: 'user@test.com', roles: [] };
  let sessions: Record<string, jest.Mock>;
  let server: Server;
  /** The session of the tokens of the requests. */
  let sid: string | undefined;

  beforeEach(async () => {
    sid = 'sid-1';
    sessions = {
      enabled: jest.fn().mockReturnValue(true),
      list: jest.fn().mockResolvedValue([
        {
          id: 'sid-1',
          label: 'Firefox',
          createdAt: new Date('2026-11-01T12:00:00.000Z'),
          usedAt: new Date('2026-11-02T12:00:00.000Z'),
          expiresAt: new Date('2026-12-01T12:00:00.000Z'),
          current: true
        }
      ]),
      end: jest.fn().mockResolvedValue(true),
      endOthers: jest.fn().mockResolvedValue(2)
    };
    define(sessions as any, SessionService, 'override');

    server = await createServer();
  });

  afterEach(async () => {
    await server.close();
    delete configOverrides.SECURITY_COOKIES_ENABLED;
  });

  const createServer = async (): Promise<Server> => {
    const created = Fastify({
      logger: false,
      ...requestValidation()
    }) as unknown as Server;
    created.setErrorHandler(errorHandler);
    created.register(fastifyRequestContext, {
      createAsyncResource: () =>
        runInAuthContext(() => new AsyncResource('appweaver-request'))
    });
    created.decorate('authenticate', () => async (request: any) => {
      request.user = { sub: user.id, sid };
      setAuthContext({ authUser: user });
    });
    created.decorate('currentUser', () => user as any);
    created.register(schemas);
    created.register(sessionRoutes);
    await created.ready();
    return created;
  };

  const inject = (method: 'GET' | 'DELETE', url: string) =>
    server.inject({ method, url });

  test('lists the sessions of the user, with the one of the request', async () => {
    const response = await inject('GET', '/');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      sessions: [
        {
          id: 'sid-1',
          label: 'Firefox',
          createdAt: '2026-11-01T12:00:00.000Z',
          usedAt: '2026-11-02T12:00:00.000Z',
          expiresAt: '2026-12-01T12:00:00.000Z',
          current: true
        }
      ]
    });
    expect(sessions.list).toHaveBeenCalledWith(user, 'sid-1');
  });

  test('ends a session, or answers 404 for another', async () => {
    expect((await inject('DELETE', '/sid-2')).statusCode).toBe(204);
    expect(sessions.end).toHaveBeenCalledWith(user, 'sid-2', 'sid-1');

    sessions.end.mockResolvedValue(false);
    const missing = await inject('DELETE', '/sid-3');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('RESOURCE_NOT_FOUND');
  });

  test('ends the session of the request as current', async () => {
    expect((await inject('DELETE', '/current')).statusCode).toBe(204);
    expect(sessions.end).toHaveBeenCalledWith(user, 'sid-1', 'sid-1');
  });

  test('answers 400 for an ID no session has', async () => {
    for (const id of ['user:42', 'a'.repeat(65)]) {
      expect((await inject('DELETE', `/${id}`)).statusCode).toBe(400);
    }
    expect(sessions.end).not.toHaveBeenCalled();
  });

  test('removes the cookies of the tokens with the session of the request alone', async () => {
    configOverrides.SECURITY_COOKIES_ENABLED = true;

    const other = await inject('DELETE', '/sid-2');
    expect(other.headers['set-cookie']).toBeUndefined();

    for (const id of ['current', 'sid-1']) {
      const current = await inject('DELETE', `/${id}`);
      expect(current.headers['set-cookie']).toHaveLength(3);
    }
  });

  test('answers 404 for current with tokens of no session', async () => {
    sid = undefined;

    expect((await inject('DELETE', '/current')).statusCode).toBe(404);
    expect(sessions.end).not.toHaveBeenCalled();
  });

  test('ends the other sessions, keeping the one of the request', async () => {
    expect((await inject('DELETE', '/')).statusCode).toBe(204);
    expect(sessions.endOthers).toHaveBeenCalledWith(user, 'sid-1');
  });

  test('leaves the routes out without a session store', async () => {
    await server.close();
    sessions.enabled.mockReturnValue(false);
    server = await createServer();

    expect(server.hasRoute({ method: 'GET', url: '/' })).toBe(false);
  });
});
