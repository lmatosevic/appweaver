import {
  capitalize,
  ConditionalOptional,
  Ctor,
  Database,
  ErrorCode,
  FunctionType,
  IResourceService,
  isArray,
  isConstructor,
  isResourceModel,
  isResourcePolicy,
  isResourceRoutes,
  isResourceService,
  isString,
  isSymbol,
  loadModule,
  ModelName,
  createLogger,
  RegistryType,
  RESOURCE_NAME,
  RESOURCE_SOURCE,
  RESOURCE_TYPE,
  ResourceModel,
  ResourcePolicyConfig,
  ResourceRoutes,
  ContextError,
  ResourceMarks
} from '@appweaver/common';
import { context } from './context';
import {
  DefinitionClass,
  DefinitionEntry,
  DefinitionMode,
  DefinitionObject,
  DefinitionValue
} from '../types/application-context';

const logger = createLogger('app');

/**
 * Defines a resource or a definition value within the application context.
 *
 * This method supports various resource models, services, routes, and policies,
 * determining whether to add or override the definition in the application context
 * based on the provided mode.
 *
 * @param {DefinitionValue} value The resource or definition value to be registered.
 * @param {string | symbol | DefinitionClass | FunctionType | undefined} nameOrClass Optional name or class reference
 * for the definition. If not provided, the name is inferred from the resource or its constructor.
 * @param mode Determines how the definition should be treated when one with the same name exists:
 *             'ignore' - Keeps the existing definition and logs a warning.
 *             'append' - Adds another definition under the same name, resolved by `injectAll`. Resources have a
 *                        single definition per name, so it replaces the existing one.
 *             'override' - Replaces the existing definition.
 *             'fail' - Throws an error.
 *             'default' - Keeps an existing definition silently (a default replaces an earlier default), otherwise
 *                         adds a default that a later definition under the same name replaces, except in the 'append'
 *                         mode, which adds beside it. The providers and services of the modules are defined so,
 *                         letting the application replace them.
 *             Defaults to 'ignore'.
 * @return void
 */
export function define<T = DefinitionObject, S extends T = T>(
  value: DefinitionValue,
  nameOrClass?: string | symbol | DefinitionClass<S> | FunctionType,
  mode: DefinitionMode = 'ignore'
): void {
  const definitionName =
    isString(nameOrClass) || isSymbol(nameOrClass)
      ? nameOrClass
      : (nameOrClass?.name ??
        (value as ResourceMarks)[RESOURCE_NAME] ??
        (value as any).name ??
        value.constructor?.name);

  const resourceStore = isResourceModel(value)
    ? context.resource.models
    : isResourceService(value)
      ? context.resource.services
      : isResourceRoutes(value)
        ? context.resource.routes
        : isResourcePolicy(value)
          ? context.resource.policies
          : undefined;
  if (resourceStore) {
    const existing = resourceStore.get(definitionName);
    if (existing === value) {
      return;
    }
    // A second resource under a taken name extends it instead (extendModel, ...), or replaces it with 'override'
    if (existing !== undefined && (mode === 'ignore' || mode === 'fail')) {
      throw duplicateResourceError(definitionName, existing, value as object);
    }
    if (shouldAddDefinition(resourceStore, definitionName, mode)) {
      resourceStore.set(definitionName, value as never);
    }
  } else {
    const index = context.definitions.findIndex(
      (def) => def.name === definitionName
    );
    const entry: DefinitionEntry = { name: definitionName, value };
    if (mode === 'default') {
      entry.fallback = true;
    }
    // A default of a module gives way to any later definition
    const replace =
      index > -1 &&
      (mode === 'override' ||
        (mode !== 'append' && context.definitions[index].fallback));
    if (replace) {
      context.definitions.splice(index, 1, entry);
    } else if (shouldAddDefinition(context.definitions, definitionName, mode)) {
      context.definitions.push(entry);
    }
  }
}

