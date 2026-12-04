// fkill is ESM only
jest.mock('fkill', () => ({ __esModule: true, default: jest.fn() }));
const apply = jest.fn();

jest.mock('../../utils', () => ({
  ...jest.requireActual('../../utils'),
  registerTypeScriptLoader: async () => undefined
}));
jest.mock('@appweaver/data/internal', () => ({
  runSqlMigrations: (...args: any[]) => apply(...args)
}));

import { configOverrides } from '@appweaver/common';
import {
  pendingSqlMigrations,
  runSqlMigrations
} from '../../migrate/sql-migrations';

describe('runSqlMigrations', () => {
  const file = (name: string) => ({ name, sql: `SELECT '${name}';\n` });
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    apply.mockReset();
    configOverrides.DATABASE_URL = 'postgresql://app@localhost/db';
    configOverrides.DATABASE_MIGRATION_URL = 'postgresql://owner@localhost/db';
    log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    delete configOverrides.DATABASE_URL;
    delete configOverrides.DATABASE_MIGRATION_URL;
    jest.restoreAllMocks();
  });

  test('applies them with the migration URL, then restores the URL', async () => {
    apply.mockImplementation(async () => {
      expect(configOverrides.DATABASE_URL).toBe(
        'postgresql://owner@localhost/db'
      );
      return { applied: [file('1_a')], fixed: [file('2_b')] };
    });

    expect(await runSqlMigrations({ fixChecksums: true })).toBe(0);

    expect(apply).toHaveBeenCalledWith({
      dryRun: undefined,
      fixChecksums: true
    });
    expect(log).toHaveBeenCalledWith('Applied the SQL migration 1_a.');
    expect(log).toHaveBeenCalledWith(
      'Recorded the new checksum of the SQL migration 2_b.'
    );
    expect(configOverrides.DATABASE_URL).toBe('postgresql://app@localhost/db');
  });

  test('prints the pending files on a dry run', async () => {
    apply.mockResolvedValueOnce({ applied: [file('1_a')], fixed: [] });
    expect(await runSqlMigrations({ dryRun: true })).toBe(0);
    expect(log).toHaveBeenCalledWith("SELECT '1_a';");

    apply.mockResolvedValueOnce({ applied: [], fixed: [] });
    delete configOverrides.DATABASE_URL;
    expect(await runSqlMigrations({ dryRun: true })).toBe(0);
    expect(log).toHaveBeenCalledWith('No pending SQL migrations.');
    expect(configOverrides.DATABASE_URL).toBeUndefined();
  });

  test('exits with 1 on a failed migration', async () => {
    apply.mockRejectedValue(new Error('The SQL migration 1_a failed: oops'));

    expect(await runSqlMigrations()).toBe(1);
    expect(error).toHaveBeenCalledWith('The SQL migration 1_a failed: oops');
  });

  describe('pendingSqlMigrations', () => {
    test('reads the pending and the changed files with the migration URL, applying none', async () => {
      apply.mockImplementation(async () => {
        expect(configOverrides.DATABASE_URL).toBe(
          'postgresql://owner@localhost/db'
        );
        return { applied: [file('2_b')], fixed: [file('1_a')] };
      });

      expect(await pendingSqlMigrations('doctor')).toEqual({
        pending: ['2_b'],
        changed: ['1_a']
      });
      expect(apply).toHaveBeenCalledWith({ dryRun: true, fixChecksums: true });
      expect(configOverrides.DATABASE_URL).toBe(
        'postgresql://app@localhost/db'
      );
    });

    test('throws the error of the status', async () => {
      apply.mockRejectedValueOnce(new Error('unreachable'));

      await expect(pendingSqlMigrations('doctor')).rejects.toThrow(
        'unreachable'
      );
      expect(configOverrides.DATABASE_URL).toBe(
        'postgresql://app@localhost/db'
      );
    });
  });
});
