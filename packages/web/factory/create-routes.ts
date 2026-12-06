import {
  callerSource,
  camelToSnakeCase,
  capitalize,
  ConfigurationError,
  createLogger,
  ErrorCode,
  plural,
  RESOURCE_NAME,
  RESOURCE_ROUTES_TYPE,
  RESOURCE_SOURCE,
  RESOURCE_TYPE,
  ResourceRoutes,
  ResourceRoutesConfig,
  ResourceDefinitionOptions
} from '@appweaver/common';
import { define } from '@appweaver/core';
import { resourceRoutes } from '../resource/resource-routes';

const logger = createLogger('resource');

/**
 * Creates the resource routes of a model and defines them in the application context. The base path defaults to the
 * plural kebab case of the model name.
 *
 * @param {ResourceRoutesConfig} config - The routes configuration with the model name.
 * @param {ResourceDefinitionOptions} [options] - `override`: replace routes already defined for the model, instead of failing.
 * @return {ResourceRoutes} The created resource routes.
 */
export function createRoutes(
  config: ResourceRoutesConfig,
  options: ResourceDefinitionOptions = {}
): ResourceRoutes {
  const name = capitalize(config.modelName);
  if (config.view && config.events) {
    throw new ConfigurationError(
      ErrorCode.ConfigurationInvalid,
      `The routes of the view '${config.view}' of ${name} set events, which the routes of the model expose`
    );
  }

  const basePath =
    config.path ||
    `${config.view ? `${config.view}/` : ''}${camelToSnakeCase(plural(name), '-').toLowerCase()}`;

  const handler = resourceRoutes(name, config);

  const routeData: ResourceRoutes = { config, basePath, handler };

  routeData[RESOURCE_NAME] = name;
  routeData[RESOURCE_TYPE] = RESOURCE_ROUTES_TYPE;
  routeData[RESOURCE_SOURCE] = callerSource(createRoutes);

  logger.debug({ modelName: config.modelName }, 'Created resource routes');

  // The routes of a view are defined beside the ones of the model, under `<Model><View>`
  define(
    routeData,
    config.view ? `${name}${capitalize(config.view)}` : undefined,
    options.override ? 'override' : undefined
  );

  return routeData;
}
