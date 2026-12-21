// fkill and prettier are ESM only, and the tests never call them
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('prettier', () => ({
  __esModule: true,
  default: { format: jest.fn(), resolveConfig: jest.fn() }
}));

const mockLoadModels = jest.fn();
const mockGenerateTypes = jest.fn();
const mockGeneratePrismaSchema = jest.fn();
const mockIntrospectPrismaSchema = jest.fn();
const mockValidateRelations = jest.fn();
const mockWriteIndexMigrations = jest.fn();
const mockWriteConfigSchema = jest.fn();

jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  discoverProjectModules: async () => [
    { module: { name: '@appweaver/data' }, source: 'core' }
  ],
  isModulePackage: async () => false,
  loadModels: (...args: any[]) => mockLoadModels(...args)
}));
jest.mock('../../generate/generate-types', () => ({
  generateTypes: (...args: any[]) => mockGenerateTypes(...args)
}));
jest.mock('../../generate/generate-prisma-schema', () => ({
  generatePrismaSchema: (...args: any[]) => mockGeneratePrismaSchema(...args),
  introspectPrismaSchema: (...args: any[]) =>
    mockIntrospectPrismaSchema(...args),
  validateRelations: (...args: any[]) => mockValidateRelations(...args)
}));
jest.mock('../../generate/generate-index-migrations', () => ({
  writeIndexMigrations: (...args: any[]) => mockWriteIndexMigrations(...args)
}));
jest.mock('../../config/config-schema', () => ({
  writeConfigSchema: (...args: any[]) => mockWriteConfigSchema(...args)
}));

import { Command } from 'commander';
import { configOverrides } from '@appweaver/common';
import {
  generateCommand,
  generateTargets
} from '../../generate/generate-command';
import { ModelLoadError } from '../../utils';

