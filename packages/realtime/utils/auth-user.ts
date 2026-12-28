import {
  AuthUser,
  ErrorCode,
  isAppweaverError,
  ResourceId
} from '@appweaver/common';
import { currentApiKey } from '@appweaver/core';
import {
  resourceAuthService,
  scopeAuthUser,
  withoutPolicies
} from '@appweaver/data';

/** The API key a connection or a call was authenticated with, and the roles and permissions narrowing its owner. */
export type ApiKeyScope = {
  id: ResourceId;
  roles?: { id: ResourceId }[];
  permissions?: { id: ResourceId }[];
  /** When the key expires */
  expiresAt?: Date | string | null;
};

/** The API key of the current request, without its hash, null for another authentication. */
export function currentApiKeyScope(): ApiKeyScope | null {
  const apiKey = currentApiKey<ApiKeyScope>();
  if (!apiKey) {
    return null;
  }
  const { id, roles, permissions, expiresAt } = apiKey;
  return { id, roles, permissions, expiresAt };
}

/**
 * The user of the auth model as an API key narrows it.
 *
 * @param {AuthUser} user - The user, with every role.
 * @param {ApiKeyScope | null} [apiKey] - The API key, none for another authentication.
 * @return {AuthUser} The user a connection or a call acts as.
 */
export function narrowUser(
  user: AuthUser,
  apiKey?: ApiKeyScope | null
): AuthUser {
  return apiKey ? scopeAuthUser(user, apiKey) : user;
}

/**
 * Loads a user of the auth model as it is now, from the database rather than a cache, without their password hash.
 *
 * @param {ResourceId} id - The ID of the user.
 * @return {Promise<AuthUser | null | undefined>} The user, `null` when deleted, or `undefined` for an application
 * without an auth model.
 */
export async function loadAuthUser(
  id: ResourceId
): Promise<AuthUser | null | undefined> {
  const service = resourceAuthService();
  if (!service) {
    return undefined;
  }

  try {
    const { passwordHash: _passwordHash, ...user } = await withoutPolicies(() =>
      service.find(id)
    );
    return user;
  } catch (e) {
    if (
      isAppweaverError(e) &&
      (e.code as ErrorCode) === ErrorCode.ResourceNotFound
    ) {
      return null;
    }
    throw e;
  }
}
