import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { configOverrides } from '@appweaver/common';

const loadModels = jest.fn();
const runProcess = jest.fn();
const generatePrismaSchema = jest.fn();
const validateRelations = jest.fn();

// fkill is ESM only, and the tests never kill a process
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  loadModels: (...args: any[]) => loadModels(...args),
  runProcess: (...args: any[]) => runProcess(...args),
  importPackage: async () => ({
    databaseConfig: {},
    resourceConfig: { MODEL_PATTERN: 'src/**/*.model.ts' },
    spatialProvider: 'database'
  }),
  setAiDangerousActionConsent: jest.fn()
}));
jest.mock('../../generate', () => ({
  generatePrismaSchema: (...args: any[]) => generatePrismaSchema(...args),
  validateRelations: (...args: any[]) => validateRelations(...args)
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
    exit = jest
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    error = jest.spyOn(console, 'error').mockImplementation();
    jest.spyOn(console, 'log').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.STORAGE_PATH;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const setup = async () => {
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
        path.join(tempDir, 'database', 'client')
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
});
