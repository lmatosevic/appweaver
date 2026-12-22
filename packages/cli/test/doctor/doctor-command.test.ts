const mockCreateApp = jest.fn(async (..._args: unknown[]) => undefined);
const mockEnabled: { name: string }[] = [];
const mockPlanMigrations = jest.fn();
const mockPendingSqlMigrations = jest.fn();

jest.mock('@appweaver/core', () => ({
  createApp: (...args: unknown[]) => mockCreateApp(...args)
}));
jest.mock('@appweaver/core/internal', () => ({
  context: { modules: { enabled: mockEnabled } }
}));
jest.mock('../../migrate/plan-migrations', () => ({
  planMigrations: (...args: unknown[]) => mockPlanMigrations(...args)
}));
jest.mock('../../migrate/sql-migrations', () => ({
  pendingSqlMigrations: (...args: unknown[]) =>
    mockPendingSqlMigrations(...args)
}));
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { Type } from 'typebox';
import {
  configOverrides,
  configSections,
  defineConfig
} from '@appweaver/common';
import { doctorCommand, runDoctor } from '../../doctor';

describe('doctor-command', () => {
  let dir: string;

  const write = (file: string, content: string) => {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };

  const statuses = (results: { name: string; status: string }[]) =>
    Object.fromEntries(results.map((result) => [result.name, result.status]));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appweaver-doctor-'));
    write('package.json', JSON.stringify({ name: 'app' }));
    mockEnabled.length = 0;
    mockEnabled.push({ name: '@appweaver/core' });
    mockCreateApp.mockClear();
    mockPlanMigrations.mockReset();
    mockPendingSqlMigrations
      .mockReset()
      .mockResolvedValue({ pending: [], changed: [] });
    configOverrides.RESOURCE_MODEL_PATTERN = path.join(
      dir,
      'src/resources/*/model.ts'
    );
    configOverrides.RESOURCE_GENERATED_TYPES_PATH = path.join(
      dir,
      'src/types/generated.ts'
    );
    configOverrides.DATABASE_SCHEMA_PATH = path.join(
      dir,
      'database/schema.prisma'
    );
    configOverrides.DATABASE_MIGRATIONS_DIR_PATH = path.join(
      dir,
      'database/migrations'
    );
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const key of [
      'RESOURCE_MODEL_PATTERN',
      'RESOURCE_GENERATED_TYPES_PATH',
      'DATABASE_SCHEMA_PATH',
      'DATABASE_MIGRATIONS_DIR_PATH',
      'DATABASE_MANAGED'
    ]) {
      delete configOverrides[key];
    }
    jest.restoreAllMocks();
  });

  describe('runDoctor', () => {
    test('checks an application without data, skipping the data checks', async () => {
      const results = await runDoctor(dir, true);

      expect(mockCreateApp).toHaveBeenCalledWith({ autoStart: false });
      expect(statuses(results)).toEqual({
        runtime: 'pass',
        packages: 'pass',
        tsconfig: 'pass',
        env: 'pass',
        config: 'pass',
        skill: 'pass'
      });
      expect(mockPlanMigrations).not.toHaveBeenCalled();
    });

    test('checks the generated files and the migrations with data', async () => {
      mockEnabled.push({ name: '@appweaver/data' });
      write('src/types/generated.ts', '');
      write('database/schema.prisma', '');
      write('database/migrations/0_init/migration.sql', '');
      mockPlanMigrations.mockResolvedValueOnce({ status: 'up-to-date' });

      const results = await runDoctor(dir, true);

      expect(statuses(results)).toMatchObject({
        generated: 'pass',
        migrations: 'pass',
        'sql-migrations': 'pass'
      });
      expect(mockPendingSqlMigrations).toHaveBeenCalledWith('doctor');
      expect(mockPlanMigrations).toHaveBeenCalledWith(
        path.join(dir, 'database/migrations')
      );
    });

    test.each([
      [
        { status: 'pending', migrations: ['1_posts'], database: 'managed' },
        '1 pending: 1_posts'
      ],
      [
        { status: 'error', code: 1, output: 'P1001: unreachable\nmore' },
        'The migration status failed: P1001: unreachable'
      ]
    ])('warns of the migration status %j', async (plan, message) => {
      mockEnabled.push({ name: '@appweaver/data' });
      write('database/migrations/0_init/migration.sql', '');
      mockPlanMigrations.mockResolvedValueOnce(plan);

      const results = await runDoctor(dir, true);

      expect(
        results.find((result) => result.name === 'migrations')
      ).toMatchObject({ status: 'warn', message });
    });

    test.each([
      [
        { pending: ['20260101_views'], changed: [] },
        {
          status: 'warn',
          message: '1 pending: 20260101_views',
          hint: expect.stringContaining('weaver migrate')
        }
      ],
      [
        { pending: ['functions/total'], changed: ['20260101_views'] },
        {
          status: 'fail',
          message: 'Changed after they were applied: 20260101_views',
          hint: expect.stringContaining('--fix-checksums')
        }
      ]
    ])('reports the SQL migrations %j', async (sqlPlan, expected) => {
      mockEnabled.push({ name: '@appweaver/data' });
      mockPendingSqlMigrations.mockResolvedValueOnce(sqlPlan);

      const results = await runDoctor(dir, true);

      expect(
        results.find((result) => result.name === 'sql-migrations')
      ).toMatchObject(expected);
    });

    test('warns when the SQL migration status fails', async () => {
      mockEnabled.push({ name: '@appweaver/data' });
      mockPendingSqlMigrations.mockRejectedValueOnce(
        new Error('Unknown database suffix\nmore')
      );

      const results = await runDoctor(dir, true);

      expect(
        results.find((result) => result.name === 'sql-migrations')
      ).toMatchObject({
        status: 'warn',
        message: 'The SQL migration status failed: Unknown database suffix'
      });
    });

    test('warns of a project without migrations, and skips them with --no-database', async () => {
      mockEnabled.push({ name: '@appweaver/data' });

      const results = await runDoctor(dir, true);
      expect(statuses(results).migrations).toBe('warn');

      const skipped = await runDoctor(dir, false);
      expect(statuses(skipped).migrations).toBeUndefined();
      expect(statuses(skipped)['sql-migrations']).toBeUndefined();
    });

    test('checks no migration of a database another application manages', async () => {
      mockEnabled.push({ name: '@appweaver/data' });
      configOverrides.DATABASE_MANAGED = false;

      const results = await runDoctor(dir, true);

      expect(results.find((result) => result.name === 'migrations')).toEqual({
        name: 'migrations',
        status: 'pass',
        message:
          'The database is managed by another application (database.managed is false)'
      });
      expect(statuses(results)['sql-migrations']).toBeUndefined();
      expect(mockPlanMigrations).not.toHaveBeenCalled();
      expect(mockPendingSqlMigrations).not.toHaveBeenCalled();

      const skipped = await runDoctor(dir, false);
      expect(statuses(skipped).migrations).toBeUndefined();
    });

    test('fails when the application fails to load', async () => {
      mockCreateApp.mockRejectedValueOnce(new Error('Broken module'));

      const results = await runDoctor(dir, true);

      expect(results.find((result) => result.name === 'config')).toMatchObject({
        status: 'fail',
        message: 'The application fails to load: Broken module'
      });
    });

    test('fails on an invalid config section', async () => {
      // A section without the value of a required key fails to parse
      defineConfig('doctorTest', { REQUIRED_NAME: Type.String() });
      try {
        const results = await runDoctor(dir, true);

        expect(
          results.find((result) => result.name === 'config')
        ).toMatchObject({
          status: 'fail',
          message: expect.stringContaining('DOCTOR_TEST_REQUIRED_NAME')
        });
      } finally {
        configSections.forEach((definition, key) => {
          if (definition.section === 'doctorTest') {
            configSections.delete(key);
          }
        });
      }
    });
  });

  describe('doctorCommand', () => {
    const doctor = async (...args: string[]) => {
      const lines: string[] = [];
      jest.spyOn(console, 'log').mockImplementation((line: string) => {
        lines.push(line);
      });
      jest.spyOn(process, 'cwd').mockReturnValue(dir);
      const program = new Command('weaver');
      doctorCommand(program);
      const code = await new Promise<number>((resolve) => {
        jest
          .spyOn(process, 'exit')
          .mockImplementation(((value: number) => resolve(value)) as never);
        void program.parseAsync(['doctor', ...args], { from: 'user' });
      });
      return { code, lines };
    };

    test('prints the checks and exits with 0 without a failure', async () => {
      const { code, lines } = await doctor('--no-database');

      expect(code).toBe(0);
      expect(lines[0]).toMatch(/^ok\s+runtime/);
    });

    test('prints the checks as JSON, exiting with 1 on a failure', async () => {
      mockCreateApp.mockRejectedValueOnce(new Error('Broken module'));

      const { code, lines } = await doctor('--json');

      expect(code).toBe(1);
      expect(JSON.parse(lines[0])).toContainEqual(
        expect.objectContaining({ name: 'config', status: 'fail' })
      );
    });
  });
});
