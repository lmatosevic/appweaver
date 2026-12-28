import { configOverrides, ErrorCode } from '@appweaver/common';
import {
  healthCheckAccess,
  healthMetricsAccess,
  requireOpenHealthRoutes
} from '../../health/health-access';

describe('health-access', () => {
  afterEach(() => {
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  describe('healthCheckAccess', () => {
    test('requires an authenticated user of any role by default', () => {
      expect(healthCheckAccess()).toEqual({
        auth: true,
        roles: undefined,
        permissions: undefined
      });
    });

    test('is open to anyone without authentication', () => {
      configOverrides.HEALTH_CHECK_AUTH = false;

      expect(healthCheckAccess().auth).toBe(false);
    });

    test('narrows the users to the configured roles and permissions', () => {
      configOverrides.HEALTH_CHECK_ROLES = ['Admin', 'Ops'];
      configOverrides.HEALTH_CHECK_PERMISSIONS = ['health:read'];

      expect(healthCheckAccess()).toEqual({
        auth: true,
        roles: ['Admin', 'Ops'],
        permissions: ['health:read']
      });
    });

    test('requires authentication for its roles even with the authentication off', () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_PERMISSIONS = ['health:read'];

      expect(healthCheckAccess()).toEqual({
        auth: true,
        roles: undefined,
        permissions: ['health:read']
      });
    });

    test('reads an empty list as no restriction', () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_ROLES = [];
      configOverrides.HEALTH_CHECK_PERMISSIONS = [];

      expect(healthCheckAccess()).toEqual({
        auth: false,
        roles: undefined,
        permissions: undefined
      });
    });
  });

  describe('healthMetricsAccess', () => {
    test('follows the access of the health check', () => {
      expect(healthMetricsAccess()).toEqual(healthCheckAccess());

      configOverrides.HEALTH_CHECK_ROLES = ['Ops'];
      configOverrides.HEALTH_CHECK_PERMISSIONS = ['health:read'];
      expect(healthMetricsAccess()).toEqual({
        auth: true,
        roles: ['Ops'],
        permissions: ['health:read']
      });

      configOverrides.HEALTH_CHECK_ROLES = undefined;
      configOverrides.HEALTH_CHECK_PERMISSIONS = undefined;
      configOverrides.HEALTH_CHECK_AUTH = false;
      expect(healthMetricsAccess().auth).toBe(false);
    });

    test('takes its own roles and permissions over the ones of the health check', () => {
      configOverrides.HEALTH_CHECK_ROLES = ['Ops'];
      configOverrides.HEALTH_CHECK_PERMISSIONS = ['health:read'];
      configOverrides.HEALTH_CHECK_METRICS_ROLES = ['Admin'];

      expect(healthMetricsAccess()).toEqual({
        auth: true,
        roles: ['Admin'],
        permissions: ['health:read']
      });

      configOverrides.HEALTH_CHECK_METRICS_PERMISSIONS = ['metrics:read'];
      expect(healthMetricsAccess().permissions).toEqual(['metrics:read']);
    });

    test('keeps the metrics for its roles beside a public health check', () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_METRICS_ROLES = ['Admin'];

      expect(healthCheckAccess().auth).toBe(false);
      expect(healthMetricsAccess()).toEqual({
        auth: true,
        roles: ['Admin'],
        permissions: undefined
      });
    });

    test('falls back to the health check for an empty list', () => {
      configOverrides.HEALTH_CHECK_ROLES = ['Ops'];
      configOverrides.HEALTH_CHECK_METRICS_ROLES = [];

      expect(healthMetricsAccess().roles).toEqual(['Ops']);
    });
  });

  describe('requireOpenHealthRoutes', () => {
    test('fails for a health check requiring authentication, naming the keys', () => {
      expect(() => requireOpenHealthRoutes()).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining('set healthCheck.auth to false')
        })
      );
    });

    test('fails for a health check kept for roles or permissions', () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_ROLES = ['Admin'];
      expect(() => requireOpenHealthRoutes()).toThrow(/healthCheck\.roles/);

      delete configOverrides.HEALTH_CHECK_ROLES;
      configOverrides.HEALTH_CHECK_PERMISSIONS = ['health:read'];
      expect(() => requireOpenHealthRoutes()).toThrow(
        /healthCheck\.permissions/
      );
    });

    test('passes for a health check open to anyone', () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;

      expect(() => requireOpenHealthRoutes()).not.toThrow();
    });

    test('fails for enabled system metrics kept for roles or permissions', () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_METRICS_ENABLED = true;
      configOverrides.HEALTH_CHECK_METRICS_ROLES = ['Admin'];

      expect(() => requireOpenHealthRoutes()).toThrow(
        expect.objectContaining({
          code: ErrorCode.ConfigurationInvalid,
          message: expect.stringContaining('healthCheck.metrics.enabled')
        })
      );
    });

    test('ignores the roles of the system metrics while they are disabled', () => {
      configOverrides.HEALTH_CHECK_AUTH = false;
      configOverrides.HEALTH_CHECK_METRICS_ROLES = ['Admin'];

      expect(() => requireOpenHealthRoutes()).not.toThrow();
    });
  });
});
