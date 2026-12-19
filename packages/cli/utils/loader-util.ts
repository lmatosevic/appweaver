import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { glob } from 'glob';
import {
  hasSpatialFields,
  isResourceModel,
  relinkResourceModels,
  ResourceModel,
  appConfig,
  PROVIDER_AUTO
} from '@appweaver/common';
import {
  discoverModules,
  EnabledModule,
  isModuleEnabled
} from '@appweaver/core';
import { timeseriesConfig } from '@appweaver/core/config';

/**
 * Loads and parses the `package.json` file located in the CLI project package directory.
 * The function attempts to locate the `package.json` file in one of two
 * predefined directories relative to the current module's directory.
 * If the file is found, its contents are read and parsed into a JavaScript object.
 *
 * @return {Record<string, Object>} The parsed contents of the `package.json` file as a key-value object.
 */
export function loadCliPackageJson(): Record<string, any> {
  const pkgPath = path.join(__dirname, '../package.json');
  const pkgContent = fs.readFileSync(pkgPath, 'utf8');
  return JSON.parse(pkgContent);
}

/**
 * Loads the `package.json` file from the local working directory and parses its content into a JavaScript object.
 *
 * @return {Promise<Record<string, Object>>} A promise that resolves to an object representing the contents of the
 * `package.json` file, where keys and values are strings.
 */
export async function loadLocalPackageJson(): Promise<Record<string, any>> {
  const pkgPath = path.join(process.cwd(), 'package.json');
  const pkgContent = await fsp.readFile(pkgPath, 'utf-8');
  return JSON.parse(pkgContent);
}

/**
 * Checks if the working directory is a module package, whose `package.json` has the `appweaver.module` field.
 *
 * @return {Promise<boolean>} `true` for a module package.
 */
export async function isModulePackage(): Promise<boolean> {
  try {
    return typeof (await loadLocalPackageJson()).appweaver?.module === 'string';
  } catch {
    return false;
  }
}

/** Whether the TypeScript loader of `tsx` is registered for the `require` of this process. */
let loaderRegistered = false;

/**
 * Registers the TypeScript loader of `tsx` once, so the `require` of the project's sources compiles them (to CommonJS,
 * with the `paths` of the project's `tsconfig.json`), without type checking.
 */
export async function registerTypeScriptLoader(): Promise<void> {
  if (!loaderRegistered) {
    const { register } = await import('tsx/cjs/api');
    register();
    loaderRegistered = true;
  }
}

/**
 * Discovers the enabled modules of the project from its sources, compiled by the registered TypeScript loader. The
 * discovery registers the config sections the modules list in their manifests.
 *
 * @return {Promise<EnabledModule[]>} The enabled modules, in their load order.
 */
export async function discoverProjectModules(): Promise<EnabledModule[]> {
  await registerTypeScriptLoader();

  return discoverModules({
    scanPath: path.resolve(appConfig.SOURCE_PATH),
    sources: true
  });
}

/** The error of a model file failing to load, which leaves its models out. */
export class ModelLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelLoadError';
  }
}

/** The models of the project and its modules, with the modules found in its sources. */
export type LoadedModels = {
  /** The resource models, keyed by their names. */
  models: Record<string, ResourceModel>;
  /** The enabled modules, in their load order. */
  modules: EnabledModule[];
};

/**
 * Loads and registers resource models from the enabled modules and the specified file pattern.
 *
 * This method discovers the modules of the project from its sources, takes the models of their resources, then scans
 * for model files that match the given pattern, imports them, and checks if they conform to the resource model schema.
 * Valid models are added to the returned collection, a model of the project replacing a model of a module.
 *
 * @param {string} [modelPattern] - The glob pattern used to locate model files. The default value is used from config.
 * @param {boolean} [prune=true] - Whether to leave out the framework models the project does not use (the auth data
 * model without an auth model, File without file fields, Seeder without a seeders directory of the project or a module).
 * @param {Set<string>} [registeredByModules] - Collects the names of the models whose module package registers them in
 * the resource registry itself, which the project must not register again.
 * @param {EnabledModule[]} [discovered] - The modules already discovered with `discoverProjectModules`.
 * @return {Promise<LoadedModels>} A promise resolving to the loaded resource models, keyed by their names, and the
 * enabled modules.
 * @throws {ModelLoadError} When a model file fails to load.
 */
