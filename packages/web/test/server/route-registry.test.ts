import Fastify from 'fastify';
import { configOverrides } from '@appweaver/common';
import {
  registeredRoutes,
  resourceRoutesPrefix,
  trackRoutes
} from '../../server/route-registry';

describe('route-registry', () => {
  describe('trackRoutes', () => {
    test('records every route with its config, every method on its own, without the HEAD ones', async () => {
      const server = Fastify();
      trackRoutes(server);

      server.get(
        '/posts/:id',
        { config: { resourceRouteName: 'find' }, schema: { security: [] } },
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
          config: { resourceRouteName: 'find' },
          security: []
        },
        { method: 'PUT', url: '/posts/:id', config: {} },
        { method: 'PATCH', url: '/posts/:id', config: {} }
      ]);
      await server.close();
    });
  });

  describe('resourceRoutesPrefix', () => {
    afterEach(() => {
      delete configOverrides.SERVER_API_PREFIX;
    });

    test('prefixes a base path with the API prefix', () => {
      configOverrides.SERVER_API_PREFIX = '/v1/';

      expect(resourceRoutesPrefix('posts')).toBe('/v1/posts');
      expect(resourceRoutesPrefix('/public/posts')).toBe('/v1/public/posts');
    });
  });

  describe('registeredRoutes', () => {
    test('lists none of a server not tracked', () => {
      expect(registeredRoutes(Fastify() as any)).toEqual([]);
    });
  });
});
