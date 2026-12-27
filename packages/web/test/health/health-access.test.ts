import { configOverrides } from '@appweaver/common';
import {
  healthCheckAccess,
  healthMetricsAccess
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
});
