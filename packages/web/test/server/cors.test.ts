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

    test('allows the headers of the requests with cookies by name', async () => {
      configOverrides.CORS_ORIGIN = ['https://app.test'];
      configOverrides.SECURITY_COOKIES_ENABLED = true;
      await start();

      const preflight = await server.inject({
        method: 'OPTIONS',
        url: '/api/info',
        headers: {
          origin: 'https://app.test',
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'x-csrf-token'
        }
      });

      expect(preflight.headers['access-control-allow-headers']).toBe(
        '*, traceparent, tracestate, baggage, x-request-id, x-auth-cookies, x-csrf-token, x-xsrf-token, content-type'
      );
      expect(preflight.headers['access-control-allow-credentials']).toBe(
        'true'
      );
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
