import fastify from 'fastify';
import { configOverrides } from '@appweaver/common';
import { registerCors } from '../../server/cors';
import { Server } from '../../types/server';

describe('cors', () => {
  let server: Server;

  const start = async () => {
    server = fastify();
    jest.spyOn(server.log, 'warn').mockImplementation(() => undefined);
    registerCors(server);
    server.get('/api/info', async () => ({}));
    await server.ready();
  };

  afterEach(async () => {
    await server?.close();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('registerCors', () => {
    test('allows and exposes the headers correlating a client with its request', async () => {
      configOverrides.CORS_ALLOWED_HEADERS = ['content-type'];
      await start();

      const preflight = await server.inject({
        method: 'OPTIONS',
        url: '/api/info',
        headers: {
          origin: 'https://app.test',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'traceparent'
        }
      });
      const response = await server.inject({
        url: '/api/info',
        headers: { origin: 'https://app.test' }
      });

      expect(preflight.headers['access-control-allow-headers']).toBe(
        'content-type, traceparent, tracestate, baggage, x-request-id'
      );
      expect(response.headers['access-control-allow-origin']).toBe('*');
      expect(response.headers['access-control-expose-headers']).toBe(
        '*, traceresponse, x-request-id'
      );
    });

    describe('with the cookies of the tokens', () => {
      const preflight = (headers: string) =>
        server.inject({
          method: 'OPTIONS',
          url: '/api/info',
          headers: {
            origin: 'https://app.test',
            'access-control-request-method': 'DELETE',
            'access-control-request-headers': headers
          }
        });

      beforeEach(() => {
        configOverrides.CORS_ORIGIN = ['https://app.test'];
        configOverrides.SECURITY_COOKIES_ENABLED = true;
      });

      test('names the methods and allows back the headers asked for, in place of the * of a request with credentials', async () => {
        await start();

        const response = await preflight('x-csrf-token, x-tenant-id');

        expect(response.headers['access-control-allow-origin']).toBe(
          'https://app.test'
        );
        expect(response.headers['access-control-allow-credentials']).toBe(
          'true'
        );
        expect(response.headers['access-control-allow-methods']).toBe(
          'GET, HEAD, POST, PUT, PATCH, DELETE'
        );
        expect(response.headers['access-control-allow-headers']).toBe(
          'x-csrf-token, x-tenant-id'
        );
      });

      test('exposes by name the CSRF token and the headers a client reads, in place of the *', async () => {
        await start();
        const exposed = async () =>
          (
            await server.inject({
              url: '/api/info',
              headers: { origin: 'https://app.test' }
            })
          ).headers['access-control-expose-headers'];

        expect(await exposed()).toBe(
          '*, traceresponse, x-request-id, x-csrf-token, content-disposition, etag, retry-after, ' +
            'x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset'
        );

        await server.close();
        configOverrides.CORS_EXPOSED_HEADERS = ['x-total'];
        await start();

        expect(await exposed()).toBe(
          'x-total, traceresponse, x-request-id, x-csrf-token'
        );
      });

      test('adds the headers of the cookies to the listed ones, keeping the listed methods', async () => {
        configOverrides.CORS_ALLOWED_HEADERS = ['content-type'];
        configOverrides.CORS_METHODS = ['GET', 'POST'];
        await start();

        const response = await preflight('x-csrf-token');

        expect(response.headers['access-control-allow-methods']).toBe(
          'GET, POST'
        );
        expect(response.headers['access-control-allow-headers']).toBe(
          'content-type, traceparent, tracestate, baggage, x-request-id, x-auth-cookies, x-csrf-token, x-xsrf-token'
        );
      });
    });

    test('warns of any origin allowed outside of development', async () => {
      configOverrides.APP_ENV = 'production';
      await start();
      expect(server.log.warn).toHaveBeenCalledTimes(1);

      await server.close();
      configOverrides.CORS_ORIGIN = ['https://app.test'];
      await start();
      const response = await server.inject({
        url: '/api/info',
        headers: { origin: 'https://app.test' }
      });

      expect(server.log.warn).not.toHaveBeenCalled();
      expect(response.headers['access-control-allow-origin']).toBe(
        'https://app.test'
      );
    });
  });
});
