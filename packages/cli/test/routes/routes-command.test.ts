const routes = jest.fn();
jest.mock('@appweaver/core', () => ({
  createApp: jest.fn(async () => undefined),
  inject: jest.fn(() => ({ routes })),
  isDefined: jest.fn(() => true)
}));
jest.mock('@appweaver/core/internal', () => ({
  context: {
    resource: {
      routes: new Map([
        [
          'Post',
          {
            basePath: 'posts',
            config: {
              modelName: 'Post',
              defaults: { roles: ['Admin'] },
              mcp: { actions: ['find'] }
            }
          }
        ]
      ])
    }
  }
}));
jest.mock('@appweaver/web', () => ({
  resourceRoutesPrefix: (basePath: string) => `/api/${basePath}`,
  routeAccess: (_: string, config: { defaults?: object }) =>
    config.defaults ?? {}
}));

import { Command } from 'commander';
import { isDefined } from '@appweaver/core';
import { routesCommand } from '../../routes';

/** Parses the arguments of `weaver routes`, resolving the exit code. */
async function weaverRoutes(...args: string[]): Promise<number> {
  const program = new Command('weaver');
  routesCommand(program);
  return new Promise((resolve) => {
    jest
      .spyOn(process, 'exit')
      .mockImplementation(((code: number) => resolve(code)) as never);
    void program.parseAsync(['routes', ...args], { from: 'user' });
  });
}

describe('routes-command', () => {
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    routes.mockResolvedValue([
      {
        method: 'GET',
        url: '/api/posts/:id',
        config: {
          resourceModelName: 'Post',
          resourceRouteName: 'find',
          roles: ['Admin'],
          cache: { ttl: 1000 }
        }
      }
    ]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('routesCommand', () => {
    test('prints the routes and the tools of every model', async () => {
      expect(await weaverRoutes()).toBe(0);
      expect(log.mock.calls[0][0]).toBe(
        [
          'Post',
          '  GET   /api/posts/:id  find  roles Admin  cache 1000 ms user',
          '  tool  post_find       find  roles Admin'
        ].join('\n')
      );
    });

    test('prints the report of a model as JSON', async () => {
      expect(await weaverRoutes('--model', 'tag', '--json')).toBe(0);
      expect(JSON.parse(log.mock.calls[0][0])).toEqual([]);
    });

    test('fails without the web module', async () => {
      jest.mocked(isDefined).mockReturnValueOnce(false);

      expect(await weaverRoutes()).toBe(1);
      expect(error).toHaveBeenCalledWith(
        'weaver routes needs the @appweaver/web module, which is disabled'
      );
    });

    test('reports a failure of the application', async () => {
      routes.mockRejectedValueOnce(new Error('Broken model'));

      expect(await weaverRoutes()).toBe(1);
      expect(error).toHaveBeenCalledWith(
        'Listing the routes failed',
        expect.any(Error)
      );
    });
  });
});
