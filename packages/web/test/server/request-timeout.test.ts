import fastify from 'fastify';
import { fastifyRequestContext } from '@fastify/request-context';
import fastifyStatic from '@fastify/static';
import { AsyncResource } from 'node:async_hooks';
import { configOverrides, ErrorCode } from '@appweaver/common';
import { runInAuthContext } from '@appweaver/core';
import { resetContext } from '@appweaver/testing';
import { errorHandler } from '../../errors/error-handler';
import {
  registerRequestTimeout,
  requestTimeoutOptions,
  transferTimeout
} from '../../server/request-timeout';
import { Server } from '../../types/server';

const NO_TIMEOUT = 2 ** 31 - 1;

describe('request-timeout', () => {
  let server: Server;
  const timeouts = new Map<string, number | undefined>();

  /** A server of the config, recording the timeout Fastify gives each route. */
  const start = async (routes: (server: Server) => void) => {
    server = fastify(requestTimeoutOptions());
    server.register(fastifyRequestContext, {
      createAsyncResource: () =>
        runInAuthContext(() => new AsyncResource('appweaver-request'))
    });
    server.setErrorHandler(errorHandler);
    registerRequestTimeout(server);
    server.addHook('onRoute', (route) => {
      timeouts.set(route.url, route.handlerTimeout);
    });
    server.after(() => routes(server));
    await server.ready();
  };

  const slow = (ms: number) => async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return { ok: true };
  };

  beforeEach(() => {
    resetContext();
    timeouts.clear();
  });

  afterEach(async () => {
    await server?.close();
    delete configOverrides.SERVER_REQUEST_TIMEOUT;
    delete configOverrides.SERVER_TRANSFER_TIMEOUT;
    delete configOverrides.SERVER_STATIC_ENABLED;
    delete configOverrides.SERVER_STATIC_ROUTE_PREFIX;
  });

  describe('requestTimeoutOptions', () => {
    test('sets the timeout of the server from server.requestTimeout', () => {
      expect(requestTimeoutOptions()).toEqual({ handlerTimeout: 60_000 });

      configOverrides.SERVER_REQUEST_TIMEOUT = 0;
      expect(requestTimeoutOptions()).toEqual({ handlerTimeout: 0 });
    });
  });

  describe('registerRequestTimeout', () => {
    test('answers 503 REQUEST_TIMEOUT once a request outlives the timeout', async () => {
      configOverrides.SERVER_REQUEST_TIMEOUT = 20;
      await start((s) => s.get('/slow', slow(200)));

      const response = await server.inject({ url: '/slow' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({
        code: ErrorCode.RequestTimeout,
        title: 'Request timed out'
      });
    });

    test('takes the timeout option of a route over the one of the server', async () => {
      configOverrides.SERVER_REQUEST_TIMEOUT = 20;
      await start((s) => {
        s.get('/longer', { config: { timeout: 1000 } }, slow(50));
        s.get('/none', { config: { timeout: 0 } }, slow(50));
        s.get('/own', { handlerTimeout: 500 }, slow(10));
      });

      expect((await server.inject({ url: '/longer' })).statusCode).toBe(200);
      expect((await server.inject({ url: '/none' })).statusCode).toBe(200);
      expect(timeouts.get('/none')).toBe(NO_TIMEOUT);
      expect(timeouts.get('/own')).toBe(500);
    });

    test('leaves a route without a timeout on a server without one', async () => {
      configOverrides.SERVER_REQUEST_TIMEOUT = 0;
      await start((s) => {
        s.get('/none', { config: { timeout: 0 } }, slow(1));
        s.get('/default', slow(1));
      });

      expect(timeouts.get('/none')).toBeUndefined();
      expect(timeouts.get('/default')).toBeUndefined();
    });

    test.each([
      ['/public', '/public*'],
      ['/public/', '/public/*'],
      ['/', '/*']
    ])(
      'gives the static files of %s server.transferTimeout, and them only',
      async (prefix, route) => {
        configOverrides.SERVER_TRANSFER_TIMEOUT = 120_000;
        configOverrides.SERVER_STATIC_ROUTE_PREFIX = prefix;
        await start((s) => {
          s.register(fastifyStatic, {
            root: __dirname,
            prefix,
            prefixAvoidTrailingSlash: true
          });
          s.get('/publication', slow(1));
          s.get('/public/report', slow(1));
        });

        expect(timeouts.get(route)).toBe(120_000);
        expect(timeouts.get('/publication')).toBeUndefined();
        expect(timeouts.get('/public/report')).toBeUndefined();
        expect(transferTimeout()).toBe(120_000);
      }
    );

    test('leaves the static route alone when the static files are off', async () => {
      configOverrides.SERVER_STATIC_ENABLED = false;
      await start((s) => s.get('/public*', slow(1)));

      expect(timeouts.get('/public*')).toBeUndefined();
    });
  });
});
