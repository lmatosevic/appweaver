import { TSchema, Type } from 'typebox';
import {
  AuthType,
  Composite,
  HealthCheckStatus,
  RouteSchema,
  StringDate,
  StringEnum
} from '@appweaver/common';
import { HealthAccess } from './health-access';
import { errorResponses } from '../errors';
import { authErrorCodes } from '../security/auth-schema';
import { createSchemaModel, SystemMetricsSchema } from '@appweaver/core';

export const HealthCheckResult = Type.Object({
  status: StringEnum(HealthCheckStatus),
  message: Type.Optional(Type.String())
});

export const HealthCheckCommonData = Type.Object({
  status: StringEnum(HealthCheckStatus),
  timestamp: StringDate()
});

export const ReadyResponse = Type.Object(
  {
    ready: Type.Boolean({ example: true })
  },
  { $id: 'HealthReadyResponse' }
);

const readyResponse = createSchemaModel(ReadyResponse);

export const healthReadySchema = {
  tags: ['Health'],
  summary: 'Application ready status',
  description: 'Application ready status, responding with 503 while not ready',
  response: {
    200: readyResponse,
    503: readyResponse,
    ...errorResponses()
  }
};

export const LiveResponse = Type.Object(
  {
    live: Type.Boolean({ example: true })
  },
  { $id: 'HealthLiveResponse' }
);

export const healthLiveSchema = {
  tags: ['Health'],
  summary: 'Application live status',
  description:
    'Application live status, responding while the process serves requests, whatever the state of its services',
  response: {
    200: createSchemaModel(LiveResponse),
    ...errorResponses()
  }
};

/**
 * Builds the route schema of the health check, responding with the result of each named service.
 *
 * @param {string[]} serviceNames - The names of the checked services.
 * @param {HealthAccess} access - Who may read the health check.
 * @return {RouteSchema} The route schema.
 */
export function createHealthCheckSchema(
  serviceNames: string[],
  access: HealthAccess
): RouteSchema {
  const healthChecks: Record<string, TSchema> = {};

  const healthCheckResult = createSchemaModel(HealthCheckResult, {
    name: 'HealthCheckResult'
  });

  for (const service of serviceNames) {
    healthChecks[service] = healthCheckResult;
  }

  const healthCheckResponse = createSchemaModel(
    Composite(
      [
        HealthCheckCommonData,
        Type.Object({ checks: Type.Object(healthChecks) })
      ],
      { $id: 'HealthCheckResponse' }
    )
  );

  return {
    tags: ['Health'],
    security: access.auth ? [{ bearer: [] }] : [],
    summary: 'Health check status',
    description: 'Health check status',
    response: {
      200: healthCheckResponse,
      503: healthCheckResponse,
      ...errorResponses(...(access.auth ? authErrorCodes([AuthType.Jwt]) : []))
    }
  };
}

/**
 * Builds the route schema of the system metrics, responding with the latest sample of the instance.
 *
 * @param {HealthAccess} access - Who may read the system metrics.
 * @return {RouteSchema} The route schema.
 */
export function createHealthMetricsSchema(access: HealthAccess): RouteSchema {
  return {
    tags: ['Health'],
    security: access.auth ? [{ bearer: [] }] : [],
    summary: 'System metrics',
    description:
      'The CPU, memory, event loop and disks of the instance answering, and the sections of its modules',
    response: {
      200: createSchemaModel(SystemMetricsSchema, {
        name: 'HealthMetricsResponse'
      }),
      ...errorResponses(...(access.auth ? authErrorCodes([AuthType.Jwt]) : []))
    }
  };
}