/**
 * Loads a class from the specified path, resolves its constructor, and defines it with the provided definition.
 *
 * @param {string} baseDir - The base directory used to resolve relative and local class paths.
 * @param {string} classPath - The path to the module to be loaded. Can be a relative path (`../services/example`),
 * project source path (`@/features/services/example`), or node_modules package (`@appweaver/core/service/example`).
 * @param {DefinitionClass} [definition] - An optional definition object used to define the loaded module.
 * @param {boolean} [required=true] - Indicates whether the module is required. If true, an error is thrown on failure;
 *                                    otherwise, a warning is logged.
 * @return {boolean} `true` if the module was loaded and defined, `false` otherwise.
 */
export function loadProvider(
  baseDir: string,
  classPath: string,
  definition?: DefinitionClass,
  required: boolean = true
): boolean {
  const { value, error } = loadModule<Record<string, Ctor>>(baseDir, classPath);

  // Handle errors or missing values for both required and optional modules
  if (!value || error) {
    const msg = `Loading '${classPath}' module failed`;
    if (required) {
      logger.error(error, msg);
      throw new ContextError(
        ErrorCode.ContextDefinitionMissing,
        msg,
        { name: classPath, kind: 'provider' },
        { cause: error }
      );
    }
    logger.warn(error, msg);
    return false;
  }

  // Extract class constructor from the exported value and add it to definitions
  const ctor = Object.values(value).find((exportedValue) =>
    isConstructor(exportedValue)
  );
  // Define the first found class constructor, if no constructor found then
  // define anything that was first exported from this file
  define(ctor ?? Object.values(value)[0], definition);
  return true;
}

/**
 * Retrieves a definition from the application context based on the provided name.
 * The method handles specific naming conventions for models, services, routes, and policies,
 * and attempts to resolve the appropriate definition. Throws an error if the definition is
 * not found, and it is marked as required.
 *
 * @param {string | symbol | DefinitionClass | FunctionType} nameOrClass - The name or class of the definition to retrieve.
 *                                        Naming conventions such as suffixes 'Model', 'Service', 'Routes', or 'Policy'
 *                                        are supported.
 * @param {boolean} [required=true] - Indicates whether the definition is required. If true
 *                                     and the definition is not found, an error is thrown.
 * @return T - The resolved definition, typed as `T`. Will be `undefined` if the definition
 *               is not found and `required` is set to `false`.
 */
export function inject<T = DefinitionObject, R extends boolean = true>(
  nameOrClass: string | symbol | DefinitionClass<T> | FunctionType,
  required: R = true as R
): ConditionalOptional<R, T> {
  let definition: DefinitionValue | DefinitionClass | undefined;
  let name: string | symbol;

  if (isString(nameOrClass)) {
    name = nameOrClass;
    // A definition registered under the exact name wins over a resource whose
    // name only ends with one of the resource suffixes
    definition = findFirstDefinition(name) ?? findResourceDefinition(name);
  } else {
    name = isSymbol(nameOrClass) ? nameOrClass : nameOrClass.name;
    definition = findFirstDefinition(name);
  }

  // A falsy primitive (`0`, `''`, `false`) is a definition too
  if (definition === undefined && required) {
    throw new ContextError(
      ErrorCode.ContextDefinitionMissing,
      `Definition '${String(name)}' is not defined in the application context`,
      { name: String(name), kind: 'definition' }
    );
  }

  return checkClassAndInit(nameOrClass, definition) as T;
}

/**
 * Returns the instance of a definition if it is already created, without creating it, i.e. to reach a service only
 * once it is running.
 *
 * @param {string | symbol | DefinitionClass | FunctionType} nameOrClass - The name or class of the definition.
 * @return {T | undefined} The instance, or undefined when the definition is missing or not created yet.
 */
