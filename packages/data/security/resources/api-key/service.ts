import { makeHash, randomString, uncapitalize } from '@appweaver/common';
import { apiKeyConfig } from '../../auth-config';
import { createService } from '../../../factory/create-service';
import { checkApiKeyScope, resourceAuthModel } from '../../helper';
import { currentAuthUser } from '@appweaver/core';
import { ApiKey } from '../../../types/generated';

/** The secrets of the keys being created, by the data they are created from. */
const secrets = new WeakMap<object, string>();

export default apiKeyConfig.ENABLED
  ? createService({
      modelName: 'ApiKey',
      beforeCreate: (data: ApiKey) => {
        checkScope(data);

        const secret = randomString(64, {
          numbers: true,
          lowercase: true,
          uppercase: true
        });
        secrets.set(data, secret);
        // The secret is returned once and never stored, only its hash and a mask to recognize it by
        data.key = `${secret.slice(0, 4)}...${secret.slice(-4)}`;
        data.keyHash = makeHash(secret);

        // The owner is the current user, or the one the application's own call gives
        const user = currentAuthUser();
        if (user) {
          (data as Record<string, unknown>)[
            uncapitalize(resourceAuthModel()!.name)
          ] = { id: user.id };
        }

        // Enforces max API key duration based on config value
        const maxDuration = apiKeyConfig.MAX_DURATION;
        if (maxDuration) {
          const maxExpiryDate = new Date(Date.now() + maxDuration * 1000);
          if (
            !data.expiresAt ||
            new Date(data.expiresAt).getTime() > maxExpiryDate.getTime()
          ) {
            data.expiresAt = maxExpiryDate;
          }
        }
      },
      beforeUpdate: (_id, data: Partial<ApiKey>) => {
        checkScope(data);
      },
      afterCreate: (apiKey: ApiKey, data: ApiKey) => {
        apiKey.key = `${apiKey.id}${apiKeyConfig.DELIMITER}${secrets.get(data)}`;
      }
    })
  : undefined;

/**
 * Checks that the current user, the owner of the key, gives it only roles and permissions it holds. The scope is also
 * narrowed to the ones the owner still holds on every request, so a service call without a user is not checked.
 */
function checkScope(data: Partial<ApiKey>): void {
  const owner = currentAuthUser();
  if (owner) {
    checkApiKeyScope(owner, data as { roles?: unknown; permissions?: unknown });
  }
}
