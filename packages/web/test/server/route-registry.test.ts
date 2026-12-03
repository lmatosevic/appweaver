import Fastify from 'fastify';
import { registeredRoutes, trackRoutes } from '../../server/route-registry';

describe('route-registry', () => {
  describe('trackRoutes', () => {
    test('records every route with its config, every method on its own, without the HEAD ones', async () => {
      const server = Fastify();
      trackRoutes(server);

      server.get(
        '/posts/:id',
        { config: { resourceRouteName: 'find' } },
        () => ({})
      );
      server.route({
        method: ['PUT', 'PATCH'],
        url: '/posts/:id',
        handler: () => ({})
      });
      await server.ready();

      expect(registeredRoutes(server as any)).toEqual([
        {
          method: 'GET',
          url: '/posts/:id',
          config: { resourceRouteName: 'find' }
        },
        { method: 'PUT', url: '/posts/:id', config: {} },
        { method: 'PATCH', url: '/posts/:id', config: {} }
      ]);
      await server.close();
    });
  });

  describe('registeredRoutes', () => {
    test('lists none of a server not tracked', () => {
      expect(registeredRoutes(Fastify() as any)).toEqual([]);
    });
  });
});