export function injectCreated<T = DefinitionObject>(
  nameOrClass: string | symbol | DefinitionClass<T> | FunctionType
): T | undefined {
  const name =
    isString(nameOrClass) || isSymbol(nameOrClass)
      ? nameOrClass
      : nameOrClass.name;
  const value = findFirstDefinition(name);
  return value !== undefined && !isConstructor(value)
    ? (value as T)
    : undefined;
}

/**
 * Checks if a definition is registered under the given name or class, without creating its instance.
 *
 * @param {string | symbol | DefinitionClass | FunctionType} nameOrClass - The name or class of the definition.
 * @return {boolean} `true` if the definition is registered.
 */
export function isDefined(
  nameOrClass: string | symbol | DefinitionClass | FunctionType
): boolean {
  const name =
    isString(nameOrClass) || isSymbol(nameOrClass)
      ? nameOrClass
      : nameOrClass.name;
  return findFirstDefinition(name) !== undefined;
}

/**
 * Injects all definitions that match the specified name or class.
 *
 * @param {string | symbol | DefinitionClass | FunctionType} nameOrClass The name of the definition or the
 *                                                            class constructor to find matching definitions.
 * @return {[]} An array of definitions that match the provided name or class.
 */
export function injectAll<T = DefinitionObject>(
  nameOrClass: string | symbol | DefinitionClass<T> | FunctionType
): T[] {
  const name =
    isString(nameOrClass) || isSymbol(nameOrClass)
      ? nameOrClass
      : nameOrClass.name;
  const defs = context.definitions.filter((def) => def.name === name);
  return defs.map((def) => checkClassAndInit(def.name, def.value)) as T[];
}

/**
 * Injects all definitions that satisfy the specified search function criteria.
 *
 * @param {function(DefinitionValue): boolean} searchFunction - A callback function used to filter definitions.
 *                                                              It should return true for definitions that match the desired criteria.
 * @return {[]} An array of definitions that meet the criteria specified by the search function.
 */
export function injectAllWhere<T = DefinitionObject>(
  searchFunction: (definition: DefinitionEntry) => boolean
): T[] {
  const defs = context.definitions.filter(searchFunction);
  return defs.map((def) => checkClassAndInit(def.name, def.value)) as T[];
}

/**
 * Injects a model from the application context based on the provided model name.
 * Throws an error if the model is not found and the required flag is set to true.
 *
 * @param {string} name - The name of the model to inject.
 * @param {boolean} [required=true] - Indicates whether the model is required. If true, an error is thrown when the model is not found.
 * @return {ResourceModel} The injected model from the application context.
 */
export function injectModel<T = ResourceModel, R extends boolean = true>(
  name: string,
  required: R = true as R
): ConditionalOptional<R, T> {
  const model = context.resource.models.get(name);

  if (!model && required) {
    throw new ContextError(
      ErrorCode.ContextDefinitionMissing,
      `Model '${name}' is not defined in the application context`,
      { name, kind: 'model' }
    );
  }

  return model as T;
}

/**
 * Injects and retrieves a service instance from the application context based on the provided model name.
 *
 * Once the types are generated, the service is typed by the `<Model>ResourceService` type of the model.
 *
 * @param {string} modelName - The name of the model whose service needs to be injected.
 * @param {boolean} [required=true] - Indicates if the service is mandatory. If true and the service is not available, an error is thrown.
 * @return {IResourceService} The service instance corresponding to the specified model name.
 * @throws {Error} If the service cannot be found in the application context and `required` is true.
 */
export function injectService<N extends ModelName, R extends boolean = true>(
  modelName: N,
  required: R = true as R
): ConditionalOptional<R, RegistryType<N, 'service', IResourceService>> {
  const service = context.resource.services.get(modelName);

  if (!service && required) {
    throw new ContextError(
      ErrorCode.ContextDefinitionMissing,
      `Service for model '${modelName}' is not defined in the application context`,
      { name: modelName, kind: 'service' }
    );
  }

  return checkClassAndInit(modelName, service) as RegistryType<
    N,
    'service',
    IResourceService
  >;
}

