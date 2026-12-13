import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configOverrides, defineModule, TimeSeries } from '@appweaver/common';
import { resetContext } from '@appweaver/testing';
import {
  isModulePackage,
  loadCliPackageJson,
  loadModels,
  ModelLoadError,
  loadLocalPackageJson,
  spatialStorage,
  seriesInDatabase,
  shipsResourceRegistry
} from '../../utils/loader-util';

describe('loader-util', () => {
  describe('loadCliPackageJson', () => {
    test('loads the package.json of the CLI package', () => {
      const pkg = loadCliPackageJson();

      expect(pkg.name).toBe('@appweaver/cli');
      expect(typeof pkg.version).toBe('string');
    });

    test('exposes the weaver binary', () => {
      expect(loadCliPackageJson().bin).toHaveProperty('weaver');
    });
  });

  describe('loadLocalPackageJson', () => {
    let tempDir: string;
    let originalCwd: string;

    beforeEach(() => {
      originalCwd = process.cwd();
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-cli-pkg-'));
      process.chdir(tempDir);
    });

    afterEach(() => {
      process.chdir(originalCwd);
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('loads the package.json from the working directory', async () => {
      fs.writeFileSync(
        path.join(tempDir, 'package.json'),
        JSON.stringify({
          name: 'my-app',
          dependencies: { '@appweaver/core': '1.0.0' }
        }),
        'utf8'
      );

      const pkg = await loadLocalPackageJson();

      expect(pkg.name).toBe('my-app');
      expect(pkg.dependencies).toEqual({ '@appweaver/core': '1.0.0' });
    });

    test('rejects when the working directory has no package.json', async () => {
      await expect(loadLocalPackageJson()).rejects.toThrow();
    });

    test('rejects when the package.json is not valid JSON', async () => {
      fs.writeFileSync(path.join(tempDir, 'package.json'), '{ invalid', 'utf8');

      await expect(loadLocalPackageJson()).rejects.toThrow(SyntaxError);
    });
  });

  describe('loadModels', () => {
    let tempDir: string;
    let originalCwd: string;

    beforeEach(() => {
      originalCwd = process.cwd();
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-cli-models-'));
      process.chdir(tempDir);
      fs.mkdirSync(path.join(tempDir, 'models'));
      jest.spyOn(console, 'error').mockImplementation();
    });

    afterEach(() => {
      process.chdir(originalCwd);
      fs.rmSync(tempDir, { recursive: true, force: true });
      jest.restoreAllMocks();
    });

    test('fails on a model file that cannot be loaded, instead of leaving its models out', async () => {
      fs.writeFileSync(
        path.join(tempDir, 'models', 'post.js'),
        "throw new Error('broken');"
      );
      fs.writeFileSync(
        path.join(tempDir, 'models', 'tag.js'),
        'module.exports = {};'
      );

      const loading = loadModels('models/*.js', false, undefined, []);

      await expect(loading).rejects.toThrow(ModelLoadError);
      await expect(loading).rejects.toThrow(
        `Cannot load the model files ${path.join('models', 'post.js')}, fix them first`
      );
    });
  });

  describe('loadModels tenancy', () => {
    let tempDir: string;
    let originalCwd: string;

    /** The data module with a model of its own, as the project enables it. */
    const dataModule = () => {
      const { createModel } = jest.requireActual('@appweaver/data');
      const setting = createModel({
        name: 'Setting',
        scalars: { key: { type: 'string' } }
      });
      return [
        {
          source: 'package',
          module: defineModule({
            name: '@appweaver/data',
            resources: async () => ({ setting })
          })
        }
      ] as any;
    };

    beforeEach(() => {
      resetContext();
      originalCwd = process.cwd();
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-cli-tenant-'));
      process.chdir(tempDir);
      fs.mkdirSync(path.join(tempDir, 'models'));
      fs.writeFileSync(
        path.join(tempDir, 'models', 'note.js'),
        "const { createModel } = require('@appweaver/data');\n" +
          "module.exports = createModel({ name: 'Note', scalars: { text: { type: 'string' } } });"
      );
    });

    afterEach(() => {
      process.chdir(originalCwd);
      fs.rmSync(tempDir, { recursive: true, force: true });
      delete configOverrides.TENANCY_ENABLED;
      resetContext();
    });

    test('marks the models of the project as belonging to a tenant with the tenancy on', async () => {
      configOverrides.TENANCY_ENABLED = true;

      const { models } = await loadModels(
        'models/*.js',
        false,
        undefined,
        dataModule()
      );

      expect(models.Note.config.tenant).toBe(true);
      expect(models.Note.config.relations).toHaveProperty('tenant');
      // The models of the modules belong to one only when marked
      expect(models.Setting.config.tenant).toBeUndefined();
    });

    test('marks none while the tenancy is off, or without the data module', async () => {
      const off = await loadModels(
        'models/*.js',
        false,
        undefined,
        dataModule()
      );

      expect(off.models.Note.config.tenant).toBeUndefined();

      configOverrides.TENANCY_ENABLED = true;
      resetContext();
      const without = await loadModels('models/*.js', false, undefined, []);

      expect(without.models.Note.config.tenant).toBeUndefined();
    });

    test('applies the extensions of extendModel to the models of the modules', async () => {
      fs.writeFileSync(
        path.join(tempDir, 'models', 'setting.js'),
        "const { extendModel } = require('@appweaver/data');\n" +
          "module.exports = extendModel('Setting', { scalars: { label: { type: 'string', required: false } } });"
      );

      const { models } = await loadModels(
        'models/*.js',
        false,
        undefined,
        dataModule()
      );

      expect(models.Setting.config.scalars).toHaveProperty('label');
      expect(Object.keys(models).sort()).toEqual(['Note', 'Setting']);
    });
  });

  describe('isModulePackage', () => {
    let tempDir: string;
    let originalCwd: string;

    beforeEach(() => {
      originalCwd = process.cwd();
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-cli-mod-'));
      process.chdir(tempDir);
    });

    afterEach(() => {
      process.chdir(originalCwd);
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    test('tells a module package by its appweaver.module field', async () => {
      fs.writeFileSync(
        'package.json',
        JSON.stringify({ appweaver: { module: './dist/module.js' } })
      );

      await expect(isModulePackage()).resolves.toBe(true);
    });

    test('tells an application, or a directory without a package', async () => {
      await expect(isModulePackage()).resolves.toBe(false);

      fs.writeFileSync('package.json', JSON.stringify({ name: 'my-app' }));

      await expect(isModulePackage()).resolves.toBe(false);
    });
  });

  describe('shipsResourceRegistry', () => {
    let packageDir: string;

    const enabled = (source: 'package' | 'local' = 'package') => ({
      module: defineModule({ name: 'acme-billing' }),
      source,
      path: path.join(packageDir, 'dist', 'module.js')
    });

    beforeEach(() => {
      packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-cli-reg-'));
      fs.mkdirSync(path.join(packageDir, 'dist', 'types'), { recursive: true });
      fs.mkdirSync(path.join(packageDir, 'node_modules', 'dep'), {
        recursive: true
      });
      fs.writeFileSync(path.join(packageDir, 'package.json'), '{}');
    });

    afterEach(() => {
      fs.rmSync(packageDir, { recursive: true, force: true });
    });

    const registry =
      "declare module '@appweaver/common' { interface ResourceRegistry { Invoice: {} } }";

    test('finds a registry declaration of the package', () => {
      fs.writeFileSync(
        path.join(packageDir, 'dist', 'types', 'generated.d.ts'),
        registry
      );

      expect(shipsResourceRegistry(enabled())).toBe(true);
    });

    test('ignores the declarations of its dependencies and other files', () => {
      fs.writeFileSync(
        path.join(packageDir, 'node_modules', 'dep', 'index.d.ts'),
        registry
      );
      fs.writeFileSync(path.join(packageDir, 'dist', 'module.js'), registry);

      expect(shipsResourceRegistry(enabled())).toBe(false);
    });

    test('checks only the package modules', () => {
      fs.writeFileSync(path.join(packageDir, 'dist', 'index.d.ts'), registry);

      expect(shipsResourceRegistry(enabled('local'))).toBe(false);
    });
  });

  describe('spatialStorage', () => {
    test('reads the provider only for models with spatial fields', () => {
      const provider = jest.fn(() => 'postgis' as const);
      const plain = { Post: { config: { name: 'Post' } } } as any;
      const geo = {
        ...plain,
        Store: { config: { name: 'Store', spatial: { at: { type: 'point' } } } }
      };

      expect(spatialStorage(plain, provider)).toBe('database');
      expect(provider).not.toHaveBeenCalled();
      expect(spatialStorage(geo, provider)).toBe('postgis');
    });
  });

  describe('seriesInDatabase', () => {
    const driver = (auto?: boolean | 'fallback') => ({
      module: defineModule({
        name: 'driver',
        providers: [
          { contract: TimeSeries, name: 'driver', load: () => ({}), auto }
        ]
      }),
      source: 'package'
    });

    afterEach(() => {
      delete configOverrides.TIMESERIES_PROVIDER;
    });

    test('keeps the points in the database unless a module provides another store', () => {
      expect(seriesInDatabase([])).toBe(true);
      expect(seriesInDatabase([driver('fallback') as any])).toBe(true);
      expect(seriesInDatabase([driver() as any])).toBe(false);
    });

    test.each([
      ['database', true],
      ['timescale', true],
      ['questdb', false],
      ['memory', false]
    ])('follows the %s provider', (provider, expected) => {
      configOverrides.TIMESERIES_PROVIDER = provider;

      expect(seriesInDatabase([driver() as any])).toBe(expected);
    });
  });
});
