import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { configOverrides } from '@appweaver/common';

const loadModels = jest.fn();
const runProcess = jest.fn();
const prepareReset = jest.fn();
const generatePrismaSchema = jest.fn();
const validateRelations = jest.fn();
const mockDatabaseConfig: Record<string, unknown> = {};

// fkill is ESM only, and the tests never kill a process
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  loadModels: (...args: any[]) => loadModels(...args),
  runProcess: (...args: any[]) => runProcess(...args),
  importPackage: async () => ({
    databaseConfig: mockDatabaseConfig,
    resourceConfig: { MODEL_PATTERN: 'src/**/*.model.ts' },
    spatialProvider: 'database'
  }),
  setAiDangerousActionConsent: jest.fn()
}));
jest.mock('../../generate', () => ({
  generatePrismaSchema: (...args: any[]) => generatePrismaSchema(...args),
  validateRelations: (...args: any[]) => validateRelations(...args)
}));
jest.mock('../../migrate/prepare-reset', () => ({
  prepareReset: (...args: any[]) => prepareReset(...args)
}));
jest.mock('../../migrate/sql-migrations', () => ({
  runSqlMigrations: async () => 0
}));
jest.mock('../../tooling/tooling-commands', () => ({
  runTestsAction: jest.fn()
}));

import { testingCommand } from '../../testing';
import { ModelLoadError } from '../../utils';