/**
 * Injects a route into the application context based on the provided route name.
 *
 * @param {string} modelName - The name of the model whose route to retrieve from the application context.
 * @param {boolean} [required=true] - Specifies whether the route is mandatory. If true and the route is not found, an error will be thrown.
 * @return {ResourceRoutes} The retrieved route configuration.
 * @throws {Error} If the route with the specified name is not found, and the `required` parameter is set to true.
 */
export function injectRoutes<R extends boolean = true>(
  modelName: string,
  required: R = true as R
): ConditionalOptional<R, ResourceRoutes> {
  const routes = context.resource.routes.get(modelName);

  if (!routes && required) {
    throw new ContextError(
      ErrorCode.ContextDefinitionMissing,
      `Routes for model '${modelName}' are not defined in the application context`,
      { name: modelName, kind: 'routes' }
    );
  }

  return routes as ResourceRoutes;
}

/**
 * Injects a policy configuration from the application context by its name.
 *
 * @param {string} modelName - The name of the model whose policy to retrieve.
 * @param {boolean} [required=true] - Indicates whether the policy is required. If true and the policy does not exist, an error is thrown.
 * @return {ResourcePolicyConfig} The policy configuration object associated with the provided name.
 * @throws {Error} If the policy is required and not found in the application context.
 */
export function injectPolicy<R extends boolean = true>(
  modelName: string,
  required: R = true as R
): ConditionalOptional<R, ResourcePolicyConfig> {
  const policy = context.resource.policies.get(modelName);

  if (!policy && required) {
    throw new ContextError(
      ErrorCode.ContextDefinitionMissing,
      `Policy for model '${modelName}' is not defined in the application context`,
      { name: modelName, kind: 'policy' }
    );
  }

  return policy as ResourcePolicyConfig;
}

/**
 * Returns the client of the application database, typed by the given client type (i.e. the generated `PrismaClient`).
 * The client is resolved from the application context on every access, so it can be created before the application
 * is, i.e. at the top level of a module, and always reaches the database of the current application.
 *
 * @return T - The database client, whose members are read from the client of the `Database` definition.
 * @throws {Error} On a member access when the `Database` is not defined in the application context.
 */
export function injectDatabaseClient<T = unknown>(): T {
  return new Proxy(
    {},
    {
      get: (_target, property) => {
        const client = inject(Database).client<object>();
        const value = Reflect.get(client, property);
        return typeof value === 'function' ? value.bind(client) : value;
      }
    }
  ) as T;
}

/**
 * Checks the existence of a definition in the context store and returns if it should be added or ignored.
 *
 * @param {Map<string | symbol, any> | DefinitionEntry[]} store - The storage object or array where definitions are maintained.
 * @param {string | symbol} name - The name of the definition to check.
 * @param {boolean} mode - How to resolve already defined definitions in context.
 * @return {boolean} Returns true if definition exists, false otherwise.
 */
function shouldAddDefinition(
  store: Map<string | symbol, any> | DefinitionEntry[],
  name: string | symbol,
  mode: DefinitionMode
): boolean {
  if (
    // A falsy primitive (`0`, `''`, `false`) takes its name too
    ((isArray(store) && findFirstDefinition(name) !== undefined) ||
      (!isArray(store) && store.has(name))) &&
    !['append', 'override'].includes(mode)
  ) {
    if (mode === 'default') {
      return false;
    }
    const msg = `Definition '${String(name)}' is already present in the application context.`;
    if (mode === 'fail') {
      throw new ContextError(ErrorCode.ContextDefinitionDuplicate, msg, {
        name: String(name)
      });
    }
    logger.warn(`${msg} Use 'append' or 'override' to remove this warning.`);
    return false;
  }

  return true;
}

/**
 * Finds the first definition object that matches the given name.
 *
 * @param {string | symbol} name - The name of the definition to search for.
 * @return {DefinitionValue|undefined} The first matching definition if found, otherwise undefined.
 */