export async function loadModels(
  modelPattern: string,
  prune: boolean = true,
  registeredByModules?: Set<string>,
  discovered?: EnabledModule[]
): Promise<LoadedModels> {
  const cwd = process.cwd();
  const modules = discovered ?? (await discoverProjectModules());
  const models: Record<string, ResourceModel> = {};
  const modelExports: any[] = [];
  const moduleExports: any[] = [];

  // Add project files using a pattern
  const modelPaths = await glob(modelPattern, { cwd, absolute: true });

  // Sort is needed since glob returns files in non-deterministic order
  modelPaths.sort();

  // A model left out would drop its table in the next migration, so a file failing to load fails the command
  const failed: string[] = [];
  for (const modelPath of modelPaths) {
    try {
      // Clear cache to ensure fresh model data
      delete require.cache[require.resolve(modelPath)];
      modelExports.push(await import(modelPath));
    } catch (error) {
      failed.push(path.relative(cwd, modelPath));
      console.error(
        `Cannot load the model file ${path.relative(cwd, modelPath)}:`,
        error
      );
    }
  }
  if (failed.length > 0) {
    throw new ModelLoadError(
      `Cannot load the model files ${failed.join(', ')}, fix them first: the models of a file left out would ` +
        'be dropped from the schema and the database.'
    );
  }

  // Add the resources of the modules, which may relate to the project models
  if (isModuleEnabled(modules, '@appweaver/data')) {
    for (const enabled of modules) {
      const exports = await enabled.module.resources?.();
      if (!exports) {
        continue;
      }
      moduleExports.push(exports);
      if (registeredByModules && shipsResourceRegistry(enabled)) {
        for (const model of exportedModels(exports)) {
          registeredByModules.add(model.name);
        }
      }
    }
  }

  for (const modelExport of modelExports) {
    for (const model of exportedModels(modelExport)) {
      models[model.name] = model;
    }
  }

  // The models of the project belong to a tenant with the tenancy on, as when the application loads them
  if (isModuleEnabled(modules, '@appweaver/data')) {
    const { markTenantModels } = await import('@appweaver/data/internal');
    markTenantModels(Object.values(models));
  }

  // A model of the project replaces the model of a module with its name, as when the application loads them
  for (const moduleExport of moduleExports) {
    for (const model of exportedModels(moduleExport)) {
      models[model.name] ??= model;
    }
  }

  if (Object.keys(models).length === 0) {
    console.log(
      'No resource models exports found matching pattern:',
      modelPattern
    );
  }

  // The extensions of extendModel, as when the application loads the models
  if (isModuleEnabled(modules, '@appweaver/data')) {
    const { applyModelExtensions } = await import('@appweaver/data/internal');
    applyModelExtensions(models);
  }

  // Leave out the models of the framework the application does not use
  if (prune) {
    const { pruneUnusedModels } = await import('@appweaver/data/internal');
    pruneUnusedModels(
      models,
      modules.flatMap(({ module }) => module.seeders ?? []),
      modules.flatMap(({ module }) => module.sql ?? [])
    );
  }

  // Resolve the schemas referencing the primary key of another model, now that
  // every model is registered
  relinkResourceModels(models);

  return { models, modules };
}

/** Returns the resource models of the exports of a model file or of the resources of a module. */
function exportedModels(exports: any): ResourceModel[] {
  const value = exports?.default ?? exports;
  if (isResourceModel(value)) {
    return [value];
  }
  return Object.values(value ?? {}).filter((maybeModel) =>
    isResourceModel(maybeModel)
  );
}

/**
 * Checks if a module package ships declaration files registering models in the `ResourceRegistry` of
 * `@appweaver/common`, which a declaration of the project would conflict with.
 *
 * @param {EnabledModule} enabled - The enabled module.
 * @return {boolean} `true` for a package module whose declaration files augment the registry.
 */
export function shipsResourceRegistry({
  source,
  path: manifestPath
}: EnabledModule): boolean {
  if (source !== 'package' || !manifestPath) {
    return false;
  }
  let root = path.dirname(manifestPath);
  while (!fs.existsSync(path.join(root, 'package.json'))) {
    const parent = path.dirname(root);
    if (parent === root) {
      return false;
    }
    root = parent;
  }
  return declarationFiles(root).some((file) =>
    /interface\s+ResourceRegistry\b/.test(fs.readFileSync(file, 'utf8'))
  );
}

/** Lists the declaration files of a directory, leaving out the dependencies. */
function declarationFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : declarationFiles(entryPath);
    }
    return entry.name.endsWith('.d.ts') ? [entryPath] : [];
  });
}

/** The time series providers writing the points to the series tables of the database. */
const DATABASE_SERIES_PROVIDERS = ['database', 'timescale'];

/**
 * Checks if the points of the time series go to the series tables of the database (the `database` and `timescale`
 * providers), so the Prisma schema has them. With `auto`, they do unless an enabled module provides another
 * `TimeSeries` driver selected by `auto`, i.e. the package of another store.
 *
 * @param {EnabledModule[]} modules - The enabled modules.
 * @return {boolean} `true` when the database holds the points.
 */
export function seriesInDatabase(modules: EnabledModule[]): boolean {
  const provider = timeseriesConfig.PROVIDER;
  if (provider !== PROVIDER_AUTO) {
    return DATABASE_SERIES_PROVIDERS.includes(provider);
  }

  return !modules.some(({ module }) =>
    (module.providers ?? []).some(
      (entry) =>
        entry.contract.name === 'TimeSeries' && (entry.auto ?? true) === true
    )
  );
}

/**
 * Resolves how the spatial fields of the models are stored in the Prisma schema, reading the spatial provider only for
 * models declaring some, so a project without spatial fields never fails on its `spatial.provider`.
 *
 * @param {Record<string, ResourceModel>} models - The resource models by their names.
 * @param {Function} provider - Resolves the spatial provider, `spatialProvider` of `@appweaver/data/config`.
 * @return {'postgis' | 'database'} `postgis` for a PostGIS geometry column beside the bounding box columns.
 */
export function spatialStorage<T extends 'postgis' | 'database'>(
  models: Record<string, ResourceModel>,
  provider: () => T
): T | 'database' {
  return Object.values(models).some((model) => hasSpatialFields(model.config))
    ? provider()
    : 'database';
}
