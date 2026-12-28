import Fastify, { FastifyInstance } from 'fastify';
import { ROUTE } from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { ProblemDetailsSchema } from '../../errors';
import { registerRoute } from '../../server/register-route';
import { resetContext } from '@appweaver/testing';

describe('register-route', () => {
  let server: FastifyInstance;
  const authenticateOptional = jest.fn(async () => undefined);

  /** Copies the registered routes to a server, as the application does. */
  const buildRoutes = async () => {
    const builders = context.definitions
      .filter((definition) => definition.name === ROUTE)
      .map((definition) => definition.value as (server: any) => Promise<void>);

    for (const builder of builders) {
      await builder(server);
    }

    await server.ready();
  };

  beforeEach(() => {
    resetContext();
    authenticateOptional.mockClear();

    server = Fastify({ logger: false });
    server.addSchema(ProblemDetailsSchema);
    server.decorate('authenticate', () => async () => {});
    server.decorate('authenticateOptional', () => authenticateOptional);
    server.decorate('recaptcha', async () => {});
    server.decorate('turnstile', async (request: any) => {
      if (!request.headers['x-turnstile-token']) {
        throw new Error('Missing Turnstile token');
      }
    });
  });

  afterEach(async () => {
    await server.close();
  });

  afterAll(() => {
    resetContext();
  });

  describe('registerRoute', () => {
    test('registers a GET route together with its HEAD route', async () => {
      registerRoute(
        (router) => {
          router.get('/ping', async () => ({ pong: true }));
        },
        { public: true }
      );

      await buildRoutes();

      const get = await server.inject({ method: 'GET', url: '/ping' });
      expect(get.statusCode).toBe(200);
      expect(get.json()).toEqual({ pong: true });

      const head = await server.inject({ method: 'HEAD', url: '/ping' });
      expect(head.statusCode).toBe(200);
    });

    test('reads the credentials of a public route, unless it takes none', async () => {
      registerRoute((router) => router.get('/open', async () => 'ok'), {
        public: true
      });
      registerRoute((router) => router.get('/raw', async () => 'ok'), {
        public: true,
        auth: []
      });
      await buildRoutes();

      await server.inject({ url: '/raw' });
      expect(authenticateOptional).not.toHaveBeenCalled();
      await server.inject({ url: '/open' });
      expect(authenticateOptional).toHaveBeenCalledTimes(1);
    });

    test('serves a public route without a database, which authenticates nobody', async () => {
      await server.close();
      server = Fastify({ logger: false });
      server.addSchema(ProblemDetailsSchema);
      registerRoute((router) => router.get('/open', async () => 'ok'), {
        public: true
      });
      await buildRoutes();

      const response = await server.inject({
        url: '/open',
        headers: { authorization: 'Bearer token' }
      });

      expect(response.statusCode).toBe(200);
    });

    test('marks the routes registered at the root instead of under the API prefix', () => {
      registerRoute(() => {}, { public: true });
      registerRoute(() => {}, { public: true, apiPrefix: false });

      const builders = context.definitions
        .filter((definition) => definition.name === ROUTE)
        .map((definition) => (definition.value as any).apiPrefix);

      expect(builders).toEqual([true, false]);
    });

    test('registers the routes of the other methods', async () => {
      registerRoute(
        (router) => {
          router.post('/items', async () => ({ created: true }));
          router.delete('/items/:id', async () => ({ deleted: true }));
        },
        { public: true }
      );

      await buildRoutes();

      const post = await server.inject({ method: 'POST', url: '/items' });
      expect(post.json()).toEqual({ created: true });

      const del = await server.inject({ method: 'DELETE', url: '/items/1' });
      expect(del.json()).toEqual({ deleted: true });
    });

    test('verifies the Turnstile token of a route enabling it', async () => {
      registerRoute(
        (router) => {
          router.post('/contact', async () => ({ sent: true }));
        },
        { public: true, turnstileAction: 'contact' }
      );

      await buildRoutes();

      const rejected = await server.inject({ method: 'POST', url: '/contact' });
      expect(rejected.statusCode).toBe(500);

      const accepted = await server.inject({
        method: 'POST',
        url: '/contact',
        headers: { 'x-turnstile-token': 'token' }
      });
      expect(accepted.json()).toEqual({ sent: true });
    });

    test('verifies no Turnstile token of a route not enabling it', async () => {
      registerRoute(
        (router) => {
          router.post('/contact', async () => ({ sent: true }));
        },
        { public: true }
      );

      await buildRoutes();

      const response = await server.inject({ method: 'POST', url: '/contact' });
      expect(response.json()).toEqual({ sent: true });
    });
  });
});
