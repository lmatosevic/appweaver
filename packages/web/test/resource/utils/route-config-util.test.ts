import {
  mergeRouteDefaults,
  resolveRouteConfig,
  resourceActions,
  routeAccess
} from '../../../resource/utils/route-config-util';

describe('route-config-util', () => {
  describe('mergeRouteDefaults', () => {
    test('applies the defaults to a route without config', () => {
      expect(
        mergeRouteDefaults('find', { roles: ['Admin'], cache: { ttl: 5000 } })
      ).toEqual({ roles: ['Admin'], cache: { ttl: 5000 } });
    });

    test('prefers the options the route sets', () => {
      expect(
        mergeRouteDefaults(
          'query',
          { cache: true, rateLimit: { max: 10 } },
          { cache: false }
        )
      ).toEqual({ cache: false, rateLimit: { max: 10 } });
    });

    test('replaces an object or array option as a whole', () => {
      expect(
        mergeRouteDefaults(
          'create',
          { rateLimit: { max: 10, timeWindow: '1 minute' }, roles: ['Admin'] },
          { rateLimit: { max: 2 }, roles: ['User'] }
        )
      ).toEqual({ rateLimit: { max: 2 }, roles: ['User'] });
    });

    test('ignores the route options left undefined', () => {
      expect(
        mergeRouteDefaults('find', { cache: true }, { cache: undefined })
      ).toEqual({ cache: true });
    });

    test('skips the cache defaults on the routes that do not cache', () => {
      const defaults = { cache: { ttl: 5000 }, roles: ['Admin'] };

      expect(mergeRouteDefaults('find', defaults)).toEqual(defaults);
      expect(mergeRouteDefaults('aggregate', defaults)).toEqual(defaults);
      for (const route of ['create', 'update', 'delete', 'export'] as const) {
        expect(mergeRouteDefaults(route, defaults)).toEqual({
          roles: ['Admin']
        });
      }
    });

    test('skips the method default on the routes other than query and aggregate', () => {
      expect(mergeRouteDefaults('query', { method: 'get' })).toEqual({
        method: 'get'
      });
      expect(mergeRouteDefaults('aggregate', { method: 'get' })).toEqual({
        method: 'get'
      });
      expect(mergeRouteDefaults('find', { method: 'get' })).toEqual({});
    });

    test('inherits no access default once the route sets an access option', () => {
      expect(
        mergeRouteDefaults(
          'create',
          { public: true, auth: ['jwt'], cache: true, rateLimit: false },
          { roles: ['Admin'] }
        )
      ).toEqual({ roles: ['Admin'], rateLimit: false });
    });

    test('inherits no reCAPTCHA default once the route sets a reCAPTCHA option', () => {
      expect(
        mergeRouteDefaults(
          'create',
          { recaptcha: true, recaptchaAction: 'create' },
          { recaptcha: false }
        )
      ).toEqual({ recaptcha: false });
    });

    test('inherits no Turnstile default once the route sets a Turnstile option', () => {
      expect(
        mergeRouteDefaults(
          'create',
          { turnstile: true, turnstileAction: 'create', recaptcha: true },
          { turnstileAction: 'signup' }
        )
      ).toEqual({ turnstileAction: 'signup', recaptcha: true });
    });
  });

  describe('resolveRouteConfig', () => {
    test('applies the defaults and the own config of a route', () => {
      expect(
        resolveRouteConfig('create', {
          defaults: { roles: ['User'], rateLimit: false },
          create: { roles: ['Admin'] }
        })
      ).toEqual({ roles: ['Admin'], rateLimit: false });
    });

    test('inherits the update config on the replace route', () => {
      const routesConfig = {
        update: { roles: ['Admin'], rateLimit: { max: 5 } }
      };

      expect(resolveRouteConfig('replace', routesConfig)).toEqual(
        routesConfig.update
      );
    });

    test('prefers the replace config over the update one', () => {
      const routesConfig = {
        update: { roles: ['User'], rateLimit: { max: 5 } },
        replace: { roles: ['Admin'] }
      };

      expect(resolveRouteConfig('replace', routesConfig)).toEqual({
        roles: ['Admin'],
        rateLimit: { max: 5 }
      });
      expect(resolveRouteConfig('update', routesConfig)).toEqual(
        routesConfig.update
      );
    });

    test('inherits the update, replace and bulk update config, in that order, on the bulk replace route', () => {
      expect(
        resolveRouteConfig('bulkReplace', {
          update: { roles: ['User'], rateLimit: false },
          replace: { roles: ['Editor'], recaptcha: true },
          bulkUpdate: { maxItems: 10 },
          bulkReplace: { returnRecords: false }
        })
      ).toEqual({
        roles: ['Editor'],
        rateLimit: false,
        recaptcha: true,
        maxItems: 10,
        returnRecords: false
      });
      expect(
        resolveRouteConfig('bulkReplace', {
          replace: { roles: ['Editor'] },
          bulkUpdate: { roles: ['Admin'] }
        }).roles
      ).toEqual(['Admin']);
    });

    test('keeps the replace config off the bulk update route', () => {
      expect(
        resolveRouteConfig('bulkUpdate', {
          update: { roles: ['User'] },
          replace: { roles: ['Admin'] },
          bulkUpdate: { maxItems: 5 }
        })
      ).toEqual({ roles: ['User'], maxItems: 5 });
    });
  });

  describe('resourceActions', () => {
    test('reads the actions, crud standing for the CRUD ones, which are the default', () => {
      expect([...resourceActions()]).toEqual([
        'find',
        'query',
        'create',
        'update',
        'replace',
        'delete'
      ]);
      expect([...resourceActions({ actions: ['crud', 'export'] })]).toContain(
        'export'
      );
      expect([...resourceActions({ actions: ['find', 'bulkCreate'] })]).toEqual(
        ['find', 'bulkCreate']
      );
    });

    test('reads files and series as the actions of the file and time series routes', () => {
      expect([...resourceActions({ actions: ['find', 'files'] })]).toEqual([
        'find',
        'fileUpload',
        'fileDelete',
        'fileVersions',
        'fileVersionDelete'
      ]);
      expect([...resourceActions({ actions: ['series'] })]).toEqual([
        'seriesWrite',
        'seriesQuery',
        'seriesDelete'
      ]);
      expect(resourceActions().has('fileUpload')).toBe(false);
    });
  });

  describe('routeAccess', () => {
    test('reads the access of a route, else of its parents and the defaults', () => {
      const routes = {
        defaults: { roles: ['staff'], cache: true },
        find: { public: true, exclude: true },
        update: { permissions: ['post:edit'] },
        create: { auth: ['apiKey'] }
      };

      expect(routeAccess('find', routes)).toEqual({ public: true });
      expect(routeAccess('query', routes)).toEqual({ roles: ['staff'] });
      expect(routeAccess('replace', routes)).toEqual({
        permissions: ['post:edit']
      });
      expect(routeAccess('create', routes)).toEqual({});
      expect(routeAccess('delete')).toEqual({});
    });
  });
});
