import { ConfigurationError, ErrorCode } from '@appweaver/common';
import { healthMetricsConfig } from '@appweaver/core';
import {
  healthCheckConfig,
  healthMetricsAccessConfig
} from './health-check-config';

/** Who may read a health route: anyone, or the authenticated users having one of its roles and of its permissions. */
export type HealthAccess = {
  /** Whether the route requires authentication */
  auth: boolean;
  /** The roles allowed, any role when undefined */
  roles?: string[];
  /** The permissions allowed, any permission when undefined */
  permissions?: string[];
};

/**
 * Returns who may read the health check: with `healthCheck.auth` any authenticated user, narrowed by
 * `healthCheck.roles` and `healthCheck.permissions`, which require authentication on their own.
 *
 * @return {HealthAccess} The access of the health check route.
 */
export function healthCheckAccess(): HealthAccess {
  return access(healthCheckConfig.ROLES, healthCheckConfig.PERMISSIONS);
}

/**
 * Returns who may read the system metrics, over the `/health/metrics` route and the `health.metrics` stream: the
 * users of the health check, unless `healthCheck.metrics.roles` or `healthCheck.metrics.permissions` name others.
 *
 * @return {HealthAccess} The access of the system metrics.
 */
export function healthMetricsAccess(): HealthAccess {
  return access(
    listed(healthMetricsAccessConfig.ROLES) ?? healthCheckConfig.ROLES,
    listed(healthMetricsAccessConfig.PERMISSIONS) ??
      healthCheckConfig.PERMISSIONS
  );
}

/**
 * Checks that the health routes of an application without a database require no authentication: it has no users, so
 * nobody could ever read them. The start fails naming the keys to change, rather than serving them to anyone.
 *
 * @throws {ConfigurationError} When the health check or the system metrics require authentication.
 */
export function requireOpenHealthRoutes(): void {
  if (healthCheckAccess().auth) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      'The health check requires authentication (healthCheck.auth, healthCheck.roles or healthCheck.permissions), ' +
        'which needs the users of a database: without one set healthCheck.auth to false and no roles or ' +
        'permissions, or healthCheck.enabled to false',
      { errors: ['HEALTH_CHECK_AUTH: requires a database'] }
    );
  }
  if (healthMetricsConfig.ENABLED && healthMetricsAccess().auth) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      'The system metrics require authentication (healthCheck.metrics.roles or healthCheck.metrics.permissions), ' +
        'which needs the users of a database: without one remove them, or set healthCheck.metrics.enabled to false',
      { errors: ['HEALTH_CHECK_METRICS_ROLES: requires a database'] }
    );
  }
}

function access(roles?: string[], permissions?: string[]): HealthAccess {
  roles = listed(roles);
  permissions = listed(permissions);
  return {
    auth: healthCheckConfig.AUTH || !!roles || !!permissions,
    roles,
    permissions
  };
}

/** An empty list restricts nothing, like a missing one. */
function listed(values?: string[]): string[] | undefined {
  return values?.length ? values : undefined;
}
