import fastify from 'fastify';
import { registerRequestId, requestIdOptions } from '../../server/request-id';
import { Server } from '../../types/server';

describe('request-id', () => {
  let server: Server;

  beforeEach(async () => {
    server = fastify(requestIdOptions());
    registerRequestId(server);
    server.get('/id', async (request) => ({ id: request.id }));
    await server.ready();
  });

  afterEach(async () => {
    await server.close();
  });

  describe('requestIdOptions', () => {
    test('takes the ID of the X-Request-Id header', async () => {
      const response = await server.inject({
        url: '/id',
        headers: { 'x-request-id': '5e0f0d3c-8f0b-4c53-9a57-0d2a3c1b9e77' }
      });

      expect(response.json()).toEqual({
        id: '5e0f0d3c-8f0b-4c53-9a57-0d2a3c1b9e77'
      });
    });

    test('generates the ID of a request without the header', async () => {
      const first = await server.inject({ url: '/id' });
      const second = await server.inject({ url: '/id' });

      expect(first.json()).toEqual({ id: 'req-1' });
      expect(second.json()).toEqual({ id: 'req-2' });
    });

    test('generates the ID of a request with an invalid header', async () => {
      for (const id of ['', 'a b', '<script>', 'x'.repeat(129)]) {
        const response = await server.inject({
          url: '/id',
          headers: { 'x-request-id': id }
        });

        expect(response.json().id).toMatch(/^req-\w+$/);
      }
    });
  });

  describe('registerRequestId', () => {
    test('answers the ID of the request in the X-Request-Id header', async () => {
      const sent = await server.inject({
        url: '/id',
        headers: { 'x-request-id': 'checkout-42' }
      });
      const generated = await server.inject({ url: '/missing' });

      expect(sent.headers['x-request-id']).toBe('checkout-42');
      expect(generated.headers['x-request-id']).toBe('req-1');
    });
  });
});
