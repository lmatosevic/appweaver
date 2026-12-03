import {
  capitalize,
  createLogger,
  ModelName,
  RESOURCE_NAME,
  RESOURCE_POLICY_TYPE,
  RESOURCE_TYPE,
  ResourcePolicyConfig,
  ResourceRecord,
  callerSource,
  RESOURCE_SOURCE
} from '@appweaver/common';
import { define } from '@appweaver/core';

const logger = createLogger('resource');

/**
 * Creates the policy of a model, checking the access to its records and restricting the reads and writes. Once the
 * types are generated, the records the callbacks receive are typed by the model name.
 *
 * @param {ResourcePolicyConfig} config - The policy configuration with the model name and the policy callbacks.
 * @param {boolean} [override=false] - Whether to replace a policy already defined for the model.
 * @return {ResourcePolicyConfig} The created policy, defined in the application context.
 */
export function createPolicy<N extends ModelName, T = ResourceRecord<N>>(
  config: ResourcePolicyConfig<T> & { modelName: N; view?: string },
  override: boolean = false
): ResourcePolicyConfig<T> {
  // The policy of a view is composed with the one of the model on the calls through the view (`runInView`)
  config[RESOURCE_NAME] =
    `${capitalize(config.modelName)}${config.view ? capitalize(config.view) : ''}`;
  config[RESOURCE_TYPE] = RESOURCE_POLICY_TYPE;
  config[RESOURCE_SOURCE] = callerSource(createPolicy);

  logger.debug({ modelName: config.modelName }, 'Created resource policy');

  define(config, undefined, override ? 'override' : undefined);

  return config;
}