describe('generateCommand', () => {
  const models = { Post: { name: 'Post' } };
  let error: jest.SpyInstance;
  let log: jest.SpyInstance;

  const run = async (...args: string[]) => {
    const program = new Command('weaver').exitOverride();
    generateCommand(program);
    await program.parseAsync(['node', 'weaver', 'generate', ...args]);
  };

  beforeEach(() => {
    configOverrides.DATABASE_SCHEMA_PATH = './database/schema.prisma';
    configOverrides.DATABASE_CLIENT_OUTPUT_DIR_PATH = './database/client';
    mockLoadModels.mockReset().mockResolvedValue({ models, modules: [] });
    mockGenerateTypes.mockReset().mockResolvedValue(0);
    mockGeneratePrismaSchema.mockReset().mockResolvedValue(0);
    mockIntrospectPrismaSchema.mockReset().mockResolvedValue(0);
    mockValidateRelations.mockReset().mockReturnValue([]);
    mockWriteIndexMigrations.mockReset().mockResolvedValue([]);
    mockWriteConfigSchema.mockReset();
    error = jest.spyOn(console, 'error').mockImplementation();
    log = jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of Object.keys(configOverrides)) {
      delete configOverrides[key];
    }
  });

  test('generates the types, the schema of the models and their SQL migrations', async () => {
    mockWriteIndexMigrations.mockResolvedValue(['database/sql/post.sql']);

    await run('--verbose');

    expect(mockWriteConfigSchema).toHaveBeenCalled();
    expect(mockGenerateTypes).toHaveBeenCalledWith(
      models,
      expect.any(String),
      false,
      true,
      expect.any(Set)
    );
    expect(mockGeneratePrismaSchema).toHaveBeenCalledWith(
      models,
      './database/schema.prisma',
      './database/client',
      false,
      expect.any(Boolean),
      'database'
    );
    expect(mockIntrospectPrismaSchema).not.toHaveBeenCalled();
    expect(mockWriteIndexMigrations).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('SQL migration generated to')
    );
    expect(process.exit).not.toHaveBeenCalled();
  });

  test('writes no SQL migration for a database another application manages', async () => {
    configOverrides.DATABASE_MANAGED = false;

    await run('--prisma-schema');

    expect(mockGeneratePrismaSchema).toHaveBeenCalled();
    expect(mockGenerateTypes).not.toHaveBeenCalled();
    expect(mockWriteIndexMigrations).not.toHaveBeenCalled();
  });

  test('reads the schema from the database of another system', async () => {
    configOverrides.DATABASE_SCHEMA_SOURCE = 'database';
    mockValidateRelations.mockReturnValue([
      'Post.author: model User not found'
    ]);

    await run(
      '--prisma-schema-path',
      './prisma/schema.prisma',
      '--client-dir',
      './prisma/client'
    );

    expect(mockIntrospectPrismaSchema).toHaveBeenCalledWith(
      './prisma/schema.prisma',
      './prisma/client',
      true
    );
    expect(mockGeneratePrismaSchema).not.toHaveBeenCalled();
    expect(mockValidateRelations).not.toHaveBeenCalled();
    expect(mockWriteIndexMigrations).not.toHaveBeenCalled();
    expect(mockGenerateTypes).toHaveBeenCalled();
    expect(process.exit).not.toHaveBeenCalled();
  });

  test('exits with the code of a schema that cannot be read or generated', async () => {
    configOverrides.DATABASE_SCHEMA_SOURCE = 'database';
    mockIntrospectPrismaSchema.mockResolvedValue(1);
    await run();
    expect(process.exit).toHaveBeenCalledWith(1);

    delete configOverrides.DATABASE_SCHEMA_SOURCE;
    mockGeneratePrismaSchema.mockResolvedValue(2);
    await run();
    expect(process.exit).toHaveBeenCalledWith(2);
    expect(mockWriteIndexMigrations).not.toHaveBeenCalled();
  });

  test('exits with 1 when a SQL migration cannot be written', async () => {
    mockWriteIndexMigrations.mockRejectedValue(new Error('Unknown index'));

    await run();

    expect(error).toHaveBeenCalledWith('Unknown index');
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  test('writes nothing on inconsistent relations or a model file failing to load', async () => {
    mockValidateRelations.mockReturnValue([
      'Post.author: model User not found'
    ]);
    await run();
    expect(process.exit).toHaveBeenCalledWith(2);

    mockLoadModels.mockRejectedValue(
      new ModelLoadError('Cannot load the model files src/post.model.ts')
    );
    await run();
    expect(process.exit).toHaveBeenCalledWith(1);
    expect(mockGenerateTypes).not.toHaveBeenCalled();
    expect(mockGeneratePrismaSchema).not.toHaveBeenCalled();

    const unexpected = new Error('Cannot discover the modules');
    mockLoadModels.mockRejectedValue(unexpected);
    await expect(run()).rejects.toBe(unexpected);
  });

  test('generates only the config schema with --config-schema', async () => {
    await run('--config-schema');

    expect(mockWriteConfigSchema).toHaveBeenCalled();
    expect(mockLoadModels).not.toHaveBeenCalled();
  });
});

describe('generateTargets', () => {
  test('should generate everything without an output flag', () => {
    expect(generateTargets({}, true)).toEqual({
      types: true,
      prismaSchema: true,
      configSchema: true
    });
  });

  test('should generate only the config schema without the data module', () => {
    expect(generateTargets({}, false)).toEqual({
      types: false,
      prismaSchema: false,
      configSchema: true
    });
  });

  test('should leave out the config schema of everything with --no-config-schema', () => {
    expect(generateTargets({ configSchema: false }, true)).toEqual({
      types: true,
      prismaSchema: true,
      configSchema: false
    });
  });

  test('should generate only the config schema with --config-schema, whatever the modules', () => {
    for (const dataEnabled of [true, false]) {
      expect(generateTargets({ configSchema: true }, dataEnabled)).toEqual({
        types: false,
        prismaSchema: false,
        configSchema: true
      });
    }
  });

  test('should generate only the selected outputs', () => {
    expect(generateTargets({ types: true }, true)).toEqual({
      types: true,
      prismaSchema: false,
      configSchema: false
    });
    expect(
      generateTargets({ prismaSchema: true, configSchema: true }, false)
    ).toEqual({ types: false, prismaSchema: true, configSchema: true });
  });
});
