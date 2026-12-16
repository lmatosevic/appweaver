// fkill is ESM only, and the tests never kill a process
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));

const runProcess = jest.fn<Promise<number>, any[]>();
const setAiDangerousActionConsent = jest.fn();
const planMigrations = jest.fn();
const runSqlMigrations = jest.fn<Promise<number>, any[]>();
const runDatabaseSetup = jest.fn<Promise<number>, any[]>();
const createSeeder = jest.fn();

jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  runProcess: (...args: any[]) => runProcess(...args),
  setAiDangerousActionConsent: () => setAiDangerousActionConsent()
}));
jest.mock('../../migrate/plan-migrations', () => ({
  ...jest.requireActual('../../migrate/plan-migrations'),
  planMigrations: (...args: any[]) => planMigrations(...args)
}));
jest.mock('../../migrate/sql-migrations', () => ({
  runSqlMigrations: (...args: any[]) => runSqlMigrations(...args)
}));
jest.mock('../../migrate/migrate-command', () => ({
  runDatabaseSetup: (...args: any[]) => runDatabaseSetup(...args)
}));
jest.mock('@appweaver/data', () => ({
  createSeeder: (...args: any[]) => createSeeder(...args)
}));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configOverrides } from '@appweaver/common';
import {
  SCRATCH_CONFIG,
  scratchConfig,
  verifyDeployment
} from '../../migration/verify-migration';

