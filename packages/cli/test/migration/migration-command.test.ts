// fkill is ESM only, and the check loads the schema generation, never run here
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
const checkSqlDrops = jest.fn<
  Promise<{ code: number; models: object }>,
  any[]
>();
const recordGeneratedColumns = jest.fn<Promise<number>, any[]>();
const runSqlMigrations = jest.fn<Promise<number>, any[]>();
const createSqlMigration = jest.fn<Promise<number>, any[]>();
const verifyDeployment = jest.fn<Promise<number>, any[]>();
const buildProject = jest.fn<Promise<number>, any[]>();

const checkMigration = jest.fn<Promise<number>, any[]>();
const checkDrift = jest.fn<Promise<number>, any[]>();

jest.mock('../../migration/check-migration', () => ({
  checkMigration: (...args: any[]) => checkMigration(...args),
  checkSqlDrops: (...args: any[]) => checkSqlDrops(...args)
}));
jest.mock('../../migration/check-drift', () => ({
  checkDrift: (...args: any[]) => checkDrift(...args)
}));
jest.mock('../../migration/generated-columns-migration', () => ({
  recordGeneratedColumns: (...args: any[]) => recordGeneratedColumns(...args)
}));
jest.mock('../../migrate/prepare-reset', () => ({
  prepareReset: (...args: any[]) => prepareReset(...args)
}));
jest.mock('../../migrate/sql-migrations', () => ({
  runSqlMigrations: (...args: any[]) => runSqlMigrations(...args)
}));
jest.mock('../../migration/sql-migration', () => ({
  createSqlMigration: (...args: any[]) => createSqlMigration(...args)
}));
jest.mock('../../build', () => ({
  buildProject: (...args: any[]) => buildProject(...args)
}));
jest.mock('../../migration/verify-migration', () => ({
  verifyDeployment: (...args: any[]) => verifyDeployment(...args)
}));

const configArgs = jest.fn<string[], []>(() => []);
jest.mock('../../migration/external-tables', () => ({
  withExternalTables: (_: string, run: (args: string[]) => unknown) =>
    run(configArgs())
}));

const runProcess = jest.fn<Promise<number>, any[]>();
const prepareReset = jest.fn<Promise<number>, any[]>();
const setAiDangerousActionConsent = jest.fn();

jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  runProcess: (...args: any[]) => runProcess(...args),
  setAiDangerousActionConsent: () => setAiDangerousActionConsent()
}));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { configOverrides } from '@appweaver/common';
import { migrationCommand } from '../../migration';

