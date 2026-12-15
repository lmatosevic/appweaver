import { configOverrides } from '@appweaver/common';
import {
  appOrigin,
  authPagePath,
  routePath
} from '../../../security/pages/page-util';
import { clearConfigOverrides } from '../../fixtures/pages-fixture';

describe('page-util', () => {
  afterEach(() => {
    clearConfigOverrides();
  });

  describe('routePath', () => {
    test('joins the path of a config to the root', () => {
      expect(routePath('auth/')).toBe('/auth');
      expect(routePath('/api/auth')).toBe('/api/auth');
      expect(routePath('')).toBe('/');
    });
  });

  describe('authPagePath', () => {
    test('puts a page under the route prefix of the authentication', () => {
      expect(authPagePath('sign-in')).toBe('/auth/sign-in');
      configOverrides.SECURITY_ROUTE_PREFIX = '/api/session/';
      expect(authPagePath('sign-in/callback')).toBe(
        '/api/session/sign-in/callback'
      );
      configOverrides.SECURITY_ROUTE_PREFIX = '/';
      expect(authPagePath('sign-in')).toBe('/sign-in');
    });
  });

  describe('appOrigin', () => {
    test('is the hostname of the application without its last slash', () => {
      configOverrides.APP_HOSTNAME = 'https://api.test/';
      expect(appOrigin()).toBe('https://api.test');
    });
  });
});