describe('verify-migration', () => {
  const root = process.cwd();
  const scratchUrl = 'postgresql://ci:pw@localhost:5432/shop_verify';
  let dir: string;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;
  let seeder: { seed: jest.Mock; close: jest.Mock };

  const logged = (spy: jest.SpyInstance) => spy.mock.calls.flat().join('\n');
  const wrapper = () => path.join(dir, SCRATCH_CONFIG);
  const configArgs = ['--config', SCRATCH_CONFIG];

  beforeEach(() => {
    // Resolved, since the working directory is the real path of a linked temporary directory
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-verify-'))
    );
    process.chdir(dir);
    fs.writeFileSync(path.join(dir, 'prisma.config.ts'), 'export default {};');
    fs.mkdirSync(path.join(dir, 'migrations', '20261201000000_init'), {
      recursive: true
    });
    configOverrides.DATABASE_MIGRATIONS_DIR_PATH = './migrations';
    configOverrides.DATABASE_URL = 'file:./dev.db';

    seeder = {
      seed: jest.fn(async () => ({ executed: 2, repeatable: 1 })),
      close: jest.fn()
    };
    runProcess.mockReset().mockResolvedValue(0);
    setAiDangerousActionConsent.mockReset();
    planMigrations.mockReset().mockResolvedValue({
      status: 'pending',
      migrations: ['20261201000000_init'],
      database: 'missing'
    });
    runSqlMigrations.mockReset().mockResolvedValue(0);
    runDatabaseSetup.mockReset().mockResolvedValue(0);
    createSeeder.mockReset().mockResolvedValue(seeder);
    log = jest.spyOn(console, 'log').mockImplementation();
    error = jest.spyOn(console, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.chdir(root);
    fs.rmSync(dir, { recursive: true, force: true });
    delete configOverrides.DATABASE_MIGRATIONS_DIR_PATH;
    delete configOverrides.DATABASE_URL;
    delete configOverrides.DATABASE_MIGRATION_URL;
    delete configOverrides.DATABASE_TYPE;
  });

  describe('verifyDeployment', () => {
    test('deploys to a temporary SQLite file, then removes it', async () => {
      let url = '';
      let config = '';
      runProcess.mockImplementation(async () => {
        url = configOverrides.DATABASE_URL as string;
        config = fs.readFileSync(wrapper(), 'utf8');
        expect(configOverrides.DATABASE_MIGRATION_URL).toBe(url);
        return 0;
      });

      await expect(verifyDeployment()).resolves.toBe(0);

      expect(url).toMatch(/^file:.*weaver-verify-.*\/verify\.db$/);
      expect(config).toBe(scratchConfig('prisma.config.ts', url));
      expect(runProcess).toHaveBeenCalledWith('prisma', [
        'migrate',
        'deploy',
        ...configArgs
      ]);
      // A file just created has no migration applied
      expect(planMigrations).not.toHaveBeenCalled();
      expect(runSqlMigrations).toHaveBeenCalledWith({
        command: 'migration verify'
      });
      expect(runDatabaseSetup).toHaveBeenCalled();
      expect(createSeeder).toHaveBeenCalledWith({ autoSeed: false });
      expect(seeder.seed.mock.calls).toEqual([[], [{ rerunRepeatable: true }]]);
      expect(seeder.close).toHaveBeenCalled();
      expect(logged(log)).toContain('Applying 1 migration to the scratch');
      expect(logged(log)).toContain(
        'A fresh deployment works: the migrations and the seeders ran'
      );

      expect(fs.existsSync(wrapper())).toBe(false);
      expect(fs.existsSync(path.dirname(url.replace('file:', '')))).toBe(false);
      expect(configOverrides.DATABASE_URL).toBe('file:./dev.db');
      expect(configOverrides.DATABASE_MIGRATION_URL).toBeUndefined();
    });

    test('verifies the migrations alone without the seeders', async () => {
      fs.mkdirSync(path.join(dir, 'migrations', '20261202000000_posts'));

      await expect(verifyDeployment({ seed: false })).resolves.toBe(0);

      expect(createSeeder).not.toHaveBeenCalled();
      expect(logged(log)).toContain('Applying 2 migrations to the scratch');
      expect(logged(log)).toContain(
        'A fresh deployment works: the migrations ran'
      );
    });

    test('fails without a Prisma config file', async () => {
      fs.rmSync(path.join(dir, 'prisma.config.ts'));

      await expect(verifyDeployment()).resolves.toBe(1);

      expect(logged(error)).toContain('has no Prisma config file');
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('fails without a migration', async () => {
      fs.rmSync(path.join(dir, 'migrations'), { recursive: true });

      await expect(verifyDeployment()).resolves.toBe(1);

      expect(logged(error)).toContain('has no Prisma migrations to verify');
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('asks for the scratch database of a database server', async () => {
      configOverrides.DATABASE_URL = 'postgresql://app:pw@localhost:5432/shop';

      await expect(verifyDeployment()).resolves.toBe(1);

      expect(logged(error)).toContain(
        'Pass the URL of an empty scratch postgresql database with --database-url'
      );
      expect(runProcess).not.toHaveBeenCalled();
      expect(fs.existsSync(wrapper())).toBe(false);
    });

    test.each([
      ['the URL of the application', 'postgresql://app:pw@localhost:5432/shop'],
      ['the migration URL', 'postgresql://owner:pw@localhost:5432/shop']
    ])('refuses %s as the scratch database', async (_, databaseUrl) => {
      configOverrides.DATABASE_URL = 'postgresql://app:pw@localhost:5432/shop';
      configOverrides.DATABASE_MIGRATION_URL =
        'postgresql://owner:pw@localhost:5432/shop';

      await expect(
        verifyDeployment({ databaseUrl, reset: true })
      ).resolves.toBe(1);

      expect(logged(error)).toContain(
        '--database-url is the database of the project'
      );
      expect(runProcess).not.toHaveBeenCalled();
    });

    test('refuses a scratch database of another type', async () => {
      await expect(verifyDeployment({ databaseUrl: scratchUrl })).resolves.toBe(
        1
      );

      expect(logged(error)).toContain(
        '--database-url is a postgresql database, while the project runs on sqlite'
      );
    });

    test('reports an invalid migration URL of the project', async () => {
      configOverrides.DATABASE_MIGRATION_URL = scratchUrl;

      await expect(verifyDeployment()).resolves.toBe(1);

      expect(logged(error)).toContain('DATABASE_MIGRATION_URL');
    });

    describe('with --database-url', () => {
      beforeEach(() => {
        configOverrides.DATABASE_URL =
          'postgresql://app:pw@localhost:5432/shop';
      });

      test.each(['missing', 'unmanaged'])(
        'deploys to a database that is %s',
        async (database) => {
          planMigrations.mockResolvedValue({
            status: 'pending',
            migrations: ['20261201000000_init'],
            database
          });
          runProcess.mockImplementation(async () => {
            expect(configOverrides.DATABASE_URL).toBe(scratchUrl);
            expect(fs.readFileSync(wrapper(), 'utf8')).toContain(scratchUrl);
            return 0;
          });

          await expect(
            verifyDeployment({ databaseUrl: scratchUrl })
          ).resolves.toBe(0);

          expect(planMigrations).toHaveBeenCalledWith(
            path.join(dir, 'migrations'),
            configArgs
          );
          expect(runProcess).toHaveBeenCalledWith('prisma', [
            'migrate',
            'deploy',
            ...configArgs
          ]);
          expect(setAiDangerousActionConsent).not.toHaveBeenCalled();
          expect(configOverrides.DATABASE_URL).toBe(
            'postgresql://app:pw@localhost:5432/shop'
          );
        }
      );

      test.each([
        ['migrated', { status: 'up-to-date' }],
        [
          'partly migrated',
          { status: 'pending', migrations: ['2_posts'], database: 'managed' }
        ]
      ])('refuses a database already %s', async (_, plan) => {
        planMigrations.mockResolvedValue(plan);

        await expect(
          verifyDeployment({ databaseUrl: scratchUrl })
        ).resolves.toBe(1);

        expect(logged(error)).toContain(
          'The scratch database has migrations applied already'
        );
        expect(runProcess).not.toHaveBeenCalled();
        expect(fs.existsSync(wrapper())).toBe(false);
      });

      test('reports a database whose status cannot be read', async () => {
        planMigrations.mockResolvedValue({
          status: 'error',
          code: 1,
          output: 'Error: P1001'
        });

        await expect(
          verifyDeployment({ databaseUrl: scratchUrl })
        ).resolves.toBe(1);

        expect(error).toHaveBeenCalledWith('Error: P1001');
        expect(runProcess).not.toHaveBeenCalled();
      });

      test('resets the database first with --reset', async () => {
        await expect(
          verifyDeployment({ databaseUrl: scratchUrl, reset: true })
        ).resolves.toBe(0);

        expect(planMigrations).not.toHaveBeenCalled();
        expect(setAiDangerousActionConsent).toHaveBeenCalled();
        expect(runProcess).toHaveBeenCalledWith('prisma', [
          'migrate',
          'reset',
          '--force',
          ...configArgs
        ]);
      });
    });

    test('never resets the temporary SQLite file', async () => {
      await expect(verifyDeployment({ reset: true })).resolves.toBe(0);

      expect(setAiDangerousActionConsent).not.toHaveBeenCalled();
      expect(runProcess).toHaveBeenCalledWith('prisma', [
        'migrate',
        'deploy',
        ...configArgs
      ]);
    });

    test.each([
      ['the Prisma migrations', () => runProcess.mockResolvedValue(3), 3],
      ['the SQL migrations', () => runSqlMigrations.mockResolvedValue(1), 1],
      ['the database setup', () => runDatabaseSetup.mockResolvedValue(1), 1]
    ])('stops when %s fail', async (_, fail, code) => {
      fail();

      await expect(verifyDeployment()).resolves.toBe(code);

      expect(createSeeder).not.toHaveBeenCalled();
      expect(logged(error)).toContain('A fresh deployment fails');
      expect(fs.existsSync(wrapper())).toBe(false);
    });

    test('runs the seeders once without a repeatable one', async () => {
      seeder.seed.mockResolvedValue({ executed: 2, repeatable: 0 });

      await expect(verifyDeployment()).resolves.toBe(0);

      expect(seeder.seed).toHaveBeenCalledTimes(1);
      expect(logged(log)).not.toContain('a second time');
    });

    test('fails on a repeatable seeder that cannot run twice', async () => {
      seeder.seed
        .mockResolvedValueOnce({ executed: 2, repeatable: 1 })
        .mockRejectedValueOnce(new Error('Unique constraint failed'));

      await expect(verifyDeployment()).resolves.toBe(1);

      expect(logged(log)).toContain('a second time');
      expect(seeder.close).toHaveBeenCalled();
    });

    test('fails on a failing seeder, closing the seeder', async () => {
      const failure = new Error('Unknown argument `firstName`');
      seeder.seed.mockRejectedValue(failure);

      await expect(verifyDeployment()).resolves.toBe(1);

      expect(error).toHaveBeenCalledWith(failure);
      expect(seeder.close).toHaveBeenCalled();
      expect(logged(error)).toContain('A fresh deployment fails');
    });

    test('fails when the seeder cannot be created', async () => {
      createSeeder.mockRejectedValue(new Error('No provider'));

      await expect(verifyDeployment()).resolves.toBe(1);

      expect(seeder.close).not.toHaveBeenCalled();
    });
  });

  describe('scratchConfig', () => {
    test('replaces the datasource URL of the project config', () => {
      const config = scratchConfig('/app/prisma.config.ts', 'file:/tmp/v.db');

      expect(config).toContain('import config from "./prisma.config.ts";');
      expect(config).toContain(
        'datasource: { ...(config as any).datasource, url: "file:/tmp/v.db" }'
      );
    });
  });
});
