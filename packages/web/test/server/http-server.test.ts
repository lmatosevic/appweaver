import Fastify from 'fastify';
import { trackRoutes } from '../../server/route-registry';

// The server of the application needs every module, a tracked bare one stands for it
jest.mock('../../server/create-server', () => ({
  createServer: () => {
    const server = Fastify();
    trackRoutes(server);
    return server;
  }
}));

import { HttpServer } from '../../server/http-server';

describe('http-server', () => {
  describe('HttpServer', () => {
    test('lists the routes of the server once it is ready', async () => {
      const server = new HttpServer();
      server.instance.get(
        '/reports',
        { config: { roles: ['Admin'] } } as any,
        async () => ({})
      );

      const routes = await server.routes();

      expect(routes).toEqual([
        { method: 'GET', url: '/reports', config: { roles: ['Admin'] } }
      ]);
      await server.instance.close();
    });
  });
});
