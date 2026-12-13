import type { FastifyRequest } from 'fastify';
import {
  AuthError,
  ErrorCode,
  idFieldType,
  isArray,
  ResourceId,
  toResourceId
} from '@appweaver/common';
import {
  currentTenantId,
  injectModel,
  injectService,
  setAuthContext
} from '@appweaver/core';
import { hasAllTenantsAccess, tenancyConfig } from '@appweaver/data';

/**
 * Makes an authenticated request act in the tenant its tenant header names (`tenancy.headerName`), with the tenancy
 * on: from there on it is the request of a user of that tenant. Only a user reading every tenant (`allTenantsAccess` of
 * `createAuthService`) names another tenant than their own.
 *
 * @param {FastifyRequest} request - The authenticated request.
 * @return {Promise<void>} Resolves once the tenant of the request is set.
 * @throws {AuthError} `AUTH_FORBIDDEN` if the user may not act in the tenant, or the header names none.
 */
export async function actInHeaderTenant(
  request: FastifyRequest
): Promise<void> {
  if (!tenancyConfig.ENABLED) {
    return;
  }
  // Asked here once for the request, before its response is looked up in the cache of the user
  const everyTenant = hasAllTenantsAccess();

  const header = request.headers[tenancyConfig.HEADER_NAME.toLowerCase()];
  const value = isArray(header) ? header[0] : header;
  if (value === undefined || value === '') {
    return;
  }

  const tenantId = headerTenantId(value);
  if (!everyTenant && tenantId !== null && tenantId === currentTenantId()) {
    return;
  }
  if (
    !everyTenant ||
    tenantId === null ||
    !(await injectService('Tenant').client.findUnique({
      where: { id: tenantId },
      select: { id: true }
    }))
  ) {
    throw new AuthError(
      ErrorCode.AuthForbidden,
      'Acting in the tenant of the request is forbidden'
    );
  }
  setAuthContext({ tenantId });
}

/** The id the header holds, in the type of the ids of the tenants, null for a value that is none. */
function headerTenantId(value: string): ResourceId | null {
  const id = injectModel('Tenant').config.id;
  const tenantId = toResourceId(value, id);
  return idFieldType(id) === 'string' || Number.isSafeInteger(tenantId)
    ? tenantId
    : null;
}
