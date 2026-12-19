import { FastifyRequest } from 'fastify';
import { configOverrides } from '@appweaver/common';
import {
  appOrigin,
  authPagePath,
  authPageUrl,
  queryLocale,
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

  describe('queryLocale', () => {
    test('is the locale of the query, unless it is no locale tag', () => {
      const request = (query?: unknown) => ({ query }) as FastifyRequest;

      expect(queryLocale(request({ locale: 'de' }))).toBe('de');
      expect(queryLocale(request({ locale: 'de_AT' }))).toBe('de_AT');
      expect(queryLocale(request({ locale: '"><script>' }))).toBeUndefined();
      expect(queryLocale(request({ locale: '' }))).toBeUndefined();
      // A query given twice
      expect(queryLocale(request({ locale: ['de', 'hr'] }))).toBeUndefined();
      expect(queryLocale(request({}))).toBeUndefined();
      expect(queryLocale(request())).toBeUndefined();
    });
  });

  describe('authPageUrl', () => {
    test('keeps the locale a page was asked in', () => {
      const request = (query: unknown) => ({ query }) as FastifyRequest;

      expect(authPageUrl('sign-in', request({ locale: 'pt-BR' }))).toBe(
        '/auth/sign-in?locale=pt-BR'
      );
      expect(authPageUrl('sign-in', request({ locale: 'x' }))).toBe(
        '/auth/sign-in'
      );
      expect(authPageUrl('forgot-password', request({}))).toBe(
        '/auth/forgot-password'
      );
    });
  });

  describe('appOrigin', () => {
    test('is the hostname of the application without its last slash', () => {
      configOverrides.APP_HOSTNAME = 'https://api.test/';
      expect(appOrigin()).toBe('https://api.test');
    });
  });
});
