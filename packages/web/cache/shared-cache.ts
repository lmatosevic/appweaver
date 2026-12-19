import {
  capitalize,
  ConfigurationError,
  ErrorCode,
  ResourceModel,
  ResourcePolicyConfig
} from '@appweaver/common';
import { injectModel, injectPolicy } from '@appweaver/core';
import { isTenantScoped } from '@appweaver/data';

/**
 * Checks that the responses of a read route of a model cannot depend on the user, so its cache may share one entry
 * between every user (`scope: 'shared'`): neither the policy of the model, the one of the view of the route, nor the
 * ones of the models (and their views) its responses include restricts the reads (`readRestrictions`) or checks the
 * access (`checkAccess`) of a user, and none of these models holds the records of a tenant.
 *
 * @param {string} modelName - The model of the route.
 * @param {string} routeName - The route, named in the error.
 * @param {string} [view] - The view of the route.
 * @throws {ConfigurationError} `CONFIGURATION_INVALID` naming the policy reading the user.
 */
export function assertSharedCache(
  modelName: string,
  routeName: string,
  view?: string
): void {
  for (const policyName of readPolicies(capitalize(modelName), view)) {
    if (isTenantScoped(policyName)) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The ${routeName} route of ${modelName} cannot cache its responses in the shared scope: the records of ` +
          `${policyName} belong to a tenant, use the user scope`
      );
    }
    const policy: ResourcePolicyConfig | undefined = injectPolicy(
      policyName,
      false
    );
    if (policy?.readRestrictions || policy?.checkAccess) {
      throw new ConfigurationError(
        ErrorCode.ConfigurationInvalid,
        `The ${routeName} route of ${modelName} cannot cache its responses in the shared scope: the policy of ` +
          `${policyName} reads the user (readRestrictions or checkAccess), use the user scope`
      );
    }
  }
}

/**
 * The policies applying to the responses of a model read through a view: the one of the model, the one of the view,
 * those of the models (and views) it includes, through every level of its relations, and those of the models it
 * counts, whose counts follow their policies too.
 */
function readPolicies(
  modelName: string,
  view?: string,
  policies = new Set<string>(),
  visited = new Set<string>()
): string[] {
  const key = view ? `${modelName}${capitalize(view)}` : modelName;
  if (!visited.has(key)) {
    visited.add(key);
    policies.add(modelName).add(key);
    const model: ResourceModel | undefined = injectModel(modelName, false);
    const shape = (view && model?.views?.[view]) || model;
    for (const relation of Object.values(shape?.config?.relations ?? {})) {
      if (relation.output?.type !== 'none') {
        readPolicies(
          capitalize(relation.model),
          relation.output?.view,
          policies,
          visited
        );
      } else if (relation.output.count) {
        policies.add(capitalize(relation.model));
      }
    }
  }
  return [...policies];
}