describe('migrationCommand', () => {
  const models = { Post: { name: 'Post' } };
  let dir: string;

  const run = async (...args: string[]) => {
    const program = new Command('weaver').exitOverride();
    migrationCommand(program);
    await program.parseAsync(['node', 'weaver', 'migration', ...args]);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-migration-'));
    fs.mkdirSync(path.join(dir, '20261201000000_init'));
    configOverrides.DATABASE_MIGRATIONS_DIR_PATH = dir;
    runProcess.mockReset().mockResolvedValue(0);
    prepareReset.mockReset().mockResolvedValue(0);
    checkSqlDrops.mockReset().mockResolvedValue({ code: 0, models });
    checkMigration.mockReset().mockResolvedValue(0);
    checkDrift.mockReset().mockResolvedValue(0);
    recordGeneratedColumns.mockReset().mockResolvedValue(0);
    runSqlMigrations.mockReset().mockResolvedValue(0);
    createSqlMigration.mockReset().mockResolvedValue(0);
    verifyDeployment.mockReset().mockResolvedValue(0);
    buildProject.mockReset().mockResolvedValue(0);
    setAiDangerousActionConsent.mockReset();
    jest.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete configOverrides.DATABASE_MIGRATIONS_DIR_PATH;
    delete configOverrides.DATABASE_MANAGED;
    delete configOverrides.DATABASE_SCHEMA_SOURCE;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('on a database another application manages', () => {
    test.each([
      ['new', ['new', 'add_category_to_post']],
      ['new', ['new', 'post_search', '--sql']],
      ['verify', ['verify', '--build-project']],
      ['reset', ['reset', '--force']]
    ])('refuses migration %s', async (name, args) => {
      configOverrides.DATABASE_MANAGED = false;
      const error = jest.spyOn(console, 'error').mockImplementation();

      await run(...args);

      expect(process.exit).toHaveBeenCalledWith(1);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining(`weaver migration ${name} is refused`)
      );
      expect(runProcess).not.toHaveBeenCalled();
      expect(createSqlMigration).not.toHaveBeenCalled();
      expect(buildProject).not.toHaveBeenCalled();
      expect(verifyDeployment).not.toHaveBeenCalled();
      expect(setAiDangerousActionConsent).not.toHaveBeenCalled();
    });
  });

  describe('check', () => {
    test('checks whether the models need a migration', async () => {
      checkMigration.mockResolvedValue(1);

      await run('check', '--model-pattern', 'src/**/*.model.ts', '--no-prune');

      expect(checkMigration).toHaveBeenCalledWith({
        modelPattern: 'src/**/*.model.ts',
        prune: false
      });
      expect(checkDrift).not.toHaveBeenCalled();
      expect(process.exit).toHaveBeenCalledWith(1);
    });

    test.each([
      ['DATABASE_MANAGED', false],
      ['DATABASE_SCHEMA_SOURCE', 'database']
    ])(
      'compares a database another application manages with the models (%s)',
      async (key, value) => {
        configOverrides[key] = value;
        checkDrift.mockResolvedValue(2);

        await run('check');

        expect(checkDrift).toHaveBeenCalledWith({
          modelPattern: undefined,
          prune: true
        });
        expect(checkMigration).not.toHaveBeenCalled();
        expect(process.exit).toHaveBeenCalledWith(2);
      }
    );
  });

  describe('new', () => {
    test('creates the migration and applies it', async () => {
      await run('new', 'add_category_to_post');

      expect(setAiDangerousActionConsent).toHaveBeenCalled();
      expect(runProcess).toHaveBeenCalledWith('prisma', [
        'migrate',
        'dev',
        '--name',
        'add_category_to_post'
      ]);
      expect(process.exit).toHaveBeenCalledWith(0);
    });

    test('leaves the tables of the full-text indexes out of the drift', async () => {
      configArgs.mockReturnValueOnce(['--config', '.weaver-prisma.config.ts']);

      await run('new', 'post_search');

      expect(runProcess).toHaveBeenCalledWith('prisma', [
        'migrate',
        'dev',
        '--config',
        '.weaver-prisma.config.ts',
        '--name',
        'post_search'
      ]);
    });

    test('creates the migration without applying it with --create-only', async () => {
      await run('new', 'post_search', '--create-only');

      expect(runProcess).toHaveBeenCalledWith('prisma', [
        'migrate',
        'dev',
        '--name',
        'post_search',
        '--create-only'
      ]);
    });

    test('exits with the code of Prisma', async () => {
      runProcess.mockResolvedValue(1);

      await run('new', 'broken');

      expect(process.exit).toHaveBeenCalledWith(1);
    });

    test('records the generated columns of the checked models before Prisma compares the database', async () => {
      const order: string[] = [];
      recordGeneratedColumns.mockImplementation(async () => {
        order.push('record');
        return 0;
      });
      runProcess.mockImplementation(async () => {
        order.push('prisma');
        return 0;
      });

      await run('new', 'post_search');

      expect(recordGeneratedColumns).toHaveBeenCalledWith(models);
      expect(order).toEqual(['record', 'prisma']);
    });

    test('exits when the generated columns cannot be recorded', async () => {
      recordGeneratedColumns.mockResolvedValue(1);

      await run('new', 'post_search');

      expect(process.exit).toHaveBeenCalledWith(1);
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('creates a SQL migration with --sql', async () => {
      await run('new', 'post_trgm', '--sql', '--database', 'postgresql');

      expect(createSqlMigration).toHaveBeenCalledWith(
        'post_trgm',
        'postgresql'
      );
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('refuses a migration dropping what a SQL migration created', async () => {
      checkSqlDrops.mockResolvedValue({ code: 1, models });

      await run('new', 'drop_search');

      expect(process.exit).toHaveBeenCalledWith(1);
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('refuses a migration, even with --create-only, when a model file fails to load', async () => {
      checkSqlDrops.mockResolvedValue({ code: 2, models: {} });

      await run('new', 'add_posts', '--create-only');

      expect(process.exit).toHaveBeenCalledWith(1);
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('creates a migration dropping what a SQL migration created with --create-only', async () => {
      checkSqlDrops.mockResolvedValue({ code: 1, models });

      await run('new', 'drop_search', '--create-only');

      expect(runProcess).toHaveBeenCalledWith(
        'prisma',
        expect.arrayContaining(['--create-only'])
      );
      expect(process.exit).toHaveBeenCalledWith(0);
    });
  });

  describe('verify', () => {
    test('verifies a fresh deployment with the seeders', async () => {
      await run('verify');

      expect(buildProject).not.toHaveBeenCalled();
      expect(verifyDeployment).toHaveBeenCalledWith({
        databaseUrl: undefined,
        seed: true,
        reset: undefined
      });
      expect(process.exit).toHaveBeenCalledWith(0);
    });

    test('builds the project first with --build-project', async () => {
      await run('verify', '--build-project');
      expect(buildProject).toHaveBeenCalledWith('tsconfig.build.json');
      expect(verifyDeployment).toHaveBeenCalled();

      await run('verify', '--build-project', '-p', 'tsconfig.json');
      expect(buildProject).toHaveBeenLastCalledWith('tsconfig.json');
    });

    test('stops on a failing build', async () => {
      buildProject.mockResolvedValue(2);

      await run('verify', '--build-project');

      expect(verifyDeployment).not.toHaveBeenCalled();
      expect(process.exit).toHaveBeenCalledWith(2);
    });

    test('passes the scratch database and the options', async () => {
      verifyDeployment.mockResolvedValue(1);
      const databaseUrl = 'postgresql://ci:pw@localhost:5432/shop_verify';

      await run(
        'verify',
        '--database-url',
        databaseUrl,
        '--no-seed',
        '--reset'
      );

      expect(verifyDeployment).toHaveBeenCalledWith({
        databaseUrl,
        seed: false,
        reset: true
      });
      expect(process.exit).toHaveBeenCalledWith(1);
    });
  });

  describe('reset', () => {
    test('applies the SQL migrations after the reset', async () => {
      process.env.NODE_ENV = 'test';
      await run('reset', '--yes');

      expect(runProcess).toHaveBeenCalledWith('prisma', [
        'migrate',
        'reset',
        '--force'
      ]);
      expect(runSqlMigrations).toHaveBeenCalledWith({
        command: 'migration reset'
      });
      expect(process.exit).toHaveBeenCalledWith(0);
    });

    test('resets no database it cannot prepare', async () => {
      prepareReset.mockResolvedValue(1);

      await run('reset', '--force');

      expect(prepareReset).toHaveBeenCalledWith('migration reset');
      expect(runProcess).not.toHaveBeenCalled();
      expect(process.exit).toHaveBeenCalledWith(1);
    });

    test('skips the SQL migrations when the reset fails', async () => {
      runProcess.mockResolvedValue(3);

      await run('reset', '--force');

      expect(runSqlMigrations).not.toHaveBeenCalled();
      expect(process.exit).toHaveBeenCalledWith(3);
    });

    test.each([
      ['an empty migrations directory', true],
      ['no migrations directory', false]
    ])('skips the SQL migrations of a project with %s', async (_, exists) => {
      process.env.NODE_ENV = 'test';
      fs.rmSync(dir, { recursive: true, force: true });
      if (exists) {
        fs.mkdirSync(dir);
      }
      const log = jest.spyOn(console, 'log').mockImplementation();

      await run('reset', '--yes');

      expect(runProcess).toHaveBeenCalledWith('prisma', [
        'migrate',
        'reset',
        '--force'
      ]);
      expect(runSqlMigrations).not.toHaveBeenCalled();
      expect(log.mock.calls.flat().join('\n')).toContain(
        'the SQL migrations were not applied'
      );
      expect(process.exit).toHaveBeenCalledWith(0);
    });
  });
});