function findFirstDefinition(
  name: string | symbol
): DefinitionValue | undefined {
  return context.definitions.find((def) => def.name === name)?.value;
}

/**
 * Finds a resource model, service, routes, or policy by a name suffixed with the resource type, i.e. `PostService`
 * for the service of the `Post` model.
 *
 * @param {string} name - The suffixed name of the resource definition.
 * @return {DefinitionValue|undefined} The matching resource definition if found, otherwise undefined.
 */
function findResourceDefinition(name: string): DefinitionValue | undefined {
  if (name.endsWith('Model')) {
    return context.resource.models.get(name.replace(/Model$/, ''));
  }
  if (name.endsWith('Service')) {
    return context.resource.services.get(name.replace(/Service$/, ''));
  }
  if (name.endsWith('Routes')) {
    return context.resource.routes.get(name.replace(/Routes$/, ''));
  }
  if (name.endsWith('Policy')) {
    return context.resource.policies.get(name.replace(/Policy$/, ''));
  }
  return undefined;
}

/**
 * Checks the provided class or definition and initializes it if necessary. The instance replaces the class in the
 * very definition it was stored in, so every class appended under a shared name keeps its own single instance.
 *
 * @param {string | symbol | DefinitionClass | FunctionType} nameOrClass - The name or class to evaluate and potentially initialize.
 * @param {DefinitionValue} [value] - The value to check and initialize if it is a constructor.
 * @return {DefinitionValue | undefined} The initialized value or undefined if no initialization was performed.
 */
function checkClassAndInit(
  nameOrClass: string | symbol | DefinitionClass | FunctionType,
  value?: DefinitionValue
): DefinitionValue | undefined {
  if (value !== undefined && isConstructor(value)) {
    const instance = construct(value);
    if (instance) {
      const name =
        isString(nameOrClass) || isSymbol(nameOrClass)
          ? nameOrClass
          : nameOrClass.name;
      const entry = context.definitions.find(
        (def) => def.name === name && def.value === value
      );
      if (entry) {
        entry.value = instance;
      } else {
        define(instance, nameOrClass, 'override');
      }
      return instance;
    }
  }
  return value;
}

/** The classes being constructed, in order, so an injection back into one of them is reported instead of recursing. */
const constructing: Ctor[] = [];

/** Creates the instance of a class, failing for a class injecting itself, directly or through the ones it injects. */
function construct(value: Ctor): DefinitionValue {
  if (constructing.includes(value)) {
    const cycle = [...constructing.slice(constructing.indexOf(value)), value]
      .map((ctor) => ctor.name)
      .join(' -> ');
    throw new ContextError(
      ErrorCode.ContextDefinitionMissing,
      `Definition '${value.name}' is injected while it is created, a circular injection: ${cycle}. Inject one of ` +
        'them when it is used, in a method, instead of in a field or the constructor',
      { name: value.name, kind: 'definition' }
    );
  }
  constructing.push(value);
  try {
    return new value();
  } finally {
    constructing.pop();
  }
}

/** The error of a second resource defined under the name of another one, naming the files of both. */
function duplicateResourceError(
  name: string | symbol,
  existing: object,
  value: object
): ContextError {
  const kind = String(
    (value as ResourceMarks)[RESOURCE_TYPE] ?? 'Resource'
  ).toLowerCase();
  const source = (resource: object) =>
    (resource as ResourceMarks)[RESOURCE_SOURCE] ?? 'an unknown file';
  const extend = `extend${capitalize(kind)}`;
  return new ContextError(
    ErrorCode.ContextDefinitionDuplicate,
    `The ${kind} '${String(name)}' is defined twice, in ${source(existing)} and in ${source(value)}: extend the ` +
      `first one with ${extend}('${String(name)}', ...), or replace it with { override: true }`,
    { name: String(name) }
  );
}