describe('testingCommand', () => {
  let tempDir: string;
  let marker: string;
  let exit: jest.SpyInstance;
  let error: jest.SpyInstance;
  let log: jest.SpyInstance;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-test-setup-'));
    marker = path.join(tempDir, 'database', 'schema.prisma');
    fs.mkdirSync(path.dirname(marker));
    fs.writeFileSync(marker, 'model Post {}\n');
    configOverrides.STORAGE_PATH = path.join(tempDir, 'storage');
    loadModels.mockReset().mockResolvedValue({ models: {}, modules: [] });
    validateRelations.mockReset().mockReturnValue([]);
    generatePrismaSchema.mockReset().mockResolvedValue(0);
    runProcess.mockReset().mockResolvedValue(0);
    prepareReset.mockReset().mockResolvedValue(0);
    exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    error = jest.spyOn(console, 'error').mockImplementation();
    log = jest.spyOn(console, 'log').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.STORAGE_PATH;
    delete mockDatabaseConfig.SCHEMA_SOURCE;
    delete mockDatabaseConfig.URL;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const reset = async (...flags: string[]) => {
    const program = new Command('weaver');
    testingCommand(program);
    await program.parseAsync(
      ['test', 'reset', '--temp-dir', tempDir, ...flags],
      { from: 'user' }
    );
  };

  const setup = async (...flags: string[]) => {
    const program = new Command('weaver');
    testingCommand(program);
    await program.parseAsync(
      [
        'test',
        'setup',
        '--temp-dir',
        tempDir,
        '--prisma-schema-path',
        marker,
        '--client-dir',
        path.join(tempDir, 'database', 'client'),
        ...flags
      ],
      { from: 'user' }
    );
  };

  describe('test setup', () => {
    test('loads the models before replacing the test data', async () => {
      const models = { Post: { name: 'Post' } };
      loadModels.mockImplementation(async () => {
        expect(fs.existsSync(marker)).toBe(true);
        return { models, modules: [] };
      });

      await setup();

      expect(exit).not.toHaveBeenCalled();
      expect(fs.existsSync(marker)).toBe(false);
      expect(fs.existsSync(path.join(tempDir, 'storage'))).toBe(true);
      expect(generatePrismaSchema.mock.calls[0][0]).toBe(models);
      expect(runProcess.mock.calls.map(([, args]) => args[1])).toEqual([
        'reset',
        'dev'
      ]);
    });

    test('sets up only the storage with the schema of another system', async () => {
      mockDatabaseConfig.SCHEMA_SOURCE = 'database';

      await setup();

      expect(exit).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(tempDir, 'storage'))).toBe(true);
      expect(loadModels).not.toHaveBeenCalled();
      expect(generatePrismaSchema).not.toHaveBeenCalled();
      expect(runProcess).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('The test database is not set up')
      );
    });

    test.each([
      ['setup', () => setup],
      ['reset', () => reset]
    ])(
      '%s refuses a database not named as a test one without --force',
      async (_, action) => {
        mockDatabaseConfig.URL = 'postgresql://app:pw@localhost/my-app';
        exit.mockImplementation(() => {
          throw new Error('exit');
        });

        await expect(action()()).rejects.toThrow('exit');
        expect(exit).toHaveBeenCalledWith(1);
        expect(runProcess).not.toHaveBeenCalled();
        expect(fs.existsSync(marker)).toBe(true);

        exit.mockImplementation(() => undefined);
        await action()('--force');
        expect(runProcess).toHaveBeenCalled();
      }
    );

    test('exits with 1 on a model file failing to load, keeping the test data', async () => {
      loadModels.mockRejectedValue(
        new ModelLoadError('Cannot load the model files src/post.model.ts')
      );

      await setup();

      expect(exit).toHaveBeenCalledWith(1);
      expect(error).toHaveBeenCalledWith(
        'Cannot load the model files src/post.model.ts'
      );
      expect(fs.existsSync(marker)).toBe(true);
      expect(generatePrismaSchema).not.toHaveBeenCalled();
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('exits with 2 on an inconsistent relation, keeping the test data', async () => {
      validateRelations.mockReturnValue(['Post.author: model User not found']);

      await setup();

      expect(exit).toHaveBeenCalledWith(2);
      expect(error).toHaveBeenCalledWith('Post.author: model User not found');
      expect(fs.existsSync(marker)).toBe(true);
      expect(generatePrismaSchema).not.toHaveBeenCalled();
    });

    test('rethrows any other error, keeping the test data', async () => {
      loadModels.mockRejectedValue(new Error('Cannot discover the modules'));

      await expect(setup()).rejects.toThrow('Cannot discover the modules');

      expect(exit).not.toHaveBeenCalled();
      expect(fs.existsSync(marker)).toBe(true);
    });
  });

  describe('test reset', () => {
    beforeEach(() => {
      fs.mkdirSync(path.join(tempDir, 'storage'));
    });

    test('resets the database and clears the storage', async () => {
      await reset();

      expect(runProcess).toHaveBeenCalledWith(
        'prisma',
        ['migrate', 'reset', '-f'],
        { quiet: true }
      );
      expect(log).toHaveBeenCalledWith('Database reset');
      expect(fs.existsSync(path.join(tempDir, 'storage'))).toBe(false);
    });

    test('resets only what its flag names', async () => {
      await reset('--storage');
      expect(runProcess).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(tempDir, 'storage'))).toBe(false);

      fs.mkdirSync(path.join(tempDir, 'storage'));
      await reset('--database');
      expect(runProcess).toHaveBeenCalledTimes(1);
      expect(fs.existsSync(path.join(tempDir, 'storage'))).toBe(true);
    });

    test('resets no database it cannot prepare', async () => {
      prepareReset.mockResolvedValue(1);
      exit.mockImplementation(() => {
        throw new Error('exit');
      });

      await expect(reset('--database')).rejects.toThrow('exit');
      await expect(setup()).rejects.toThrow('exit');

      expect(exit.mock.calls).toEqual([[1], [1]]);
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('exits with the code of a failing reset', async () => {
      runProcess.mockResolvedValue(3);

      await reset('--database');

      expect(exit).toHaveBeenCalledWith(3);
      expect(error).toHaveBeenCalledWith('Failed to migrate database');
    });

    test('leaves the database of another system as it is, clearing the storage', async () => {
      mockDatabaseConfig.SCHEMA_SOURCE = 'database';

      await reset();

      expect(runProcess).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('The test database is not reset')
      );
      expect(fs.existsSync(path.join(tempDir, 'storage'))).toBe(false);
    });
  });
});
